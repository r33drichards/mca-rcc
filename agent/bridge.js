// bridge.js — thin client for the mca-rcc loopback JSON-RPC bridge.
// Node 18+, ESM, no deps. Every RPC is one HTTP POST to /rpc.
import { setTimeout as delay } from 'node:timers/promises';
import { performance } from 'node:perf_hooks';

export const BASE = process.env.MCA_BRIDGE ?? 'http://127.0.0.1:25591';
export const YAW = { '+z': 0, '-x': 90, '-z': 180, '+x': 270 }; // 0=+Z(S) 90=-X(W) 180=-Z(N) 270=+X(E)

const MUTATING = /^(player\.(set_velocity|set_rotation|input|press_key|release_all|set_hotbar_slot|pillar_up|teleport|respawn)|world\.(mine_block|place_block|use_item|interact_entity|mine_down|bridge)|container\.|inventory\.|craft\.|chat\.)/;
let dryRun = false;
export function setDryRun(v) { dryRun = !!v; }
export const isDryRun = () => dryRun;

export class BridgeError extends Error {
  constructor(msg, extra = {}) { super(msg); Object.assign(this, extra); }
}

async function post(path, body, timeoutMs) {
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const r = await fetch(BASE + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: ac.signal,
    });
    return await r.json();
  } catch (e) {
    const why = e.name === 'AbortError' ? `timed out after ${timeoutMs} ms` : (e.cause?.code ?? e.message);
    throw new BridgeError(`bridge unreachable at ${BASE}${path} (${why}) — is the Minecraft client running with mca-rcc loaded?`, { unreachable: true });
  } finally { clearTimeout(t); }
}

/** POST /rpc. Throws BridgeError on transport or {ok:false} replies; returns `result`. */
export async function rpc(method, params = {}, { timeoutMs = 20_000 } = {}) {
  if (dryRun && MUTATING.test(method)) {
    console.log(`[dry-run] ${method} ${JSON.stringify(params)}`);
    return { dry: true, pos: { x: 0, y: 0, z: 0 }, broken: true, open: false, crafted: 0 };
  }
  const resp = await post('/rpc', { method, params }, timeoutMs);
  if (!resp || resp.ok !== true) {
    const err = resp?.error ?? {};
    throw new BridgeError(`${method} failed: ${err.code ?? 'error'}: ${err.message ?? JSON.stringify(resp)}`, { rpc: method });
  }
  return resp.result;
}

export async function health(timeoutMs = 1500) {
  const r = await post('/health', undefined, timeoutMs);
  if (!r?.ok) throw new BridgeError(`bridge /health returned ${JSON.stringify(r)}`, { unreachable: true });
  return true;
}

/** debug.eval: Lua errors come back as {ok:false,error} INSIDE result. */
export async function lua(code, timeoutMs = 5000) {
  const r = await rpc('debug.eval', { code, timeout_ms: timeoutMs });
  if (r?.ok === false) throw new BridgeError(`lua error: ${r.error}`, { rpc: 'debug.eval' });
  return r.result;
}

export const blockAt = (x, y, z) => rpc('world.block_at', { x, y, z }); // {id, air}
export const playerState = () => rpc('player.state');                 // {pos,blockPos,rot,health,food,...}
export const entities = (radius = 6) => lua(`return api:entitiesJson(${radius})`).then((s) => JSON.parse(s));
/** Main inventory 0-35 with durability (from ScriptApi.inventoryJson). */
export const inventory = () => lua('return api:inventoryJson()').then((s) => JSON.parse(s));

/** Accurate sleep: short slices so timer coarsening can't stretch it. */
export async function sleep(ms) {
  const end = performance.now() + ms;
  for (let left = ms; left > 1; left = end - performance.now()) await delay(Math.min(left, 50));
}

export async function latencyProbe(n = 4) {
  const t = [];
  for (let i = 0; i < n; i++) { const s = performance.now(); await health(3000); t.push(performance.now() - s); }
  return { avgMs: t.reduce((a, b) => a + b, 0) / n, maxMs: Math.max(...t) };
}

