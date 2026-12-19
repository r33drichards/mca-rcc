# How Hermes Agent does self-updating skills

Reference notes on NousResearch's `hermes-agent` (github.com/NousResearch/hermes-agent, snapshot of `main` on 2026-10-09) and how it turns task experience into reusable, self-maintained skills. Quotes are from the repo source or its docs; file paths are repo-relative.

## 1. The pattern in one paragraph

A skill is a Markdown file (`SKILL.md`, YAML frontmatter + body) that holds *procedural memory*: how to do one class of task well for this user. At session start the agent only sees a ~3k-token index (name + one-line description per skill) and is told to load any plausibly relevant skill in full before acting. During the task it may patch a skill it found wrong. After every turn, a forked background copy of the agent re-reads the conversation and asks "should any skill/memory be saved or updated?", writing through the same `skill_manage` tool. A periodic "curator" then prunes: unused skills go `active -> stale -> archived`, and an optional LLM pass merges narrow skills into class-level umbrellas. Bloat is fought at every layer: a 60-char description budget, a 100k-char body cap, "lessons, not logs" authoring rules, a do-not-capture list, read-before-write enforcement, an advisory linter, a JSONL audit ledger with rollback, and never-delete-only-archive.

Hermes does **not** have a formal `draft -> verified` state. The nearest things are: (a) the `## Verification` section every skill must carry, (b) an opt-in `skills.write_approval` gate that stages agent writes under `~/.hermes/pending/skills/` for human review, and (c) the usage-driven lifecycle `active / stale / archived` plus `pinned`.

## 2. Concrete mechanics

### Storage and format
- Root: `~/.hermes/skills/` ("the primary directory and source of truth" per docs). Skills sit in category folders, e.g. `mlops/axolotl/SKILL.md`, with optional `references/`, `templates/`, `scripts/`, `examples/`, `assets/`. Project-local skills: `<repo>/.hermes/skills/` or `<repo>/.agents/skills/` (highest precedence, loaded only after the repo is trusted). `skills.external_dirs` adds read-only roots; `skills.create_dir` redirects new agent-created skills.
- Sidecars: `.usage.json` (telemetry + lifecycle state), `.curator_state`, `.curator_ledger.jsonl` (every mutation, before/after manifests, content-addressed blobs under `~/.hermes/.curator_backups/blobs/`), `.archive/` (archived skills), `.hub/` (lock, quarantine, audit log), `.bundled_manifest` (origin hashes of shipped skills).
- Frontmatter (`skills/AGENTS.md`): `name`, `description`, `version`, `author`, `license`, `platforms`, `metadata.hermes.{tags,category,related_skills,config,requires_tools,fallback_for_toolsets,...}`, `required_environment_variables`. Format is compatible with the agentskills.io standard.
- Body section order (hard-tested in `tests/skills/test_authoring_standards.py`): `## When to Use`, `## Prerequisites`, `## How to Run`, `## Quick Reference`, `## Procedure`, `## Pitfalls`, `## Verification`. Target "~200 lines for a complex skill, ~100 simple" (`skills/AGENTS.md`).
- Hard limits (`tools/skill_manager_tool.py`): `SKILL_PROMPT_DESC_LIMIT = 60` chars for new skills' descriptions ("one sentence, trigger first, ends with a period"), `MAX_DESCRIPTION_LENGTH = 1024`, `MAX_NAME_LENGTH = 64`, `MAX_SKILL_CONTENT_CHARS = 100_000`. Over-long body error says to split into "a smaller SKILL.md with supporting files in references/".

### Loading at task start (progressive disclosure)
- Level 0: the system prompt (built in `agent/prompt_builder.py`) embeds an `<available_skills>` index grouped by category, `- name: description` per line. Docs: ~3k tokens. Level 1: `skill_view(name)` returns the full SKILL.md. Level 2: `skill_view(name, file_path=...)` returns one support file. Skills gated by missing toolsets or wrong platform are hidden from the index entirely.
- The prompt is directive: "Before replying, scan the skills below." ... "you MUST load it with skill_view(name) and follow its instructions." ... "Err on the side of loading" and "Only proceed without loading a skill if genuinely none are relevant" (`agent/prompt_builder.py`). Users can also force-load with `/skill-name` (up to five stacked).
- One-shot sessions get a leaner variant: "load one with skill_view(name) only when it carries domain knowledge you lack" and "do not create or edit skills" (`agent/oneshot_footprint.py`), because there is no later session to reuse them.
- If context compression prunes a loaded skill it is replaced by a `[SKILL_PRUNED]` marker; the "## Skill Safety Rule" tells the agent to reload it with `skill_view` before relying on it.

