# mca-rcc

A pure-Java **Fabric client mod** for Minecraft **26.3** that exposes the local
client over a loopback JSON-RPC + SSE HTTP bridge (`127.0.0.1:25591`), so an
external agent can read the world, drive the player, and run Lua in-JVM via
`debug.eval`.

See [INSTALL-26.3.md](INSTALL-26.3.md) for build, install, RPC surface, and
troubleshooting. Build and run the tests with JDK 25 and `./gradlew build`.

The optional [Node.js mining agent](agent/README.md) includes a sample mission.
For **Minecraft 1.21.1 / ReconnectedCC 2.0**, use
[mca-rcc-1.21.1](https://github.com/r33drichards/mca-rcc-1.21.1).

## Check the local bridge

```bash
curl -s localhost:25591/health
curl -s localhost:25591/rpc -d '{"method":"player.state","params":{}}'
curl -s localhost:25591/rpc -d '{"method":"debug.eval","params":{"code":"return api:entitiesJson(16)"}}'
```

## Baritone from Lua

Install [Baritone 1.20.0 API for Fabric](https://github.com/cabaletta/baritone/releases/tag/v1.20.0)
alongside the bridge. In `debug.eval`, use the global `baritone` or
`require("baritone")`.

```lua
local bt = require("baritone")
assert(bt.available, bt.error)
return {version = bt.version, status = bt.status(), selections = bt.selections()}
```

| Lua API | Result |
|---|---|
| `baritone.api` | The native `BaritoneAPI` class |
| `baritone.primary()` | The primary `IBaritone`, including pathing, mining, building, following, farming, exploration, flight, input, selections, and events |
| `baritone.provider()` | The native provider, including the world scanner, schematic system, and command system |
| `baritone.settings()` | Baritone's native settings |
| `baritone.setting(name [, value])` | Read or change a setting in memory using Baritone's setting format |
| `baritone.class(name)` | A public Baritone API class by package-relative or full name, or a fully qualified Minecraft class |
| `baritone.status()` | Pathing and calculation state, goal, process, and selection count |
| `baritone.selections()` | Current boxes with their corners, bounds, and dimensions |
| `baritone.select(x1, y1, z1, x2, y2, z2)` | Add a box using absolute block coordinates |
| `baritone.command(text)` | Queue a Baritone command and return its job ID. The leading `#` is optional. |
| `baritone.command_status(id)` | Read a job's state without waiting. Returns `nil` for an unknown or expired ID. |
| `baritone.cancel_command(id)` | Remove a command that is still queued |

LuaJava can also load Minecraft and Fabric classes by full name and create
proxies for their public interfaces. For example, construct a native goal and
use it with one of Baritone's pathing processes.

```lua
local GoalXZ = baritone.class("pathing.goals.GoalXZ")
local goal = luajava.new(GoalXZ, 100, 200)
baritone.primary():getCustomGoalProcess():setGoalAndPath(goal)
```

Use the command queue for operations that scan or otherwise do heavy work.
Each `debug.eval` runs on the game thread, and the queue dispatches commands
on a separate worker in submission order.

```lua
return baritone.command("sel pos1 100 60 100")
```

Submit `sel pos2` and then `sel cleararea` or `sel replace` after checking the
selection. Pass the returned ID to `baritone.command_status(id)` in a later
eval to check dispatch. A `dispatched` result with `recognized = true` means
Baritone accepted the command name. Baritone reports argument errors in its
local chat output, and an active job such as mining can continue after
dispatch. Queue `stop` to halt Baritone's current activity.
