---
name: pickaxe-lifecycle
description: Monitor pickaxe durability and recover when it breaks.
version: 1.1.0
tags: [pickaxe, durability, tool, break, craft, sticks, iron, monitor, logistics]
category: logistics
---
# pickaxe-lifecycle

## When to Use
- Every mining step (before each `world.mine_block`) and whenever a mine call fails or returns `broken:false`.

## Prerequisites
- `inventoryJson()` exposes `durability` / `maxDurability` per tool; the active pick lives in hotbar slot 1.

## Procedure
- Observe: read inventory; `picks = items where id == iron_pickaxe`; `held = pick in slot 1`. Publish `pick.dur` and `picksLeft` in the loop status every step.
- Rotate early: if `held.durability <= 3`, SWAP the next pick into slot 1 (`inventory.click{slot, button:1, mode:'SWAP'}`) before mining, not after the break — a vanished tool leaves an empty slot and the mine call silently fails.
- When `picks.length == 0`: stop mining immediately, walk the recorded PATH home, deposit, then craft at the table: withdraw iron ingots + sticks (or planks → sticks) from the chests, `craft.open_table`, `craft.item iron_pickaxe` per 3 iron + 2 sticks, spare sticks + charcoal → torches.
- If crafting is impossible (no sticks and no planks, or < 3 iron) the required resource is exhausted: final deposit, write the reason, terminate.
- Budget: an iron pick is ~250 blocks. Plan return trips so the last pick does not die at the far end of a branch.

## Pitfalls
- A spent pick (durability ≤ 3) stays in the inventory after rotation. Choose the replacement by MAX durability and treat ≤ 3 as unusable, or the rotation ping-pongs between two dead picks (seen live: `rotated pick, dur 3` twice in a row).
- Count `picksLeft` as usable picks only; the gate must fire when that count is 0 even though dead picks still occupy slots.
- Verified cycle (2026-10-09): pick spent → home → deposit → craft 2 picks + 20 torches from 59 iron / 13 sticks / charcoal → back out on PATH → mining. Sticks are consumed 2 per pick and 1 per 4 torches; keep logs in the KEEP list so the station can make more.
- Sticks, not iron, are the usual limiter underground (no logs); one pickaxe costs 2 sticks and 4 torches cost 1.
- `craft.item` reports `crafted:0` even on success — count the item before/after.
- `ensurePick` must run before EVERY mine call; a check once per slice let the pick die mid-branch.
- Never deposit charcoal/coal or sticks with the junk — keep them on the withdraw list.

## Verification
- Loop status shows `pick.dur` decreasing and `picksLeft`; a swap event fires before durability reaches 0; after a craft cycle `picksLeft >= 1`.
