# Persistent memory and integrations that just work

**Status:** original planning brief, not an inventory of the v1 runtime. The baseline in §1 describes v0. For the current v1 memory design and build order, start with [Conversation memory](memory.md); for available integrations, see [setup](setup.md). It states what JARVIS should do, how good
systems do it today, and the flows the work must produce. It deliberately does
not pin down architecture: the implementing model chooses the design, as long
as the flows and the acceptance criteria in §6 hold.

**Scope:** the two gaps that make JARVIS feel weak in daily use — memory that
does not persist between sessions and workers, and integrations that never
just work. Nothing else in this doc is a new feature.

## 1. The problem, as it feels

Two experiences, both real, both reported by the owner (Nov 2026):

**Amnesia between things.** JARVIS has memory on disk — markdown notes in
`~/.jarvis/data/notes/` (`about.md`, `decisions.md`, `todo.md`,
`preferences.md`, `projects/<slug>.md`), a session archive, and a local
SQLite FTS5 index behind the `search_memory` tool (added July 2026). But
nothing puts any of it in front of the model automatically. Session start
injects exactly one memory overlay, the small `SOUL.md` voice file; everything
else is read on demand, only if the model notices it should look. Background
workers run in isolated git worktrees with their own sessions and share no
brief with the main chat or with each other. So every session starts cold,
every worker starts cold, and work done in one place is invisible in the
next. The user experiences this as "it doesn't remember anything" — which is
the one thing a personal assistant is for.

**Integrations that never just work.** The only integration path is MCP
(`src/integrations/mcp-manager.ts`, `docs/mcp-integrations.md`). It ships
with zero real integrations — `mcp-servers.example.json` is placeholders —
and each real one is a DIY server install: find the package, wire tokens into
the host service environment, restart the service, declare `read_only`,
manage approval flows. MCP connectivity broke repeatedly in July 2026
("restore HTTP MCP connectivity", "support pinned MCP connections"), and each
breakage is the owner's problem to debug. Compare with a good assistant: you
connect an account once, it stays connected, and when it breaks you get one
clear message saying what broke and what to do. JARVIS currently offers none
of that.

A note on history: the amnesia is not an oversight. `DESIGN.md` deliberately
chose "no broad dynamic memory injection" (May 2026) to keep token cost
bounded and the system prompt small. That was a reasonable bet at the time.
This plan revisits it because the experience cost turned out to be larger
than the token cost it was avoiding — and the fix below is designed to
respect the original concern: a small, bounded brief, not a transcript dump.

## 2. Goals

- **JARVIS remembers across sessions.** A new session knows who the owner
  is, what is open, what was decided, and what happened recently — without
  being asked, and without the owner re-explaining.
- **JARVIS remembers across workers.** A background worker starts with the
  context it needs, and what it learns or finishes lands back in the main
  session's memory. No work is stranded in a worktree.
- **Connecting an integration takes minutes, not an afternoon.** One guided
  flow, no hand-editing server configs, no service restarts to add an
  account, no token plumbing by the owner.
- **Integrations stay working or fail loudly.** Health is monitored; a broken
  integration says so in one clear message with the fix, instead of silently
  returning nothing.
- **The assistant stays a daily driver.** All of this serves the existing
  goal in `DESIGN.md`: genuinely useful, persistent, reachable from anywhere
  via Telegram — not a demo.

Non-goals: multi-user support; a web UI; new model providers; local LLM
inference; any change to the single-owner allowlist or the audit log as the
safeguard. The source/data separation (`~/jarvis/` vs `~/.jarvis/`) stays
load-bearing — memory and integration state live in data, never in source.

## 3. How good systems do it today

This section is the reference behavior. The implementation does not need to
copy any one system; it needs to produce these experiences. Muse is the
running example because it is the system the owner compares JARVIS against.

### 3.1 Memory: push, not pull

Good assistants treat memory as **system-injected context, not something the
model has to remember to ask for**. The distinction matters more than the
storage format:

