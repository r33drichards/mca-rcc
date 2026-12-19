#!/usr/bin/env node
// ooda.js — Observe → Orient → Decide → Act → Reflect mining loop for mca-rcc.
// Run: node agent/ooda.js --max-minutes 30 [--dry-run] [--once] [--reflect-with-notes "..."]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as B from './bridge.js';
import * as S from './safety.js';
import { openStore } from './skills.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const args = parseArgs(process.argv.slice(2));
const mission = JSON.parse(fs.readFileSync(args.mission ?? path.join(HERE, 'mission.json'), 'utf8'));
const ORE = new RegExp(mission.oreRegex);
const [LOW_Y, HIGH_Y] = mission.tunnelYs;
const REACH = 4.5;

function parseArgs(argv) {
  const o = { maxMinutes: 30, dryRun: false, once: false, notes: null, mission: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--max-minutes') o.maxMinutes = Number(argv[++i]);
    else if (a === '--dry-run') o.dryRun = true;
    else if (a === '--once') o.once = true;
    else if (a === '--mission') o.mission = argv[++i];
    else if (a === '--reflect-with-notes') o.notes = argv[++i];
    else if (a === '--help' || a === '-h') { console.log('flags: --max-minutes N --dry-run --once --mission file --reflect-with-notes "text"'); process.exit(0); }
    else { console.error(`unknown flag ${a}`); process.exit(2); }
  }
  return o;
}

// ---------- journal + skills ----------
const store = openStore();
const runId = new Date().toISOString().replace(/[:.]/g, '-');
const runsDir = path.join(HERE, 'runs');
fs.mkdirSync(runsDir, { recursive: true });
const journalPath = path.join(runsDir, `${runId}.jsonl`);
const journal = [];
function log(kind, data = {}) {
  const e = { t: new Date().toISOString(), iter: W.iter, kind, ...data };
  journal.push(e);
  fs.appendFileSync(journalPath, JSON.stringify(e) + '\n');
  console.log(`[${kind}]`, Object.entries(data).map(([k, v]) => `${k}=${typeof v === 'object' ? JSON.stringify(v) : v}`).join(' '));
}

// ---------- generation token: only one loop may run ----------
let GEN = 0;
process.on('SIGINT', () => { GEN++; console.log('\n[signal] stopping after this action'); });

// ---------- world model (W) ----------
const key = (x, y, z) => `${x},${y},${z}`;
const W = {
  iter: 0, phase: 'mine', step: 0, entryDone: 0, corridorDone: 0, branch: null, pending: [], sinceTorch: 0,
  opened: new Set(), forbidden: new Set(), front: null, route: [], afterHome: null,
  totals: { blocks: 0, ore: 0, torches: 0, deposits: 0, crafts: 0, drops: 0 }, exhausted: null, latency: null,
};

// ---------- OBSERVE ----------
async function observe() {
  const state = await B.playerState();
  if (!state.inWorld) throw new B.BridgeError('player is not in a world');
  const inv = await B.inventory();
  if (W.iter % 5 === 0) { W.latency = await B.latencyProbe(3); if (W.latency.avgMs > 200) log('latency', W.latency); }
  const ents = await B.entities(6).catch(() => []);
  return {
    state, inv, pos: state.pos,
    torches: inv.filter((s) => s.id.endsWith('torch')).reduce((a, s) => a + s.count, 0),
    picks: S.pickaxesLeft(inv), pick: S.bestPickaxe(inv), food: S.hasFood(inv),
    used: S.slotsUsed(inv), drops: ents.filter((e) => e.type === 'minecraft:item'),
    hostiles: ents.filter((e) => e.hostile),
  };
}

// ---------- ORIENT ----------
async function orient(o) {
  const gate = await S.hpFoodGate(o.state);
  if (gate.action === 'ate') log('ate', { item: gate.item, food: gate.food });
  const danger = await S.dangerNear(1.5);
  const needs = {
    deposit: S.inventoryFull(o.inv, mission.depositAtSlots),
    tool: !o.pick || (o.picks === 1 && (o.pick.durability ?? 999) < 12),
    torches: o.torches < 4,
    food: gate.action === 'retreat',
  };
  const mustGoHome = needs.deposit || needs.tool || needs.torches || needs.food;
  return { gate, danger, needs, mustGoHome };
}

