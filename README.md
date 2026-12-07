# JARVIS

JARVIS is Jack’s private [web workspace](docs/setup.md#standalone-owner-workspace). In standalone mode the verified owner can use the configured host, search, memory and read-only Gmail tools, including in-chat approvals. No bot token or Telegram connection is required. The legacy Telegram transport with a tool-free web mirror is still available for rollback. JARVIS keeps a local trace of its runs and restores recent chat text after restarts, not old tool runs or approvals.

## Run the tests

From the repository root, with Node 22.19+ and pnpm 10:

```sh
pnpm install --frozen-lockfile --ignore-scripts
pnpm test
```

The suite runs offline without a bot token or OAuth grant. To try chat, follow the [setup guide](docs/setup.md). Use a separate test bot for foreground runs; don’t start a second poller on the production token.

## Where things live

| Path | Contents |
| --- | --- |
| [`SOUL.md`](SOUL.md) | JARVIS’s voice and working style, read once per Pi session as part of the system prompt. After editing it, send `/reload` in standalone owner Chat; it does not grant tool permissions. |
| `~/.jarvis/MEMORY.md` (private, optional) | Private working notes JARVIS can maintain during verified owner turns, without per-edit approval; see [owner notes](docs/memory.md#owner-notes-memorymd). |
| `~/.jarvis/skills/` | Owner-installed workflows; see [skill layout, semantic search and exact loading](docs/skills.md). |
| `src/` | App entrypoints, Pi session, native tools, and owner-turn checks. Telegram starts at `src/start-chat.mjs`. |
| `src/telegram/` | Owner chat, formatting, startup messages, and approval buttons. |
| `src/web/` | Private HTTP chat and the React/TypeScript workspace. Preview build: `pnpm web:build`. Publish UI only: `pnpm web:deploy`. |
| `src/memory/` | Shared text transcript, restart context, and [private Telegram recall](docs/setup.md#search-earlier-telegram-conversations) using MiniLM and SQLite. |
| `src/mcp/` | Connector configuration, tool registration, and the protected Gmail adapter. |
| `src/trace/` | Private session, model, and tool tracing. |
| `test/` | Runtime regression tests. |
| `scripts/` | Versioning and release checks. |
| [`examples/mcp.json`](examples/mcp.json) | Credential-free example of the MCP catalog. |

Private configuration, credentials, workspace, and traces live **outside the checkout** in `~/.jarvis/`. The repo root is the current app, not a wrapper around a `v1/` package.

## Guides

- [Dashboard and Chat](docs/dashboard.md): two native views in one workspace, plus the optional legacy Glance installation.
- [Setup and operation](docs/setup.md): Telegram, host access, MCP, Gmail consent, and migration.
- [JARVIS ops skill](.agents/skills/jarvis-ops/SKILL.md): check or restart the live user service, verify changes, and manage host maintenance timers.
- [Trace inspection](docs/traces.md): reconstruct a delivered reply or check session health.
- [Conversation memory proposal](docs/memory.md): restart continuity, semantic recall, and what a subagent may see.
- [Background tasks](docs/subagents.md): delegate multi-step work to subagents now or on a schedule; get checkpoints, reminders, and daily Gmail digests in private Chat. Build and revise private static-site previews with project files and isolated JavaScript tests. For changes to JARVIS itself, a repo task edits a separate worktree and returns a local branch after restricted Docker tests. No automatic push, merge, or production deploy.
- [Product design](docs/design.md) and [development roadmap](docs/roadmap.md): intended behavior and acceptance tests.
- [Contributing](CONTRIBUTING.md) and [security](SECURITY.md).
