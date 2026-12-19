---
name: chest-and-crafting
description: Deposit loot and craft replacements at the home station.
version: 1.0.0
tags: [logistics, chest, container, craft, crafting, deposit, pickaxe, torch, sticks, inventory]
category: logistics
---
# chest-and-crafting

## When to Use
- On return trips, when inventory is >= 32 slots, or when tools or torches run low.

## Prerequisites
- Standing within reach (~4.7) of the chest or crafting table; nothing else open.

## Procedure
- `container.open{x,y,z}` then poll `container.state` until `open` is true; slot ids are menu slots.
- Deposit with `container.click{slot,button:0,mode:'QUICK_MOVE'}` on every player slot not on the keep list.
- Withdraw with the same click on container slots; stacks move whole.
- Craft only with `CraftingScreen` actually open: `craft.open_table` then poll state, then `craft.item{item,count}`, then `craft.close`.
- Pickaxe = 3 iron ingots + 2 sticks; sticks = 2 planks -> 4; torches = 1 coal/charcoal + 1 stick -> 4.
- Hotbar swaps: `inventory.click{slot:<pack slot 9-35>, button:<hotbar 0-8>, mode:'SWAP'}` then `player.set_hotbar_slot`.

## Pitfalls
- 2x2 inventory crafting needs `container.open_inventory` first; table recipes need the table screen.
- Crafting into a full inventory silently drops the result; make room first.
- `craft.open_table` returns `opened:false` even on success; check the screen name instead.

## Verification
- After deposit, `inventory()` holds only keep-list items; after crafting, `crafted` > 0 and the item is in the inventory.