/** Hold keys for ~ms (ticks = ms/50), then release twice (belt and braces). Returns pos. */
export async function pulse(keys, ms, { yaw, pitch } = {}) {
  const ticks = Math.max(1, Math.min(400, Math.round(ms / 50)));
  const p = { keys, ticks };
  if (yaw !== undefined) p.yaw = yaw;
  if (pitch !== undefined) p.pitch = pitch;
  const r = await rpc('player.input', p, { timeoutMs: ticks * 50 + 5000 });
  await rpc('player.release_all');
  await rpc('player.release_all');
  return r.pos;
}

export function yawPitchTo(from, x, y, z) {
  const ex = from.x, ey = from.y + 1.62, ez = from.z;
  const dx = x + 0.5 - ex, dy = y + 0.5 - ey, dz = z + 0.5 - ez;
  const yaw = (Math.atan2(-dx, dz) * 180) / Math.PI;
  const pitch = (-Math.atan2(dy, Math.hypot(dx, dz)) * 180) / Math.PI;
  return { yaw, pitch };
}

export async function faceBlock(x, y, z) {
  const st = await playerState();
  const { yaw, pitch } = yawPitchTo(st.pos, x, y, z);
  await rpc('player.set_rotation', { yaw, pitch });
  return { yaw, pitch };
}

/**
 * Calibrated axis-aligned walker (field notes): forward held `ms` moves
 * ≈ 0.15 + 3.25·ms/1000 blocks; a tap always moves ≥ 0.4, so below 0.7 we
 * nudge with set_velocity. Minor axis is fixed first to avoid corner snags.
 */
export async function walkTo(tx, tz, { tol = 0.3, maxIters = 40, onMiss } = {}) {
  let pos = (await playerState()).pos;
  if (dryRun) { console.log(`[dry-run] walkTo ${tx},${tz} from ${pos.x.toFixed(1)},${pos.z.toFixed(1)}`); return { pos, misses: 0 }; }
  const axes = [['x', tx], ['z', tz]].sort((a, b) => Math.abs(pos[a[0]] - a[1]) - Math.abs(pos[b[0]] - b[1]));
  let misses = 0;
  for (const [axis, target] of axes) {
    let still = 0;
    for (let i = 0; i < maxIters; i++) {
      pos = (await playerState()).pos;
      const d = target - pos[axis];
      const ad = Math.abs(d);
      if (ad < tol) break;
      const dirKey = (axis === 'x' ? (d > 0 ? '+x' : '-x') : (d > 0 ? '+z' : '-z'));
      const before = pos[axis];
      if (ad >= 0.7) {
        const ms = ((Math.min(ad, 4) - 0.3 - 0.15) / 3.25) * 1000;
        await pulse(['forward'], Math.max(50, ms), { yaw: YAW[dirKey], pitch: 0 });
      } else {
        const v = Math.sign(d) * Math.min(0.15, Math.max(0.05, (ad / 0.4) * 0.15));
        await rpc('player.set_velocity', axis === 'x' ? { vx: v, vy: 0, vz: 0 } : { vx: 0, vy: 0, vz: v });
        await sleep(350);
      }
      const after = (await playerState()).pos[axis];
      if (Math.abs(after - before) < 0.05) still++; else still = 0;
      if (Math.abs(target - after) > ad + 0.2) { misses++; onMiss?.({ axis, pos: { x: pos.x, z: pos.z }, target }); }
      if (still >= 3) throw new BridgeError(`walk stuck on ${axis} at (${pos.x.toFixed(2)}, ${pos.z.toFixed(2)}) heading ${dirKey}`, { stuck: true, pos });
    }
  }
  pos = (await playerState()).pos;
  const err = Math.hypot(pos.x - tx, pos.z - tz);
  if (err > tol * 1.5) { misses++; onMiss?.({ axis: 'final', pos: { x: pos.x, z: pos.z }, target: { x: tx, z: tz } }); }
  return { pos, misses };
}

