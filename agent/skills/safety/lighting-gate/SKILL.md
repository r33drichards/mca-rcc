---
name: lighting-gate
description: Never open new rock without torches in the bag.
version: 1.0.0
tags: [torch, light, lighting, mobs, safety, sticks, charcoal, gate, required-resource]
category: safety
---
# lighting-gate

## When to Use
- Before every `open`/`ore` action, and when planning crafting at the station.

## Prerequisites
- Torch count is part of the observe step (`inventory` filtered on `*torch`).

## Procedure
- Treat torches as a REQUIRED mining resource, like the pickaxe: `torches == 0` ⇒ no mining. Route home immediately (do not finish the branch).
- Place a torch every 6 columns on the floor block behind you; count placements and verify `block_at` shows `torch`.
- At the station, craft torches before pickaxes when sticks are scarce: 1 stick + 1 coal/charcoal → 4 torches; a pickaxe costs 2 sticks.
- Plan torch budget per sortie: `columns_planned / 6 + 2`; go home when the bag drops below 4.
- If no sticks/planks/logs exist in inventory or chests, torches cannot be crafted → the required resource is exhausted: deposit, write the reason, terminate. Wood only comes from the surface.

## Pitfalls
- The first long run placed 18 torches then silently mined 150 more blocks in the dark; the loop was only counting placements, not gating on stock.
- Depositing with a blanket "everything not on the keep list" rule sent charcoal (torch fuel) into the chest; keep coal/charcoal/sticks/planks on the keep list or the withdraw list.
- Ladders cannot be uncrafted back into sticks.

## Verification
- Loop status shows `torches >= 1` whenever `phase == mine`; a `torch` event appears at least every 6 columns; run ends with reason `no torches…` rather than mining dark.
