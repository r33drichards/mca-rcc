---
name: lava-and-water
description: Keep the player away from lava, water and unsafe floors.
version: 1.0.0
tags: [safety, lava, water, danger, liquid, floor, bucket, leak, hp, food]
category: safety
---
# lava-and-water

## When to Use
- Before every mine, step or placement; whenever a liquid appears in any peek.

## Prerequisites
- A water bucket in the inventory; `touchesDanger` and `dangerNear` available.

## Procedure
- Never mine a block that has lava or water in any of its six neighbours (the one allowed peek).
- Never step onto a floor that is not solid; check the block below the target column first.
- Stop all movement if liquid is within 1.5 blocks of the player; mark the column forbidden.
- Eat at food <= 12; stop the run at hp < 8 and hand control to the operator.
- Plug a leak by placing cobbled deepslate or obsidian into the flowing lava against a solid neighbour.
- Never leave a water source in a room; pick it up immediately after use.

## Pitfalls
- Surface trips are the dangerous part, not the mine: the player took zombie + phantom damage at night outside and had to be rescued. Chop wood in daylight only, keep the sword on hotbar 0, and treat any `hostile` entity within 6 blocks as a stop-and-fight (`api:attackEntity(id)` after facing it).
- Never mine the block at foot level when walking a surface path — it is the floor; the player fell 10 blocks into a cave. Only clear feet+1 (head) and above.
- Oak canopies reach ground level; leaves at head height block walking — mine `*_leaves`, never `leaf_litter` (it is decoration, not solid).
- Carving upward into an unknown pocket can open a lava lake that pours down the wall; the peek must include the ceiling.
- Water turns flowing lava to a cobble rim and then stops; sources need water touching them to become obsidian.
- Flowing water carries the player down stairs; velocity nudges do not help.

## Verification
- `dangerNear(1.5)` returns null before every action; the forbidden-zone list only grows.