### Creating / updating during the task (foreground)
- Standing guidance: "When you work out a non-trivial workflow, record it with skill_manage for future reuse." (`SKILLS_GUIDANCE`, `agent/prompt_builder.py`). The skills block adds: "If a skill has issues, fix it with skill_manage(action='patch')." and "After difficult/iterative tasks, offer to save as a skill."
- `skill_manage` actions: `create`, `patch` (preferred for small fixes), `edit`, `delete`, `write_file`, `remove_file`. The validator rejects missing `name`/`description`, over-budget descriptions, empty bodies, oversized files.
- `/learn <dir|url|notes|"this workflow">` is a slash command that uses the normal tools to gather material and author a SKILL.md in house style; re-running on the same topic merges rather than duplicating. Large corpora become a lean SKILL.md index plus `references/<topic>.md` files.

### Reflection after every turn (background review)
`agent/background_review.py`: "After every turn `AIAgent.run_conversation` may spawn a daemon thread that replays the conversation snapshot in a forked AIAgent and asks 'should any skill/memory be saved or updated?'". The fork reuses the parent's prompt cache, runs under a tool whitelist (`skills_list`, `skill_view`, `skill_manage`, memory tool), and never touches the main conversation. Key prompt content (`_SKILL_REVIEW_PROMPT`, `_LESSON_LAYER_BLOCK`, `_DO_NOT_CAPTURE_BLOCK`):
- Bias to action: "Be ACTIVE — most sessions produce at least one skill update" and "A pass that does nothing is a missed learning opportunity".
- Target library shape: "CLASS-LEVEL skills, each with a SKILL.md of always-on rules" and a small topical `references/` set; "not an umbrella hoarding a references/ file per session".
- Signals that warrant a write: user corrected style/format/verbosity ("Frustration signals ... are FIRST-CLASS skill signals"); user corrected the workflow; a non-trivial technique or fix emerged; a loaded skill "turned out to be wrong, missing a step, or outdated. Patch it NOW."
- Preference order: (1) patch a skill that was loaded this session, (2) patch an existing umbrella, (3) add `references/<topic>.md`, `templates/`, or `scripts/` under an umbrella, (4) only then create a new class-level skill whose name "MUST NOT be a specific PR number, error string, feature codename".
- Lesson quality rules: "A pitfall is a generalizable rule + one clause of WHY"; "No PR/issue numbers, dates, ticket IDs, or quoted user text as content"; "The same lesson learned twice is ONE rule"; fix in place, "do not append 'UPDATE: actually...'"; do not restate what AGENTS.md or tool schemas already teach.
- Do NOT capture: environment-dependent failures, "Negative claims about tools or features", transient errors that resolved, one-off task narratives, and unresolved failures ("never the dead ends, and never dressed up as best practice").
- Read-before-write is enforced by `tools/skill_manager_guards.py`: a patch/edit/overwrite of an existing file is refused unless `skill_view` was called on that same target within the review. Memory vs. skills split: memory is "who the user is and what the current situation ... [is]"; skills are "how to do this class of task for this user".
- Opt-in human gate: `skills.write_approval: true` stages all agent writes in `~/.hermes/pending/skills/`.

### Lifecycle and anti-bloat maintenance (curator)
`agent/curator.py` + `tools/skill_usage.py`: inactivity-triggered (idle >= 2h, last run >= `interval_hours` = 168). Only skills marked `created_by: agent` (or adopted) are managed; hub-installed skills are never touched; bundled skills only with `curator.prune_builtins: true`.
1. Deterministic pass, always on: `active -> stale` after `stale_after_days` (14) without use, `-> archived` (moved to `.archive/`) after `archive_after_days` (30). Never-used skills get a grace floor; `pinned` and cron-referenced skills are exempt. "never delete, only archive (recoverable)".
2. LLM consolidation pass, opt-in (`curator.consolidate: true`): a forked agent with no terminal surveys the library and keeps / patches / merges into umbrellas / archives with a mandatory `absorbed_into=<umbrella>`; "Deletes without a verified forwarding target are refused". It flags "skills whose NAME is too narrow" and is told "If you end the pass with fewer than 10 archives, you stopped too early". A tar.gz snapshot is taken first; `hermes curator rollback` restores it. Every mutation is ledgered in `.curator_ledger.jsonl` with single-edit rollback.
- Advisory linter (`tools/skill_linter.py`) flags `incident-log-shape` (dense PR/issue numbers), `references-sprawl` (> 60 reference files), marketing words, and shell-utility names where a native tool exists. Warns, never blocks.
- Telemetry: `skill_view`/`skill_manage` calls bump `use_count`/`last_activity_at` in `.usage.json`; `hermes insights` reports skill usage; the memory timeline shows a skill "as soon as it has a learning signal".

