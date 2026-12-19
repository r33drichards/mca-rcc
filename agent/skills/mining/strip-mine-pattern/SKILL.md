---
name: strip-mine-pattern
description: Drive the 2-high strip corridor with branches and torches.
version: 1.0.0
tags: [mining, strip, corridor, branch, ore, vein, torch, drops, tunnel]
category: mining
---
# strip-mine-pattern

## When to Use
- Whenever the mission is "mine ore from the home room" and the health/food gate says ok.

## Prerequisites
- A usable pickaxe selected; torches in inventory; home chests and crafting table known.

## Procedure
- Corridor runs along one axis from the origin; branches leave it every 3 blocks, 14 long, alternating E/W.
- Each column: check both tunnel blocks and the floor below for danger, then mine the lower block then the upper, then walk into the column.
- Inspect only blocks exposed by the tunnel (walls, ceiling, floor of the column); never scan beyond.
- Mine exposed ore and follow the vein only through blocks adjacent to already-opened space and whose drop lands in reachable space.
- Place a torch on the wall of the previous column every 6 blocks.
- Collect item entities within the opened cells before moving on.
- Return to deposit at 32 used slots or when the last pickaxe drops below ~10 durability.

## Pitfalls
- Blocks break in one tick on this server but each still costs pickaxe durability (~250 per iron pick).
- Crafting into a full inventory drops the product on the floor; deposit before crafting.
- Mining floor ore leaves a hole in the walkway; only take floor ore when the block below it is solid.

## Verification
- Every opened column has solid floor at y-1 and no liquid neighbour; the journal shows ore counts rising.
