// skills.js — Hermes-style self-updating skill store (SKILL.md + .usage.json).
// Rule-based reflect(): lessons not logs, patch-before-create, read-before-write.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const DEFAULT_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'skills');
export const SECTIONS = ['When to Use', 'Prerequisites', 'Procedure', 'Pitfalls', 'Verification'];
const DESC_LIMIT = 60;
const INDEX_CHAR_CAP = 12_000; // ~3k tokens

function parseFrontmatter(text) {
  const m = text.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
  if (!m) throw new Error('missing frontmatter');
  const fm = {};
  for (const line of m[1].split('\n')) {
    const kv = line.match(/^(\w+):\s*(.*)$/);
    if (!kv) continue;
    let v = kv[2].trim();
    if (v.startsWith('[')) v = v.slice(1, -1).split(',').map((s) => s.trim()).filter(Boolean);
    else v = v.replace(/^["']|["']$/g, '');
    fm[kv[1]] = v;
  }
  return { fm, body: m[2] };
}
const fmt = (fm) => '---\n' + Object.entries(fm).map(([k, v]) => `${k}: ${Array.isArray(v) ? `[${v.join(', ')}]` : v}`).join('\n') + '\n---\n';

function splitSections(body) {
  const out = {}; let cur = null;
  for (const line of body.split('\n')) {
    const h = line.match(/^## (.+)$/);
    if (h) { cur = h[1].trim(); out[cur] = []; continue; }
    if (cur) out[cur].push(line);
  }
  for (const k in out) out[k] = out[k].join('\n').replace(/\s+$/, '');
  return out;
}
const joinSections = (title, secs) => `# ${title}\n\n` + SECTIONS.filter((s) => s in secs).map((s) => `## ${s}\n${secs[s]}\n`).join('\n');

export function validate(fm, body) {
  if (!fm.name || !/^[a-z0-9-]+$/.test(fm.name)) throw new Error(`bad name: ${fm.name}`);
  if (!fm.description || fm.description.length > DESC_LIMIT || !fm.description.endsWith('.')) {
    throw new Error(`description must be ≤${DESC_LIMIT} chars and end with a period: "${fm.description}"`);
  }
  if (!fm.category) throw new Error('missing category');
  if (!body || body.trim().length < 20) throw new Error('empty body');
  if (body.length > 100_000) throw new Error('body too large; split into references/');
}

export function openStore(root = DEFAULT_ROOT) {
  const usagePath = path.join(root, '.usage.json');
  const viewed = new Set();
  const readUsage = () => { try { return JSON.parse(fs.readFileSync(usagePath, 'utf8')); } catch { return {}; } };
  const bump = (name, extra = {}) => {
    const u = readUsage(); const e = u[name] ?? { use_count: 0, state: 'active', created_by: 'seed' };
    e.use_count += 1; e.last_activity_at = new Date().toISOString(); Object.assign(e, extra); u[name] = e;
    fs.mkdirSync(root, { recursive: true }); fs.writeFileSync(usagePath, JSON.stringify(u, null, 2));
  };
  const files = () => {
    if (!fs.existsSync(root)) return [];
    const out = [];
    for (const cat of fs.readdirSync(root, { withFileTypes: true })) {
      if (!cat.isDirectory() || cat.name.startsWith('.')) continue;
      for (const sk of fs.readdirSync(path.join(root, cat.name), { withFileTypes: true })) {
        const p = path.join(root, cat.name, sk.name, 'SKILL.md');
        if (sk.isDirectory() && fs.existsSync(p)) out.push(p);
      }
    }
    return out;
  };
  const load = (p) => { const { fm, body } = parseFrontmatter(fs.readFileSync(p, 'utf8')); return { fm, body, path: p, sections: splitSections(body) }; };
  const list = () => files().map(load);
  const find = (name) => { const p = files().find((f) => path.basename(path.dirname(f)) === name); if (!p) throw new Error(`no skill named ${name}`); return load(p); };

  /** Level-0 view: category → "- name: description", capped at ~3k tokens. */
  function index() {
    const byCat = {};
    for (const s of list()) (byCat[s.fm.category] ??= []).push(`- ${s.fm.name}: ${s.fm.description}`);
    let out = Object.entries(byCat).sort().map(([c, l]) => `${c}:\n${l.join('\n')}`).join('\n');
    if (out.length > INDEX_CHAR_CAP) out = out.slice(0, INDEX_CHAR_CAP) + '\n…(index truncated)';
    return out;
  }
  function view(name) { const s = find(name); viewed.add(name); bump(name); return fs.readFileSync(s.path, 'utf8'); }

  function write(s) { validate(s.fm, s.body); fs.writeFileSync(s.path, fmt(s.fm) + s.body); }
  const bumpVersion = (v) => { const p = String(v ?? '1.0.0').split('.').map(Number); p[2] = (p[2] || 0) + 1; return p.join('.'); };

  /** Append (or replace) text in a section. Refused unless view(name) was called first. Dedupes. */
  function patch(name, section, text, { replace = false } = {}) {
    if (!viewed.has(name)) throw new Error(`read-before-write: view("${name}") before patching it`);
    if (!SECTIONS.includes(section)) throw new Error(`unknown section ${section}`);
    const s = find(name);
    const cur = s.sections[section] ?? '';
    const line = text.trim();
    if (!replace && cur.includes(line.replace(/^- /, ''))) return { patched: false, reason: 'duplicate' };
    s.sections[section] = replace ? line : (cur ? cur + '\n' : '') + (line.startsWith('- ') ? line : `- ${line}`);
    s.body = joinSections(s.fm.name, s.sections);
    s.fm.version = bumpVersion(s.fm.version);
    write(s); bump(name, { last_patch: section });
    return { patched: true, version: s.fm.version };
  }

  function create({ name, category, description, tags = [], version = '1.0.0', sections = {} }) {
    const p = path.join(root, category, name, 'SKILL.md');
    if (fs.existsSync(p)) throw new Error(`skill ${name} exists; patch it instead`);
    const secs = Object.fromEntries(SECTIONS.map((s) => [s, sections[s] ?? '- (to be filled)']));
    const fm = { name, description, version, tags, category };
    const body = joinSections(name, secs);
    validate(fm, body);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, fmt(fm) + body);
    bump(name, { created_by: 'agent', use_count: 0 });
    return p;
  }

  /** Route free text to the skill whose tags/name overlap it most. */
  function route(text) {
    const words = new Set(text.toLowerCase().match(/[a-z_]+/g) ?? []);
    let best = null, score = 0;
    for (const s of list()) {
      const keys = [...(s.fm.tags ?? []), ...s.fm.name.split('-'), s.fm.category];
      const n = keys.filter((k) => words.has(k.toLowerCase())).length;
      if (n > score) { best = s.fm.name; score = n; }
    }
    return best;
  }

  /**
   * Rule-based reflection over journal entries [{kind, ...}].
   * Only resolved, repeated patterns become lessons; one-offs and unresolved failures never do.
   */
  function reflect(entries, { notes } = {}) {
    const actions = [];
    const apply = (name, section, text) => {
      try { view(name); const r = patch(name, section, text); if (r.patched) actions.push({ skill: name, section, text }); }
      catch (e) { actions.push({ skill: name, error: e.message }); }
    };
    const count = (kind, keyFn = () => '') => {
      const m = new Map();
      for (const e of entries.filter((x) => x.kind === kind)) { const k = keyFn(e); m.set(k, (m.get(k) ?? 0) + 1); }
      return m;
    };
    for (const [, n] of count('walk_miss', (e) => `${Math.round(e.pos?.x ?? 0)},${Math.round(e.pos?.z ?? 0)}`)) {
      if (n >= 3) { apply('calibrated-walking', 'Pitfalls', 'Repeated misses at one corner mean the hitbox is catching the tunnel mouth: finish the minor axis to within 0.1 and use sub-block nudges for the last blocks before turning.'); break; }
    }
    if ([...count('lava_behind').values()].some((n) => n >= 1) && entries.some((e) => e.kind === 'lava_behind' && e.resolved)) {
      apply('lava-and-water', 'Pitfalls', 'Lava can sit one block past a face that looked clean: after opening a block, re-peek the six neighbours of the NEW exposure before walking into it, because the first peek only covered the old face.');
    }
    const lat = entries.filter((e) => e.kind === 'latency' && e.avgMs > 200);
    if (lat.length >= 2) apply('rpc-conventions', 'Pitfalls', 'Sustained bridge latency above 200 ms usually means a second control loop is still issuing RPCs; stop everything, confirm the generation token, then resume.');
    const stuck = count('walk_stuck', (e) => e.axis ?? '');
    if ([...stuck.values()].some((n) => n >= 2)) apply('calibrated-walking', 'Pitfalls', 'A frozen position with forward held means the hitbox is clipped into a block; mine the blocks the hitbox overlaps instead of pushing harder.');
    const craftFail = entries.filter((e) => e.kind === 'craft_fail' && e.resolved);
    if (craftFail.length >= 2) apply('chest-and-crafting', 'Pitfalls', 'craft.item returns crafted:0 when the table screen is not actually open; wait for container.state.screen == CraftingScreen before crafting.');
    if (notes) {
      const m = notes.match(/^(?:(\w[\w -]*?):\s*)?([\s\S]+)$/);
      const section = SECTIONS.find((s) => s.toLowerCase() === (m?.[1] ?? '').toLowerCase()) ?? 'Pitfalls';
      const text = m?.[2] ?? notes;
      const target = route(text);
      if (target) apply(target, section, text); else actions.push({ error: 'no skill matched the note; not creating from a one-off' });
    }
    return actions.length ? actions : [{ note: 'Nothing to save.' }];
  }

  return { root, index, view, patch, create, list, reflect, route, usage: readUsage };
}