## 3. Checklist: replicating this in an OODA loop

**Observe**
- Keep skills as `SKILL.md` files under a single root, one folder per skill, optional `references/`, `scripts/`, `templates/`. Frontmatter: `name`, `description` (<= 60 chars, trigger-first sentence), `version`, `tags`, `category`.
- Keep a sidecar usage/lifecycle file (`.usage.json`: `use_count`, `last_activity_at`, `state`, `pinned`, `created_by`). Never put telemetry in the skill itself.

**Orient**
- At loop start inject only the index: category -> `name: description`. Hard-cap the description so the index stays ~3k tokens.
- Prompt: scan the index; if any skill is even partially relevant, load it in full and follow it; err on loading. Provide `skill_view(name)` and `skill_view(name, file)` for levels 1 and 2.
- If context compaction drops a loaded skill, leave a marker and require reload before acting on it.

**Decide / Act**
- Expose one mutation tool (`skill_manage`: create / patch / write_file / delete) with validation: required frontmatter, description budget, body size cap, body must have content, section order.
- Mid-task rule: if a loaded skill is wrong, patch it now; after a hard multi-step task, offer to save a skill.
- Enforce read-before-write: refuse a patch unless the target was viewed in this pass.
- Optional human gate: stage writes to `pending/` when approval is on.

**Reflect / update-skill (after each task or turn)**
- Run the reflection as a separate, cheap, tool-restricted agent over the transcript, off the main context (fork, background thread, shared prompt cache).
- Give it: bias to act; signals (user corrections, frustration, new technique, wrong loaded skill); preference order patch-loaded > patch-umbrella > add-reference > create-new; naming rule (class-level, never incident-specific); "lessons, not logs" (rule + mechanism, no IDs/dates/quotes, dedupe, fix in place); do-not-capture list (env failures, negative tool claims, transient errors, one-offs, unresolved failures).
- Let it answer "Nothing to save." explicitly.

**Maintain (periodic, idle-triggered)**
- Deterministic: `active -> stale` (14d) `-> archived` (30d) based on usage; grace for never-used; honor `pinned`; archive, never delete.
- Optional LLM pass: merge narrow skills into umbrellas, require an `absorbed_into` target for every archive, snapshot before and support rollback, log every mutation to an append-only ledger.
- Advisory lint: incident-log shape, reference sprawl (> 60 files), marketing words.
- Distinguish facts about the user/situation (memory) from how-to-do-a-class-of-task (skills) and route each to its store.

## Sources
- https://github.com/NousResearch/hermes-agent (source files: `agent/prompt_builder.py`, `agent/background_review.py`, `agent/curator.py`, `agent/oneshot_footprint.py`, `tools/skill_manager_tool.py`, `tools/skill_manager_guards.py`, `tools/skill_usage.py`, `tools/skill_ledger.py`, `tools/skill_linter.py`, `skills/AGENTS.md`)
- https://github.com/NousResearch/hermes-agent/blob/main/website/docs/user-guide/features/skills.md
- https://github.com/NousResearch/hermes-agent/blob/main/website/docs/user-guide/features/curator.md
- https://github.com/NousResearch/hermes-agent/blob/main/website/docs/user-guide/features/memory.md
- https://github.com/NousResearch/hermes-agent-self-evolution (DSPy + GEPA skill/prompt optimization, separate repo)
- https://www.marktechpost.com/2026/06/24/nous-research-adds-learn-to-hermes-agents-skills-system-capturing-workflows-as-slash-commands-without-hand-writing-skill-md/
- https://toknow.ai/posts/hermes-agent-nousresearch-self-improving-reflective-learning/
- https://www.truefoundry.com/blog/what-is-hermes-agent