// ---------- DECIDE ----------
function nextColumn() {
  const c = mission.corridor;
  const entry = mission.entryColumns ?? [];
  if (W.entryDone < entry.length) return { x: entry[W.entryDone][0], z: entry[W.entryDone][1], kind: 'entry' };
  if (W.branch) {
    const b = W.branch;
    if (b.done >= mission.branchLength) { W.branch = null; return nextColumn(); }
    return { x: c.x + b.dir * (b.done + 1), z: b.z, kind: 'branch' };
  }
  if (W.pending.length) { W.branch = { ...W.pending.shift(), done: 0 }; return nextColumn(); }
  if (W.corridorDone >= c.maxLength) return null;
  return { x: c.x, z: c.z0 + c.dz * W.corridorDone, kind: 'corridor' };
}
function advanceColumn(col, ok) {
  if (col.kind === 'entry') { if (ok) W.entryDone++; else W.exhausted = 'entry column is unsafe to open'; return; }
  if (col.kind === 'branch') { if (ok) W.branch.done++; else W.branch = null; return; }
  if (!ok) { W.corridorDone = mission.corridor.maxLength; return; }
  W.corridorDone++;
  if (W.corridorDone % mission.branchSpacing === 0) W.pending.push({ z: col.z, dir: 1 }, { z: col.z, dir: -1 });
}
// entryPath: waypoints from home to the corridor mouth (walks around the chest that sits on the corridor line).
function routeHome(pos) {
  const cx = mission.corridor.x + 0.5, entry = mission.entryPath;
  const r = [];
  if (Math.abs(pos.x - cx) > 0.6) r.push([cx, Math.floor(pos.z) + 0.5]);
  r.push([cx, entry.at(-1)[1]], ...entry.slice(0, -1).reverse(), [mission.home.x, mission.home.z]);
  return r;
}
function routeToFront() {
  const cx = mission.corridor.x + 0.5, f = W.front;
  if (!f) return [];
  const r = [...mission.entryPath, [cx, f.z + 0.5]];
  if (Math.abs(f.x + 0.5 - cx) > 0.6) r.push([f.x + 0.5, f.z + 0.5]);
  return r;
}

function decide(o, r) {
  if (r.gate.action === 'stop') return { kind: 'stop', reason: r.gate.reason };
  if (r.danger) return { kind: 'stop', reason: `liquid ${r.danger.id} within 1.5 blocks at ${JSON.stringify(r.danger.pos)}` };
  if (W.exhausted && W.phase === 'mine') return { kind: 'finish', reason: W.exhausted };
  if (W.phase === 'mine' && r.mustGoHome) { W.phase = 'home'; W.route = routeHome(o.pos); W.afterHome = r.needs; log('go_home', r.needs); }
  if (W.phase === 'home') {
    if (W.route.length) return { kind: 'walk', to: W.route[0], then: 'home' };
    return { kind: 'station', needs: W.afterHome };
  }
  if (W.phase === 'resume') {
    if (W.route.length) return { kind: 'walk', to: W.route[0], then: 'resume' };
    W.phase = 'mine';
  }
  if (W.step === 1) return { kind: 'ore', col: W.front };
  if (W.step === 2) return { kind: 'collect', drops: o.drops };
  if (W.step === 3) return { kind: 'torch', col: W.front };
  // HARD GATE: never open new rock without a torch in the bag. (Dark tunnels spawn mobs.)
  if (o.torches === 0) { W.phase = 'home'; W.route = routeHome(o.pos); W.afterHome = { ...r.needs, torches: true }; log('go_home', { reason: 'zero torches' }); return { kind: 'noop' }; }
  const col = nextColumn();
  if (!col) return { kind: 'finish', reason: 'corridor and branches complete' };
  if (S.inForbidden(mission.forbidden, col.x, col.z)) { advanceColumn(col, false); log('forbidden_zone', col); return { kind: 'noop' }; }
  return { kind: 'open', col };
}

