# agent/ — OODA mining agent for mca-rcc

A standalone Node 18+ (ESM, no dependencies) agent that strip-mines from the
home room through the loopback bridge at `http://127.0.0.1:25591`, and keeps a
Hermes-style store of self-updating skills under `agent/skills/`.

## Run with a local 26.3 client

From the repository root, copy the example once.

```bash
cp -n agent/mission.example.json agent/mission.json
```

Edit `agent/mission.json` to match your world. The example uses fictional
coordinates. Check the route, storage, tunnel heights and exclusion zone
before running the agent. Git ignores the local mission and run journals.

Start with a single observation while the client is running.

```bash
node agent/ooda.js --dry-run --once
```

When the site is ready, start a timed run.

```bash
node agent/ooda.js --max-minutes 30
```

| Flag | Meaning |
|---|---|
| `--max-minutes N` | wall-clock budget (default 30); the run ends with a final deposit |
| `--dry-run` | observe only; every mutating RPC is printed instead of sent |
| `--once` | a single OODA iteration, then exit |
| `--mission file.json` | alternative mission config (default `agent/mission.json`) |
| `--reflect-with-notes "Section: lesson"` | route an operator lesson into the best-matching skill and exit (no bridge needed) |
| `MCA_BRIDGE=http://host:port` | env override for the bridge URL |

If the bridge is unreachable the agent prints one line and exits with code 2.
Exit 0 = mission ended cleanly (resource exhausted, corridor complete, budget
reached); exit 1 = emergency stop (hp < 8, liquid within 1.5 blocks) or crash.
Every run writes `agent/runs/<id>.jsonl` (journal) and `<id>-summary.json`.

## The loop

```
          ┌──────────── generation token: only one loop may run ────────────┐
          │                                                                  │
 OBSERVE  │ player.state · inventory (durability) · latency · entities/drops │
    │     │ exposed blocks of the current column (6-neighbour peeks only)    │
    ▼     │                                                                  │
 ORIENT   │ hp/food gate · dangerNear(1.5) · needs: deposit ≥32 slots,       │
    │     │ pickaxe worn/missing, torches < 4, no food → "go home"            │
    ▼     │                                                                  │
 DECIDE   │ one action: open column → mine exposed ore + vein-follow →        │
    │     │ collect drops → torch every 6 → next column (corridor / branch)   │
    │     │ or walk a waypoint home → deposit → craft → walk back              │
    ▼     │                                                                  │
 ACT      │ bounded RPC sequence (bridge.js), keys released twice afterwards  │
    │     │                                                                  │
    ▼     │                                                                  │
 REFLECT  │ append journal entry; every 10 iterations and at exit,            │
    └─────┤ skills.reflect(journal) patches a skill when a pattern repeats    │
          └──────────────────────────────────────────────────────────────────┘
```

Files: `bridge.js` (RPC client, calibrated walker, containers, crafting),
`safety.js` (liquid peeks, floor check, hp/food gate, tool selection),
`skills.js` (store), `ooda.js` (planner + loop), `mission.json` (site config).

## Mission config (`mission.json`)

The example puts home at (100.5, 100.5); chests at (101,-58,99) and (100,-58,99);
crafting table at (101,-58,100). The corridor runs north (−Z) along
x = 100 from z = 98, two blocks high at y −58/−57 on the y −59 floor;
branches east and west every 3 blocks, 14 long. `entryColumns` / `entryPath`
describe how to get from home to the corridor mouth around the chest that sits
on the corridor line (walks via x = 99.5) — verify this path is clear on
site before the first run. `forbidden` is the lava pocket (x ≤ 94 inside
the room). `keep` lists what never gets deposited.

## Safety rules (all enforced in code)

- Never mine a block with lava or water in any of its 6 neighbours — the only
  world peek beyond blocks already exposed to the tunnel (no x-ray scans).
- Never step onto a floor that is not solid; the floor under every column is
  checked before it is opened.
- Stop immediately if liquid is within 1.5 blocks of the player (exit 1).
- Stop at hp < 8; eat at food ≤ 12; go home when there is nothing to eat;
  end the run if the chests hold no food either.
- Vein-follow only through blocks adjacent to space we opened, within reach,
  and only when the drop will land in reachable space; floor ore only if the
  block beneath it is solid.
- Deposit at 32 used slots; craft replacements only after depositing (crafting
  into a full inventory drops the product).
- Required-resource exhaustion (no pickaxe and cannot craft one: 3 iron +
  2 sticks; no food anywhere) → final deposit, summary, exit 0.

## How skills update

`agent/skills/<category>/<name>/SKILL.md` holds YAML frontmatter (`name`,
`description` ≤ 60 chars ending with a period, `version`, `tags`, `category`)
and the sections When to Use / Prerequisites / Procedure / Pitfalls /
Verification. `.usage.json` beside them tracks use counts (never inside a skill).

At start the loop prints the index (≈3k tokens max) and loads every seed skill
in full. `reflect()` is rule-based (no LLM in the loop) and follows the Hermes
rules: lessons not logs, patch the loaded skill before creating, never create
from a one-off or an unresolved failure, read-before-write (a patch is refused
unless the skill was viewed first), duplicates are dropped, versions bump.

Patterns it recognises: ≥3 `walk_miss` at one corner → movement pitfall;
resolved `lava_behind` → safety pitfall; repeated latency > 200 ms → bridge
pitfall; repeated `walk_stuck` → movement pitfall; resolved `craft_fail` →
logistics pitfall. Operator lessons go in by tag routing:

```bash
node agent/ooda.js --reflect-with-notes "Procedure: Re-centre on x+0.5 before every branch turn."
```

The optional `Section:` prefix picks the section (default Pitfalls); the text is
matched against each skill's tags/name and appended to the best match. An
unroutable note is reported, not turned into a new skill.
