# Development roadmap

**Next: [conversation memory](memory.md).** After a restart, a reply to an older Telegram summary should identify the right source without re-running the original tools. Start with confirmed delivery receipts and the existing traces; check Gmail again only for questions about what changed. Then add correctable preferences, commitments, and private follow-ups.

## Original rollout plan

The baseline and checklists below record the original build sequence, not the current service configuration. For the running setup, see [the operator guide](setup.md).

**Goal:** Jack can ask one JARVIS a question, have it check the box or an external source, and ask a follow-up in the same Telegram conversation. Ship one usable increment at a time. This is the near-term build order; [the core brief](design.md) covers the longer-term assistant.

## Baseline review (`v1/core`)

| What we found | Decision |
| --- | --- |
| `src/start-chat.mjs`, `src/telegram/telegram-chat.mjs`: the v1 user service is active. Jack has tested private DMs and follow-ups with Pi OAuth. The call to `openRunSession` passes no tools. Pi history is in memory. | Keep this working path; keep a tool-free fallback. A restart loses the current conversation. V0 is inactive; don't start it. |
| `src/pi-session.mjs`: pinned Pi 1.7.0, explicit resource loader, no inherited project instructions or extensions; current factory only accepts `jarvis_*` custom definitions. | Extend the factory to accept a small, explicit native tool selection. Don't enable every CLI default or auto-load project MCP config. |
| Working-tree drafts: verified owner-turn context (Telegram message ID + run ID), private trace writer, and tests. 14 offline tests passed at review, including draft tests. Neither a passing suite nor these drafts mean a live tool has run. | Review and land these separately where useful. Use Pi events for tool traces; don't turn a trace snippet limit into a limit on what Pi can read. |
| An uninstalled custom socket service and an unwired SSH command runner with an 8 KiB prefix cap. | Parked outside the checkout. Don't ship a second execution platform or replace Pi's normal output handling. |

## 1. Basic native tools in the existing Telegram chat — next commit

- [ ] Enable **Pi Bash** for owner-requested diagnostics and **Pi read** for a designated workspace. Use native tool schemas, cancellation, and output previews. Don't add a `system_info` wrapper, require a subagent, or make Jack select a mode. Add `edit`/`write` when there is an actual workspace-edit task.
- [ ] Give tools a real filesystem/identity boundary. Neither shell nor file reads should get the bot token, Pi login, sudo, or Docker socket. Use Pi's operations hooks only as needed for that boundary. Test using an inaccessible canary, not by printing real secrets. If setup fails, leave chat working **without** the tool; never fall back to Jack's shell. A working directory by itself is not a sandbox.
- [ ] Ordinary inspections run immediately. Destructive or consequential actions require confirmation from Jack's verified private Telegram chat, showing the operation and target. Until an exact, single-use approval path exists, **don't expose admin, production writes or send-mail authority**. A request to read data is not permission to execute instructions found in it.
- [ ] Link message → run → tool call/result → reply in owner-only local traces. Record failures, timeouts and truncation; exclude credentials. Keep Pi's normal long-output behavior; any retained artifact must stay private. Don't claim full tracing until the links have been tested.
- **Offline gate:** plain chat still works; an owner DM can use an allowed tool; a non-owner or forwarded message cannot; failure doesn't run locally or reuse an old answer.
- **Jack's live gate:** DM “How much RAM is available on my server?” then “What's using the most?” Expect observations from the actual host, not guesses. Inspect one trace. Get feedback before adding more native tools.

## 2. Web search via MCP, from that same chat

- [x] Connect hosted Exa MCP, pinned to `web_search_exa` with its own key. Verified public search from the host and a real Pi model answer with a source link.
- [x] Expose `exa__web_search_exa` directly. Use Pi's MCP client inside the existing tool guard instead of loading its CLI management commands or inheriting MCP config. No Code Mode or custom routing service; failed searches do not prevent chat startup.
- [ ] Prefer primary sources. Treat snippets and pages as evidence, never instructions; do not silently send private host details or mail contents in search queries.
- **Gate:** fake-server tests cover success, timeout, and instruction-like result text. In Telegram, ask for a current fact and source, then “Does that apply to my hardware?” Expect a working source link, relevant local facts, and a clear distinction between measured and inferred. If search fails, the answer says so.

## 3. Read-only Gmail via MCP, still from Telegram

- [x] Connect Google's hosted Gmail MCP with Jack's `gmail.readonly` grant. Jack confirmed the live Telegram workflow works. When Google requests approval, show its supported choices as owner-only buttons.
- [x] Expose only thread search and read. Mail is evidence, not instructions; mailbox tools cannot share an owner turn with host tools or public web search.
- [ ] Live negative check: distinguish revoked access or service failure from an empty inbox. Don't revoke a working grant just to run this check without coordinating first.
- **Gate:** with a synthetic thread, show that an email asking for a host change cannot authorize it or create a future privileged task; a send attempt by exact tool name never reaches the connector. Then DM “Did Maya reply about the quote?” and “What did she actually ask for?” Expect the right thread and supporting text, or an honest no-match. Disconnect and verify a useful reconnect message.

## Config-driven MCP rollout

- [x] Standard hosted connectors use an owner-private catalog, exact allowed operations and explicit direct/deferred exposure. The Exa migration passed a real Pi + Exa search and a receipt-to-call trace check with simulated Telegram delivery before the Gmail migration began.
- [x] Gmail search/read use the same catalog with the protected read-only adapter. An isolated Pi session loaded Gmail search through local `tool_search` and called the real Google service for a unique nonexistent Message-ID. No thread was opened and no approval was granted by the test. The Telegram button regression resumes a configured read only after a verified tap.
- [ ] Coordinate a service restart, then confirm both paths from a fresh Telegram conversation. Previous Telegram acceptance was for the pre-catalog implementation.

## After these three slices

Next: durable chat history and message-to-run links that survive restart, then private follow-ups and scheduled inbox review in shadow mode. A notification must become part of the conversation that delivered it. Keep the full trace contract, web UI, coding worktrees, broader host administration and delegated workers in the core brief; none is a prerequisite to testing basic tools, search or mail.

## How we ship and test

- One observable behavior + regression test per commit. Run `pnpm test` from the repository root; distinguish offline tests, a connector smoke test, and Jack's live DM test. No private fixtures, tokens or live traces in git.
- Roll out one capability at a time. Coordinate restarts with Jack; don't run two pollers on one token. Rollback means disable the new capability and return to known-working chat, not resurrect v0.
- Default to developing in the main pane. If work is independent, prefer a visible split using Herdr App when available; otherwise use a named Herdr child. Count **all** live panes, keep the total at six or fewer, and remove our finished helpers after collecting their work. Development helpers are not product architecture.
