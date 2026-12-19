# Field notes from driving mca-rcc live (2026-10-09)

Raw lessons from a live session controlling the client through the bridge
from a browser page (javascript fetch → /rpc). These feed the OODA agent's
initial skills.

## Bridge / RPC facts
- `/rpc` POST `{"method","params"}` → `{ok, result}`; errors come back as `{ok:false, error}`
  inside `result` for `debug.eval`.
- `world.mine_block{x,y,z,timeout}` blocks until broken; returns `{broken, ticks}`.
  On this server blocks broke in 1 tick (pickaxe durability still consumed:
  an iron pick lasts ~250 blocks).
- `world.block_at{x,y,z}` → `{air, id}`. ~12–25 ms each when the bridge is idle.
- `debug.eval{code}` runs Lua with `api` userdata (NOT a table — `pairs(api)` fails).
  `api:blockAt(x,y,z)` in a Lua loop scanned 100k blocks in ~300 ms (that is
  x-ray; the user asked for NO x-ray — only inspect blocks that are exposed to
  the tunnel, plus the one safety peek below).
- `api:inventoryJson()`, `api:entitiesJson(r)` return JSON strings.
- `container.open{x,y,z}` then `container.state` → `{screen, containerSlots, playerSlots}`
  (slot numbers are menu slot ids); `container.click{slot,button,mode:'QUICK_MOVE'}`
  shift-transfers. `container.open_inventory` + `inventory.click{slot,button,mode:'SWAP'}`
  swaps a main-inventory slot into hotbar `button`.
- `craft.item` only works with a crafting screen actually open: `craft.open_table{x,y,z}`
  first (its `opened:false` is a lie — check `container.state.screen == 'CraftingScreen'`).
  2×2 inventory crafting needs `container.open_inventory` first. Crafting into a FULL
  inventory silently drops the result on the ground.
- `world.place_block{x,y,z,side}` places AGAINST block (x,y,z) on `side`
  (`up` on the floor block puts the new block at y+1). Buckets do not work with
  it — aim with `player.set_rotation` (compute yaw/pitch to the block) and call
  `world.use_item`. Yaw: 0=+Z, 90=−X, 180=−Z, 270(−90)=+X.
- `player.press_key{key,action:press|release}` holds vanilla keys; several can be
  held at once (forward+sprint+jump = sprint-jump). `player.input` (new RPC)
  packages that.
- `player.set_velocity` is only good for sub-block nudges (vz 0.15 ≈ 0.4 blocks)
  and is useless against water current.
- `player.teleport` gets rejected by the server (snaps back).
- `player.pillar_up{block,target_y}` needs the block in the HOTBAR and headroom
  mined first; it scatters blocks if the player drifts.

## Control-loop lessons (the expensive ones)
- A hidden browser pane throttles `setTimeout` to 1 s. Every "100 ms tap"
  became a 1 s run. Implement `sleep` for < 1.5 s as a spin on `fetch('/health')`.
- Never run two control loops at once. Stale loops kept issuing RPCs after I
  "replaced" them (closures captured the old `J` object) — bridge latency went
  from 25 ms to 1000 ms and movement became chaos. Use a generation token that
  every loop checks (`window.GEN === gen`) and wait for old loops to exit.
- Walking calibration (this client): forward held `ms` moves ≈ 0.15 + 3.25·ms/1000
  blocks; a tap always moves ≥ 0.4 (momentum). Walk axis-aligned (fix the minor
  axis first) or you snag on tunnel-mouth corners (hitbox 0.6 wide).
- A 1-wide corridor needs the player centred (x+0.5) before entering.
- Positions `x.3`/`x.7` mean pressed against a wall; `y = −59.5` meant standing
  on a 1.5-tall cobblestone wall; a frozen position means clipped into a block —
  mine the blocks the hitbox overlaps.
- Flowing water carried the player down the staircase to bedrock. Keep water
  sources out of rooms; pick the source back up immediately.

## Danger lessons
- Mining through a wall opened a lava lake above the tunnel.
  Rule now: never mine a block that has lava/water in any of its 6 neighbours
  (the one allowed "peek"), never step onto a floor that isn't solid, stop if
  lava is within 1.5 blocks, keep a water bucket, eat at food ≤ 12.
- The water front turns flowing lava to a cobble rim and then stops (cobble
  blocks the water); sources need water touching them (side/above) → obsidian.
- Plugging the leak: place cobbled deepslate/obsidian INTO the flowing lava
  against a solid neighbour (`side:'north'` of the block at z+1).
