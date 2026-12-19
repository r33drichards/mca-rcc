---
name: calibrated-walking
description: Move the player precisely with forward pulses and nudges.
version: 1.0.0
tags: [movement, walking, walk, corner, stuck, velocity, pulse, corridor]
category: movement
---
# calibrated-walking

## When to Use
- Any time the player must reach a specific (x, z), especially inside 1-wide tunnels.

## Prerequisites
- Only one control loop running; `player.input` and `player.set_velocity` available.

## Procedure
- Walk axis-aligned: fix the axis with the smaller error first, then the other.
- Distance d >= 0.7: hold forward for ms = (min(d,4) - 0.3 - 0.15) / 3.25 * 1000 at the axis yaw (0=+Z, 90=-X, 180=-Z, 270=+X).
- Distance d < 0.7: `set_velocity` nudge (0.15 along the axis ~ 0.4 blocks), then wait ~350 ms.
- Stop within 0.3 of the target; release every key twice after each pulse.
- Centre on the corridor axis (x + 0.5) before entering a 1-wide corridor.

## Pitfalls
- Stairs: the player moves ~5 blocks per 1-second forward press on a straight staircase; walk in 6-block chunks and re-read Y. A 1-wide notch between two stair blocks is a trap: shift to the stair's LOW half (its south side when ascending north) before stepping sideways onto it.
- When stuck for 2 polls, try forward+jump (clears 1-block rises) before flipping axis. Route through an open row when chests or a crafting table obstruct the corridor entrance.
- Toggle-sneak: a sneak press+release leaves sneaking ON; chests will not open while sneaking.
- A forward tap always moves at least 0.4 blocks because of momentum; never tap for sub-block corrections.
- Positions ending in .3 or .7 mean the hitbox is pressed against a wall; re-centre before continuing.
- A frozen position across three attempts means clipped into a block; mine the overlapping blocks instead of pushing.
- Velocity nudges are useless against flowing water; leave the water first.

## Verification
- After `walkTo`, the horizontal error is below 0.3 and misses is 0 for straight runs.
