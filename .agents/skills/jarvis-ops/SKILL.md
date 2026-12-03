---
name: jarvis-ops
description: Operate the JARVIS Telegram user service. Use for status checks, restarts, configuration and MCP changes, trace triage, state backups and restores, or requests to create, inspect, or cancel schedules.
---

# JARVIS operations

This is an operator runbook for the repo, not a tool or a grant of authority for the Telegram agent. On jacks-server, read `~/.agents/skills/server-operations/SKILL.md` first for host-specific inventory and backup locations. Verify live state rather than assuming the inventory is current.

## Identify the running service

Run as the service owner, not root. Use the **user** unit `jarvis.service`. The old v0 system unit was archived outside systemd; the current service was formerly named `jarvis-v1.service`. Never start v0 or run `pnpm chat` on the production token alongside the poller.

```sh
systemctl --user show jarvis.service -p ActiveState -p SubState -p MainPID -p NRestarts -p Result -p WorkingDirectory -p EnvironmentFiles -p FragmentPath -p DropInPaths
systemctl is-active jarvis.service
```

The system-scope check should find no active service. If both are active, coordinate a handoff; don't restart blindly. The checkout contains code; `~/.jarvis/` contains private state. Inspect modes or file sizes rather than printing `chat.env`, OAuth grants, Pi auth, mail, or raw traces. Don't dump the process environment or the entire unit.

## Restart or change config

1. Confirm the change and an idle restart window with the owner. A restart interrupts active turns, invalidates pending approvals, and sends a startup DM. Note the current PID, restart count and known-good code/config so you can revert this change alone.
2. From the reported working directory, run `pnpm test` for code changes. For MCP edits, keep `~/.jarvis/mcp.json` at 0600 and its directory at 0700; run `pnpm mcp:check`. This checks config and contacts enabled standard servers for discovery; it doesn't invoke their tools. See [setup](../../../docs/setup.md) for scoped credentials, Gmail approvals and opt-outs. Do not widen permissions to make a check pass.
3. If the **unit or a drop-in** changed, run `systemctl --user daemon-reload`. Code, `chat.env` and catalog changes alone don't need a reload. At the agreed time run `systemctl --user restart jarvis.service` and repeat the status check. Verify a fresh PID that stays active without a rising restart count.
4. Verify the fresh session's startup delivery receipt, not just `active`. A fallback greeting proves Telegram delivery, not model health. For recall changes, check `memory.restore` on the first verified owner DM; only bounded, confirmed chat history returns, not old tools or approvals. For connector changes, distinguish catalog discovery from an owner-approved live test.

If unhealthy, inspect bounded recent unit logs **locally** and report only sanitized errors. Revert the changed config/drop-in or use the known-good v1 revision without overwriting unrelated work. Reload only if needed, restart in the agreed window and repeat verification. Do not loop restarts to obtain a greeting or turn v0 back on.

## Trace or storage issues

- Start with `pnpm trace:report` from the checkout. For a specific delivery use `pnpm trace --delivered <chat-id> <message-id>` privately; see [trace inspection](../../../docs/traces.md). `--full` can disclose chat and tool contents. An attempted send with no receipt is uncertain, not permission to resend.
- For disk pressure, start with `du -sh ~/.jarvis/traces` and `df -h ~/.jarvis`. Don't delete traces, grants or the rollback tree to make room. For a consistent backup, coordinate a stop or use a consistent filesystem snapshot; confirm the intended backup volume is mounted, use an owner-only destination outside the checkout and workspace, and preserve modes. Verify the archive against the source and record a checksum before moving any data.
- Restore into a fresh private staging directory, verify checksum, ownership and modes, then coordinate a stopped-service cutover. Keep the displaced state until verified; never merge a v0 tree into v1. Document the private backup location and rollback steps in the host inventory, not in git.

## Schedule requests

First distinguish **“have JARVIS follow up in chat”** from **“run a host maintenance job on a schedule.”** The checkout implements [one-shot Chat reminders and public research starts](../../../docs/subagents.md). Verify the running version supports `spawn_task` with `trigger: once` before promising one. Only confirm a reminder after an authenticated scheduling receipt. Do not substitute cron, a shell agent, a second poller, or the v0 scheduler.

For an explicitly approved, narrowly scoped host job, use the [user timer checklist](references/user-timers.md). For daily product follow-ups, verify the running version supports `trigger: recurring`; the daily Gmail digest needs connected read-only Gmail search. If the provider requires consent, report the blocker once; do not simulate a button tap. Other recurrence patterns are not implemented. A timer is a trigger, not permission to access mail, message the owner, or delegate more work.
