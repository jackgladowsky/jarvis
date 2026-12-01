# Working on JARVIS

Product code lives in `src/`, with tests in `test/`. Start with `README.md` for the repo map and `docs/design.md` for the behavior contract. V0 is history, not a compatibility requirement. This file guides contributors (human or agent); it does not grant runtime privileges.

For live JARVIS service work (including restarts, configuration, backups and schedules), read the [jarvis-ops skill](.agents/skills/jarvis-ops/SKILL.md) before acting.

## Leave a history someone can bisect

- Commit one observable change at a time. Keep the implementation and the test that demonstrates it in the same commit. Separate unrelated refactors and design decisions; don't commit every edit or wait for an entire feature to be done.
- Use an imperative subject that names the behavior, e.g. `fix(v1): skip a nudge after the owner replies`. For a non-obvious change, record what failed, why, and how it was verified in the body. Capture useful experimental findings with a reproducible test or a short decision note, not raw session logs.
- Run the relevant checks, inspect the staged diff, and stage only files you intend to commit. For the current v1 suite: `pnpm test` from the repository root. Keep checkpoints runnable without live accounts. Never commit tokens, private traces, or host data.

## Design for more than one interface

- Keep the coordinator responsible for permissions, follow-ups, and durable state. Telegram and a future web UI should use the same coordinator, not maintain separate histories or authorization rules. A new interface is not a new trusted command source by default.
- Prefer names that describe behavior over framework terminology. Add a dependency, abstraction, or agent role only when a concrete use case warrants it. Distinguish proposed behavior from what a test actually proves.