// ---------- ACT (one bounded action each) ----------
async function act(d, o) {
  switch (d.kind) {
    case 'noop': return;
    case 'stop': log('stop', { reason: d.reason }); throw new Stop(d.reason, 1);
    case 'finish': W.phase = 'home'; W.route = routeHome(o.pos); W.afterHome = { final: true, reason: d.reason }; return;
    case 'walk': {
      const [x, z] = d.to;
      try {
        const r = await B.walkTo(x, z, { onMiss: (m) => log('walk_miss', m) });
        W.route.shift();
        log('walked', { to: d.to, misses: r.misses });
      } catch (e) {
        if (!e.stuck) throw e;
        log('walk_stuck', { pos: e.pos, msg: e.message });
        await unstick(e.pos);
      }
      return;
    }
    case 'station': return station(d.needs, o);
    case 'open': return openColumn(d.col);
    case 'ore': return mineOre(d.col);
    case 'torch': return placeTorch(d.col);
    case 'collect': return collect(d.drops);
    default: throw new Error(`unknown action ${d.kind}`);
  }
}
class Stop extends Error { constructor(reason, code) { super(reason); this.code = code; } }

async function unstick(pos) {
  // Clipped into a block: free the two cells the hitbox overlaps (never peeks further).
  const bx = Math.floor(pos.x), bz = Math.floor(pos.z), by = Math.floor(pos.y);
  for (const y of [by, by + 1]) {
    const b = await S.peek(bx, y, bz);
    if (!b.air && !(await S.touchesDanger(bx, y, bz))) { await B.mineBlock(bx, y, bz); S.forgetBlock(bx, y, bz); }
  }
}

async function safeToOpen(x, z) {
  for (const y of [...mission.tunnelYs, HIGH_Y]) {
    const d = await S.touchesDanger(x, y, z);
    if (d) { log('lava_behind', { col: { x, z }, at: d.pos, id: d.id, resolved: true }); return false; }
  }
  if (!(await S.floorSolid(x, LOW_Y, z))) { log('floor_unsafe', { x, z }); return false; }
  return true;
}

async function openColumn(col) {
  if (!(await safeToOpen(col.x, col.z))) { W.forbidden.add(key(col.x, 0, col.z)); advanceColumn(col, false); return; }
  const tool = await S.ensureTool(B.selectItem);
  if (!tool.ok) { W.exhausted = tool.reason; return; }
  for (const y of mission.tunnelYs) {
    const b = await S.peek(col.x, y, col.z);
    if (!b.air) {
      const r = await B.mineBlock(col.x, y, col.z);
      S.forgetBlock(col.x, y, col.z);
      if (!r.broken) { log('mine_fail', { x: col.x, y, z: col.z }); advanceColumn(col, false); return; }
      W.totals.blocks++;
      if (ORE.test(b.id)) W.totals.ore++;
    }
    W.opened.add(key(col.x, y, col.z));
  }
  await B.walkTo(col.x + 0.5, col.z + 0.5, { onMiss: (m) => log('walk_miss', m) });
  W.front = { x: col.x, z: col.z };
  W.sinceTorch++;
  advanceColumn(col, true);
  W.step = 1;
  log('opened', { col, total: W.totals.blocks });
}