- **Curated memory is always in context.** A small set of durable facts —
  who the user is, preferences, open commitments, active projects — is
  assembled into every session before the first token. It is short (a few
  hundred lines at most), maintained continuously, and corrected when the
  user corrects the assistant. The model never has to decide whether to
  "check memory"; it already has it.
- **A rolling brief covers recency.** On top of the durable facts sits a
  short, continuously updated brief: what happened in the last few sessions,
  what is in flight, what is waiting on the user. It is regenerated as work
  happens, not reconstructed by reading a transcript at session start.
- **Deep recall is retrieval, and retrieval is automatic.** Older material
  (past sessions, decisions, project files) is searchable, and the system —
  not the model on a hunch — decides when a query is relevant enough to pull
  results in. JARVIS already has the retrieval half of this (FTS5 index,
  `search_memory`); what it lacks is the automatic half.
- **Writes happen in the moment.** When the model observes a durable fact, a
  decision, or an open question, it records it right then, while it still
  has the thread. Reconstructing intent from a transcript after the fact is
  harder and lossier. JARVIS already has this rule in its prompt; the gap is
  that nothing downstream ever reads what was written unless the model goes
  looking.
- **Compaction preserves, it does not erase.** When a session gets long, the
  system summarizes the older part into a checkpoint and keeps going. The
  summary is itself memory — it feeds the rolling brief — rather than a
  separate archive nobody reads.

The net effect the owner should feel: "it knows what we were doing" on the
first message of a new session, with no re-explanation and no visible
machinery.

### 3.2 Integrations: a platform, not a pile of servers

Good assistants do not ask the user to install and babysit a server per
integration. They have a **connector layer** between the model and the
outside world, and the layer owns everything the user should never see:

- **Connect is one guided flow.** The user picks a service, authorizes it
  once (OAuth, handled by the platform), and the connector is live. No
  package to install, no env var to set, no restart.
- **Credentials live in the platform, never in config.** The user never sees
  a token, and no token ever appears in a config file, a log, or a chat
  transcript. Refresh is the platform's problem.
- **Health is a first-class state.** Each connector reports healthy,
  degraded, or broken, and the assistant surfaces breakage proactively with
  the fix ("reconnect Gmail") instead of failing silently mid-task.
- **Authority is declared per connector, per action.** Read vs write is
  explicit, and consequential actions (send, delete, spend, publish) go
  through an approval step the user can see and decline. The approval is
  part of the flow, not a config flag the user sets once and forgets.
- **The model sees tools, not transports.** From the model's side there is
  no difference between a built-in tool and a connected service — one tool
  surface, same calling convention. Whether the other end is MCP, REST, or
  anything else is the layer's business.

The bar for "just works" is concrete: connect in minutes, use in the same
conversation, still working a month later, and if it breaks, one message
explains it.

### 3.3 Workers: brief out, report back

In good multi-agent setups, spawning a worker is a handoff with a receipt,
not a fire-and-forget:

- **The spawn carries a briefing** — the task, the relevant memory, the
  constraints, and where the result should land — so the worker never starts
  cold and never has to re-derive context the main session already has.
