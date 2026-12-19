// safety.js — the rules that keep the bot out of lava, water and holes.
// The ONLY world peek beyond exposed blocks is the 6-neighbour liquid check.
import { blockAt, playerState, inventory, eat, FOOD, isDryRun } from './bridge.js';

export const LIQUID = /minecraft:(lava|water|flowing_lava|flowing_water|bubble_column)$/;
export const NON_SOLID = /air|torch|lava|water|bubble_column|cave_vines|vine|grass|fern|flower|sapling|snow$|light$|_sign$|_button$|_rail/;
export const PICKAXE = /_pickaxe$/;
const N6 = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];

const cache = new Map();
export function forgetBlock(x, y, z) { cache.delete(`${x},${y},${z}`); }
export function forgetAll() { cache.clear(); }
/** Cached read; call forgetBlock after mutating a position. */
export async function peek(x, y, z) {
  const k = `${x},${y},${z}`;
  if (!cache.has(k)) cache.set(k, await blockAt(x, y, z));
  return cache.get(k);
}

/** Returns {pos,id} of the first liquid among the 6 neighbours of (x,y,z), else null. */
export async function touchesDanger(x, y, z) {
  for (const [dx, dy, dz] of N6) {
    const b = await peek(x + dx, y + dy, z + dz);
    if (LIQUID.test(b.id)) return { pos: { x: x + dx, y: y + dy, z: z + dz }, id: b.id };
  }
  return null;
}

/** True when the block directly below (x,y,z) can be stood on. */
export async function floorSolid(x, y, z) {
  const b = await peek(x, y - 1, z);
  return !b.air && !NON_SOLID.test(b.id);
}

/** Any liquid in the 3x3x3 shell around the player's feet (all faces of the occupied cells)? */
export async function dangerNear(radius = 1.5) {
  const { blockPos: bp } = await playerState();
  const r = Math.max(1, Math.floor(radius));
  for (let dx = -r; dx <= r; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -r; dz <= r; dz++) {
    if (Math.hypot(dx, dz) > radius) continue;
    const b = await peek(bp.x + dx, bp.y + dy, bp.z + dz);
    if (LIQUID.test(b.id)) return { pos: { x: bp.x + dx, y: bp.y + dy, z: bp.z + dz }, id: b.id };
  }
  return null;
}

/**
 * Health/food gate. Returns {action:'stop'|'retreat'|'ate'|'ok', ...}.
 * stop  : hp < 8   — operator must look at this.
 * ate   : food <= 12 and we had food.
 * retreat: food <= 12 and no food in inventory — go home for bread.
 */
export async function hpFoodGate(state) {
  const st = state ?? (await playerState());
  if (st.health < 8) return { action: 'stop', reason: `hp ${st.health} < 8` };
  if (st.food <= 12) {
    if (isDryRun()) return { action: 'ok', note: 'dry-run: would eat' };
    const r = await eat();
    if (r.ate) return { action: 'ate', ...r };
    return { action: 'retreat', reason: `food ${st.food} <= 12 and nothing to eat` };
  }
  return { action: 'ok' };
}

/** Best pickaxe in the inventory (prefers the most-worn one that still has >8 uses). */
export function bestPickaxe(inv) {
  const picks = inv.filter((s) => PICKAXE.test(s.id));
  const usable = picks.filter((s) => (s.durability ?? 1) > 8).sort((a, b) => (a.durability ?? 0) - (b.durability ?? 0));
  return usable[0] ?? null;
}
export const pickaxesLeft = (inv) => inv.filter((s) => PICKAXE.test(s.id) && (s.durability ?? 1) > 8).length;
export const hasFood = (inv) => inv.some((s) => FOOD.test(s.id));
export const slotsUsed = (inv) => inv.length; // one entry per non-empty stack, 36 max
export const inventoryFull = (inv, threshold = 32) => slotsUsed(inv) >= threshold;

/** Ensure a usable pickaxe is selected. Returns {ok, id, durability} or {ok:false}. */
export async function ensureTool(selectItem) {
  const inv = await inventory();
  const p = bestPickaxe(inv);
  if (!p) return { ok: false, reason: 'no usable pickaxe' };
  await selectItem(p.id);
  return { ok: true, id: p.id, durability: p.durability, left: pickaxesLeft(inv) };
}

/** True when (x,z) is inside the mission's forbidden zone. */
export const inForbidden = (zone, x, z) => !!zone && x <= zone.maxX && z >= zone.minZ && z <= zone.maxZ;