/** Exposed = 6-neighbours of opened cells. Follow ore only through opened-adjacent cells. */
async function mineOre(col) {
  W.step = 2;
  const pos = (await B.playerState()).pos;
  const eye = { x: pos.x, y: pos.y + 1.62, z: pos.z };
  const seeds = mission.tunnelYs.map((y) => [col.x, y, col.z]);
  const frontier = [];
  const seen = new Set();
  const pushNeighbours = ([x, y, z]) => {
    for (const [dx, dy, dz] of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]) {
      const c = [x + dx, y + dy, z + dz]; const k = key(...c);
      if (!seen.has(k) && !W.opened.has(k)) { seen.add(k); frontier.push(c); }
    }
  };
  seeds.forEach(pushNeighbours);
  let mined = 0;
  while (frontier.length && mined < mission.maxVeinBlocks) {
    const [x, y, z] = frontier.shift();
    const b = await S.peek(x, y, z);
    if (b.air || !ORE.test(b.id)) continue;
    if (Math.hypot(x + 0.5 - eye.x, y + 0.5 - eye.y, z + 0.5 - eye.z) > REACH) continue;
    if (y === LOW_Y - 1 && !(await S.floorSolid(x, y, z))) continue; // floor ore: block beneath must be solid
    const d = await S.touchesDanger(x, y, z);
    if (d) { log('lava_behind', { ore: { x, y, z }, at: d.pos, id: d.id, resolved: true }); continue; }
    if (!(await dropLandsReachable(x, y, z, pos))) continue;
    const r = await B.mineBlock(x, y, z);
    S.forgetBlock(x, y, z);
    if (!r.broken) continue;
    mined++; W.totals.ore++; W.totals.blocks++;
    W.opened.add(key(x, y, z));
    log('ore', { id: b.id, x, y, z });
    pushNeighbours([x, y, z]);
  }
}
async function dropLandsReachable(x, y, z, pos) {
  let ly = y - 1;
  while (ly > LOW_Y - 3) { const b = await S.peek(x, ly, z); if (!b.air) break; ly--; }
  const land = [x, ly + 1, z];
  if (W.opened.has(key(...land))) return true;
  return Math.hypot(land[0] + 0.5 - pos.x, land[2] + 0.5 - pos.z) <= 1.5 && Math.abs(land[1] - pos.y) <= 2;
}

async function placeTorch(col) {
  W.step = 0;
  if (!col) return;
  if (W.sinceTorch < mission.torchEvery) return;
  if (!(await B.selectItem('minecraft:torch', { keep: mission.keep }))) return;
  const c = mission.corridor;
  // Wall of the previous column; for the corridor that is +x, for a branch the +z wall.
  const prev = W.branch ? { x: col.x - W.branch.dir, z: col.z } : { x: col.x, z: col.z - c.dz };
  const wall = W.branch ? [prev.x, HIGH_Y, prev.z + 1, 'north'] : [prev.x + 1, HIGH_Y, prev.z, 'west'];
  const wb = await S.peek(wall[0], wall[1], wall[2]);
  if (wb.air) return;
  await B.faceBlock(wall[0], wall[1], wall[2]);
  const r = await B.placeAgainst(...wall);
  S.forgetBlock(prev.x, HIGH_Y, prev.z);
  W.sinceTorch = 0; W.totals.torches++;
  log('torch', { at: prev, result: r.result });
  await S.ensureTool(B.selectItem);
}

/** Walk over up to 3 drops that lie in cells we opened (never into unknown space), then back to the front. */
async function collect(drops) {
  W.step = 3;
  let n = 0;
  for (const d of drops) {
    if (n >= 3) break;
    const k = key(Math.floor(d.x), Math.floor(d.y), Math.floor(d.z));
    if (!W.opened.has(k) || d.dist > 4) continue;
    await B.walkTo(Math.floor(d.x) + 0.5, Math.floor(d.z) + 0.5, { onMiss: (m) => log('walk_miss', m) });
    n++; W.totals.drops++;
  }
  if (n && W.front) await B.walkTo(W.front.x + 0.5, W.front.z + 0.5);
  if (n) log('collected', { n });
}

