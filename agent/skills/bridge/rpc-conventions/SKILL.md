---
name: rpc-conventions
description: Talk to the mca-rcc bridge correctly before any RPC.
version: 1.0.0
tags: [bridge, rpc, latency, eval, lua, loop, generation]
category: bridge
---
# rpc-conventions

## When to Use
- Before issuing any RPC to http://127.0.0.1:25591/rpc, or when latency or replies look wrong.

## Prerequisites
- Minecraft 26.3 client running with the mca-rcc jar; `GET /health` returns `{"ok":true}`.

## Procedure
- POST `{"method","params"}`; the envelope is `{ok, result}` or `{ok:false, error:{code,message}}`.
- `debug.eval` is special: Lua errors arrive as `{ok:false, error}` INSIDE `result`; always check both layers.
- `api` inside eval is userdata, not a table: call methods with `api:fn()`, never `pairs(api)`.
- `api:inventoryJson()` / `api:entitiesJson(r)` return JSON strings; parse them on the caller side.
- `world.mine_block{x,y,z,timeout}` blocks until the block is gone and returns `{broken, ticks}`.
- Run exactly one control loop; every loop iteration checks a generation token and exits if it changed.
- Sleep below 1.5 s by polling in short slices, never one long timer.

## Pitfalls
- A second live loop (stale closure) doubles RPC traffic and pushes latency from ~25 ms to ~1 s; movement becomes chaos.
- `craft.open_table` reports `opened:false` even when it worked; trust `container.state.screen` instead.
- `player.teleport` is rejected by the server; never plan around it.

## Verification
- `latencyProbe()` average under 60 ms when idle; `player.state.inWorld == true`.