- **The worker's result comes back as a report** that lands in shared memory
  (and in the main session's brief), so the main session can answer "did
  that thing finish?" without asking the worker.
- **One shared memory, many sessions.** The main chat, scheduled jobs, and
  background workers all read and write the same memory. Isolation is for
  code checkouts, not for knowledge.

## 4. The flows

These are the behaviors the implementation must produce. Read them as
acceptance narratives: if a flow works as described, the PR is done. How the
code achieves it is the implementer's choice.

### Flow A — starting a session

1. The owner sends a message in Telegram after hours or days away.
2. Before the first model call, the session is assembled with: the system
   prompt, the voice overlay, the curated memory (who the owner is,
   preferences, open items), and the rolling brief (what happened recently,
   what is in flight, what is waiting).
3. The owner asks "what were we doing on X?" and JARVIS answers from the
   brief or the notes without a visible search step and without asking the
   owner to re-explain.
4. The whole injected memory stays small — bounded, on the order of the
   current `SOUL.md` overlay plus a short brief, not a transcript.

### Flow B — remembering something

1. During a conversation the owner states a durable fact, makes a decision,
   or opens a question.
2. JARVIS records it in the right notes file in the moment (existing write
   triggers — this part already works).
3. The next session's brief reflects it. The owner does not have to say
   "remember this" twice, and never has to re-state it.
4. If the owner corrects a fact, the correction replaces the old entry
   everywhere it appears — no stale copies lingering in a second file.

### Flow C — a background worker, end to end

1. The owner (or a scheduled job, or a goal) asks for work that runs in the
   background.
2. The worker spawns with a briefing: the task, the relevant memory and
   project state, the constraints, and where to report back.
3. The worker does the work in its isolated worktree (isolation stays — it
   is for code, not knowledge).
4. On completion the worker files a short report. The report lands in shared
   memory and in the main session's rolling brief.
5. The owner later asks "did that finish?" and the main session answers
   from the brief — no need to check the worker, the worktree, or a log.

### Flow D — connecting an integration

1. The owner says "connect Gmail" (or Calendar, or GitHub) in conversation.
2. JARVIS walks them through one authorization flow. No config file is
   hand-edited, no token is pasted in chat, no service restart is needed to
   make it live.
3. JARVIS verifies the connection immediately ("I can see your inbox /
   calendar — connected") and says what it can and cannot do with it.
4. If authorization fails or the service is unreachable, JARVIS says exactly
   that, in one message, with the next step — it does not silently pretend
   the integration exists.

### Flow E — using an integration, and when it breaks

1. The owner asks something that needs a connected service. JARVIS uses it
   in the same turn, with no setup preamble.
2. Read operations just work. Write operations (send, delete, publish,
   spend) go through the existing owner-approval path and show the exact
   plan before acting.
3. If the integration is broken (expired credentials, revoked access, the
   service down), JARVIS says so the moment it matters, names the fix
   ("reconnect Gmail"), and offers to do the reconnect flow — instead of
   returning an empty result or an error trace.

## 5. What already exists (do not rebuild it)

- Notes files and their read/write triggers (`skills/memory/SKILL.md`,
  `~/.jarvis/data/notes/`). The capture side works; the read side is the gap.
- Local FTS5 retrieval (`src/memory/search-index.ts`, `search_memory` tool,
  `docs/memory-search.md`, retrieval eval fixtures). Retrieval exists; it is
  on-demand only.
- Session manager, rotation, and the `recent.md` TOC writer
  (`src/agent/session-manager.ts`). The summarizer already appends one line
  per session; the brief should build on this, not replace it.
- Prompt assembly (`src/agent/prompt-assembler.ts`). Today it assembles the
  system prompt plus the `SOUL.md` overlay; the brief is the new injected
  layer, and it belongs here.
- MCP management (`src/integrations/mcp-manager.ts`,
  `src/agent/tools/mcp.ts`, `docs/mcp-integrations.md`). MCP stays as the
  escape hatch for arbitrary servers. The new connector layer sits above it
  for first-party integrations; it does not replace it.
- Approval and audit machinery (owner approval for mutations, append-only
  audit log). New write paths must go through these, not around them.
- The PR-only `main` branch, the SemVer version gate, and CI. Every PR in
  §6 goes through them like any other change.

## 6. The work, in order

One PR per item, in this order. Each item states what must be true when it
lands — observable behavior, not code shape. Do not start the next item
until the previous one's acceptance criteria hold.

### PR 2 — Shared memory + rolling brief (do this first)

This is the pain the owner named, so it goes first. It is also the
foundation the later PRs build on.

- A single shared memory that the main session, scheduled jobs, and
  background workers all read and write. "Shared" means one source of
  truth, not a copy per session.
- A rolling brief is assembled into every session automatically at session
  start (Flow A): durable facts + preferences + open items + recent
  activity + what is in flight. Bounded in size — if it grows, it is
  summarized, not truncated silently.
- The brief is regenerated as work happens (Flow B): notes written
  mid-conversation show up in the next session's brief; worker reports show
  up too (once PR 4 lands, the report path feeds the same brief).
- The existing notes files remain the storage. The new piece is the
  assembly and the guarantee that it is injected — the model must not have
  to choose to read memory for the common case.
- **Done looks like:** open a fresh session after a day away and ask about
  something from yesterday; JARVIS answers without re-explanation and
  without a visible search step. Ask it in a second session the same day;
  same result. The injected brief stays small enough that session-start
  token cost does not materially change the feel of a short turn.

### PR 1 — Spawn briefing

- Spawning a background worker produces a briefing from shared memory:
  task, relevant project state and decisions, constraints, and where to
  report back (Flow C, steps 1–2).
- The briefing is derived from the same memory PR 2 built, not a second
  copy of it.
- **Done looks like:** a worker spawned on an active project starts with
  the project's decisions and open items in context, and never asks the
  owner for context the main session already has.

### PR 3 — Auto-retrieval

- The FTS5 index stops being on-demand-only. When a turn's topic matches
  older material (past sessions, decisions, project files), relevant
  snippets are pulled into context automatically, with the same citation
  style the `search_memory` tool already produces.
- Retrieval stays bounded and cited; it never dumps a transcript.
- **Done looks like:** ask about a decision from three weeks ago without
  naming the project file; JARVIS answers with the decision and its date,
  without being told where to look.

### PR 4 — Two-way handoff

- Worker completion files a short report that lands in shared memory and
  in the main session's rolling brief (Flow C, steps 4–5).
- The main session can answer status questions about background work from
  the brief alone.
- **Done looks like:** start a background task, come back the next day, ask
  "did that finish?"; JARVIS answers with the outcome and the key result,
  without touching the worktree.

### PR 5 — One first-party integration, done properly (new)

- Pick one integration the owner uses daily (Gmail or Calendar) and build
  it as a connector, not as another MCP server to install: guided
  authorization in conversation (Flow D), credentials held by the platform
  layer, immediate verification, health reporting, and the existing
  owner-approval path for writes (Flow E).
- This PR establishes the pattern. Do not build a second integration in
  the same PR; generalize the pattern only after the first one is live and
  has survived real use for a week.
- **Done looks like:** the owner connects it in one conversation in a few
  minutes, uses it in the same conversation, and it still works a week
  later with no maintenance. If it breaks, JARVIS says so and offers the
  reconnect flow.

## 7. Constraints the implementation must respect

- **Source/data separation stays.** Memory content, integration state, and
  credentials live under `~/.jarvis/` (data), never in the repo.
- **Credentials never appear in config, logs, or chat.** References only,
  as `docs/mcp-integrations.md` already requires.
- **Plain files first.** Notes stay markdown; the brief is assembled from
  them. Reach for a database only if the brief's size or the retrieval
  latency forces it, and say so in the PR.
- **Bounded context.** The brief plus retrieval must stay small. If the
  brief grows, summarize it — do not let session-start cost drift upward
  silently. The original May 2026 concern (token cost) is still valid; the
  answer is a small brief, not no brief.
- **Audit log stays the safeguard.** New memory writes and new integration
  actions are logged like existing ones. No new write path bypasses
  approval or audit.
- **Single owner.** Nothing in this plan adds users, sharing, or permissions
  beyond the existing Telegram allowlist.
- **Keep the tool surface small.** New tools need a strong reason (the
  existing repo rule). Prefer composing `read`/`write`/`edit`/`bash` and
  the existing `search_memory` / `mcp_call` tools.
- **MCP stays.** The connector layer is additive. Arbitrary MCP servers
  remain available exactly as today for anything that is not a first-party
  integration.

## 8. Open questions for the implementer

- How large may the rolling brief be (token budget), and what gets
  summarized first when it exceeds it?
- Which integration goes first in PR 5 — Gmail or Calendar — and what does
  its authorization flow look like on this host (systemd service, no
  inbound ports, Telegram as the only interface)?
- Should the brief live as a generated file under `data/` (inspectable,
  like the notes) or be assembled purely in memory at session start?
- Does the session-end summarizer keep writing only to `recent.md`, or
  does it also refresh the brief? Say which, and why.
- What is the health-check cadence for a connector, and where does its
  state live so a restart does not lose it?