export const mineBlock = (x, y, z, timeout = 200) => rpc('world.mine_block', { x, y, z, timeout }, { timeoutMs: timeout * 50 + 5000 });
/** Places the held item AGAINST block (x,y,z) on `side` (up/down/north/south/east/west). */
export const placeAgainst = (x, y, z, side, hand = 'main') => rpc('world.place_block', { x, y, z, side, hand });
export async function useItemAt(x, y, z, hand = 'main') { await faceBlock(x, y, z); return rpc('world.use_item', { hand }); }

export const containerState = () => rpc('container.state');
export async function openContainer(x, y, z, want) {
  await faceBlock(x, y, z);
  await rpc('container.open', { x, y, z });
  for (let i = 0; i < 12; i++) {
    await sleep(150);
    const st = await containerState();
    if (st.open && (!want || st.screen === want)) return st;
  }
  if (dryRun) return { open: false, containerSlots: [], playerSlots: [] };
  throw new BridgeError(`container at ${x},${y},${z} did not open`);
}
export const closeContainer = () => rpc('container.close');

/** Shift-click every player stack not on the keep list into the open container. */
export async function depositAll(keep = []) {
  const st = await containerState();
  let moved = 0;
  for (const s of st.playerSlots ?? []) {
    if (keep.some((k) => s.id.endsWith(k))) continue;
    await rpc('container.click', { slot: s.slot, button: 0, mode: 'QUICK_MOVE' });
    moved++;
  }
  return moved;
}
/** Pull up to `n` of item `id` from the open container (stack granularity). */
export async function withdraw(id, n) {
  const st = await containerState();
  let got = 0;
  for (const s of st.containerSlots ?? []) {
    if (got >= n || !s.id.endsWith(id)) continue;
    await rpc('container.click', { slot: s.slot, button: 0, mode: 'QUICK_MOVE' });
    got += s.count;
  }
  return got;
}

/** Crafting needs the table screen actually open; open_table's `opened` is unreliable. */
export async function craftAt([x, y, z], item, n = 1) {
  await faceBlock(x, y, z);
  await rpc('craft.open_table', { x, y, z });
  let ok = false;
  for (let i = 0; i < 12 && !ok; i++) { await sleep(150); ok = (await containerState()).screen === 'CraftingScreen'; }
  if (!ok && !dryRun) throw new BridgeError('crafting table screen did not open');
  const r = await rpc('craft.item', { item, count: n });
  await rpc('craft.close');
  return r.crafted ?? 0;
}

/** Put `id` in hand: select it if in hotbar, else SWAP it into a spare hotbar slot. Returns false if absent. */
export async function selectItem(id, { keep = [] } = {}) {
  const inv = await inventory();
  const it = inv.find((s) => s.id.endsWith(id));
  if (!it) return false;
  if (it.slot < 9) { await rpc('player.set_hotbar_slot', { slot: it.slot }); return true; }
  const hot = inv.filter((s) => s.slot < 9);
  let h = [...Array(9).keys()].find((i) => !hot.some((s) => s.slot === i));
  if (h === undefined) h = (hot.find((s) => !keep.some((k) => s.id.endsWith(k))) ?? { slot: 8 }).slot;
  await rpc('inventory.click', { slot: it.slot, button: h, mode: 'SWAP' }); // pack slots 9-35 share menu ids
  await rpc('player.set_hotbar_slot', { slot: h });
  return true;
}

export const FOOD = /bread|cooked_|baked_potato|apple|carrot|melon_slice|cookie|pumpkin_pie|beetroot_soup|mushroom_stew|rabbit_stew/;
export async function eat() {
  const inv = await inventory();
  const food = inv.find((s) => FOOD.test(s.id));
  if (!food) return { ate: false };
  await selectItem(food.id);
  await rpc('player.input', { keys: ['use'], ticks: 45, pitch: 0 }, { timeoutMs: 10_000 });
  await rpc('player.release_all');
  return { ate: true, item: food.id, food: (await playerState()).food };
}