/** At home: deposit, restock, craft, then resume or finish. */
async function station(needs, o) {
  const [chestA, chestB] = mission.chests;
  await B.openContainer(...chestA);
  const moved = await B.depositAll(mission.keep);
  W.totals.deposits++;
  log('deposit', { moved });
  let stock = await B.containerState();
  const have = (id) => (stock.containerSlots ?? []).filter((s) => s.id.endsWith(id)).reduce((a, s) => a + s.count, 0);
  const inv = await B.inventory();
  const cnt = (id) => inv.filter((s) => s.id.endsWith(id)).reduce((a, s) => a + s.count, 0);
  const wantPicks = Math.max(0, 2 - S.pickaxesLeft(inv));
  const wantTorch = cnt('torch') < 16 ? 4 : 0; // 4 crafts = 16 torches
  const crafts = [];
  if (wantPicks) {
    const sticks = Math.max(0, 2 * wantPicks - cnt('stick'));
    if (have('iron_ingot') >= 3 * wantPicks && (have('stick') >= sticks || have('planks') >= 2)) {
      await B.withdraw('iron_ingot', 3 * wantPicks);
      if (have('stick') >= sticks) await B.withdraw('stick', sticks);
      else { await B.withdraw('planks', 2); crafts.push(['minecraft:stick', 1]); }
      crafts.push(['minecraft:iron_pickaxe', wantPicks]);
    }
  }
  if (wantTorch && have('charcoal') + have('coal') >= wantTorch) {
    await B.withdraw(have('charcoal') >= wantTorch ? 'charcoal' : 'coal', wantTorch);
    if (cnt('stick') < wantTorch) {
      if (have('stick') >= wantTorch) await B.withdraw('stick', wantTorch);
      else if (have('planks') >= 2) { await B.withdraw('planks', 2); crafts.push(['minecraft:stick', 1]); }
    }
    crafts.push(['minecraft:torch', wantTorch]);
  }
  if (!S.hasFood(inv) && have('bread')) await B.withdraw('bread', 4);
  await B.closeContainer();
  if (!S.hasFood(inv) && !have('bread') && chestB) {
    await B.openContainer(...chestB); if (await B.withdraw('bread', 4)) log('restock', { bread: true }); await B.closeContainer();
  }
  for (const [item, n] of crafts) {
    const made = await B.craftAt(mission.craftingTable, item, n);
    W.totals.crafts += made;
    log(made ? 'craft' : 'craft_fail', { item, n, made, resolved: made > 0 });
  }
  const after = await B.inventory();
  if (!S.bestPickaxe(after) && !B.isDryRun()) W.exhausted = 'no pickaxe and cannot craft one (chests lack iron/sticks)';
  if (needs.food && !S.hasFood(after) && !B.isDryRun()) W.exhausted = 'no food in inventory or chests';
  const torchesAfter = after.filter((s) => s.id.endsWith('torch')).reduce((a, s) => a + s.count, 0);
  if (torchesAfter === 0 && !B.isDryRun()) W.exhausted = 'no torches and cannot craft them (need sticks + coal/charcoal) — mining without light is forbidden';
  if (needs.final || W.exhausted) throw new Stop(needs.reason ?? W.exhausted, 0);
  W.phase = 'resume'; W.route = routeToFront(); W.step = 0;
  log('resume', { front: W.front });
}

// ---------- REFLECT ----------
function reflect(final = false) {
  const recent = final ? journal : journal.slice(-60);
  const acts = store.reflect(recent);
  if (acts.some((a) => a.skill)) log('skill_update', { actions: acts });
}
function summary(reason, code) {
  const s = { runId, reason, code, iterations: W.iter, totals: W.totals, forbidden: [...W.forbidden], front: W.front, journal: journalPath };
  fs.writeFileSync(path.join(runsDir, `${runId}-summary.json`), JSON.stringify(s, null, 2));
  console.log('\n=== run summary ===\n' + JSON.stringify(s, null, 2));
}

// ---------- MAIN ----------
async function main() {
  if (args.notes) { console.log(JSON.stringify(store.reflect([], { notes: args.notes }), null, 2)); return 0; }
  B.setDryRun(args.dryRun);
  try { await B.health(1500); } catch (e) { console.error(`fatal: ${e.message}`); return 2; }
  console.log('skills index:\n' + store.index());
  for (const s of store.list()) store.view(s.fm.name); // load every seed skill in full (Hermes: err on loading)
  const gen = ++GEN;
  const deadline = Date.now() + args.maxMinutes * 60_000;
  let code = 0, reason = 'max-minutes reached';
  try {
    while (gen === GEN && Date.now() < deadline) {
      W.iter++;
      const o = await observe();
      const r = await orient(o);
      const d = decide(o, r);
      log('decide', { phase: W.phase, step: W.step, action: d.kind, col: d.col ?? d.to ?? null, used: o.used, picks: o.picks, torches: o.torches });
      await act(d, o);
      if (W.iter % 10 === 0) reflect();
      if (args.once) { reason = '--once'; break; }
    }
    if (gen !== GEN) reason = 'interrupted';
  } catch (e) {
    if (e instanceof Stop) { reason = e.message; code = e.code; }
    else { reason = `error: ${e.message}`; code = 1; console.error(e); }
  } finally {
    await B.rpc('player.release_all').catch(() => {});
    reflect(true);
    summary(reason, code);
  }
  return code;
}
process.exit(await main());
