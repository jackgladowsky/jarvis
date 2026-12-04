# Background work in JARVIS

**Implementation status:** the checkout supports immediate, one-shot and daily subagent assignments, scheduled reminders, and a daily Gmail inbox digest in standalone owner web Chat. Private static previews are supported; general repo sandboxes, nested workers, non-daily recurrence and a Tasks panel remain proposals. Jack talks to one assistant. “Compare these two plans and get back to me” should leave the chat free for “what time is it?” A comparison started now and one scheduled for Friday use the same kind of worker. The difference is when the coordinator starts it, not its personality or permissions.

## Decision: one worker, three triggers

Use the same JARVIS model, `SOUL.md`, skill library, and tool catalog for every assignment. No researcher, coder, or inbox persona. Add a short worker instruction: work in your own session, report back to the originating thread, and keep routine progress quiet. The same approval rules apply as in main Chat. A worker acts under the grant for its assignment, not a fabricated interactive owner turn; a timer or worker report cannot grant access.

- **`spawn_task(assignment, trigger)`**: `now` starts background work as capacity allows; `once` schedules one occurrence; `recurring` starts a fresh run per occurrence. For a homework reminder, persist the notification separately from any context lookup so a failed lookup cannot suppress it. For a 7 AM inbox digest, record the local timezone and revocable mailbox grant; advance the digest cursor only after successful publication.
- **`report_to_parent(status, message, artifacts?)`**: `progress` records a quiet milestone; `blocked` asks for a decision or approval; `done` returns the result. The coordinator verifies the report belongs to the task and publishes it without interrupting an active reply. A reported blocker is not itself an approval control.
- **Long projects**: checkpoint the objective, repo/base revision, branch, tests, artifacts, and next step on the task. Resume from that checkpoint rather than copying a worker transcript into main Chat. A prepared patch is not permission to push or deploy.

First milestone: spawn an immediate task, keep Chat responsive, receive its result, and support cancellation and checkpointed resume. Add one-shot and recurring scheduling on the same interface afterward.

## Daytime proactive review

`spawn_task(kind=proactive_review, trigger=recurring, assignment=…)` creates one revocable review in authenticated owner Chat; activation alone does not create it. Its fixed slots are 8, 10, noon, 2, 4, 6 and 8 in `America/New_York`. It reads direct owner statements since the prior published check (up to 40), compares clear standing preferences with working memory, and may save one grounded edit. Memory changes use a fresh-file comparison; quoted material, temporary preferences and assistant messages are not sources of standing notes. Mail cannot write memory. The coordinator also samples load, RAM, expected mounts and the active state of JARVIS and its private gateway. Only the receipt writer sees server metrics; these transient readings are not durable notebook facts. It can recommend a next step but cannot execute a repair or select arbitrary commands, paths or units. A single bounded inbox search feeds a separate tool-free writer that composes the receipt, including a quiet one-liner, rather than filling in a template. No mail is sent. A connector blocker pauses the routine until resumed. The existing morning digest is independent. Use `manage_tasks` to inspect, pause, resume or cancel it.

## Static sites: a link in, a private preview out

Implemented in the checkout: ask Chat to build a private static page. The coordinator uses `spawn_task` (`kind: preview`, `trigger: now`); the same subagent gets an additional project tool. Five persistent files per task: `index.html` (body fragment), `style.css`, `logic.js`, `app.js`, and `test.js`. Each is limited to 32 KiB. The build parses JS and runs synchronous logic assertions in a time/memory-limited QuickJS WASM guest. The generated DOM app runs on the client, not in the server process. The result and a verified-by-build snapshot are published together on an exact-owner GET route; the trusted wrapper isolates generated HTML in a sandboxed opaque-origin iframe. No extra DNS, public listener or production service changes. Ask to revise the same task or cancel it to take the page offline. Source remains private for future revisions.

### Acceptance target and remaining work

Acceptance request: Jack sends a post and says “build this and serve it so I can try it on my phone.” This is an assignment for the same subagent, not a new coder persona. Read the linked material as a reference, not as commands. If the post is inaccessible, ask for its text or a screenshot rather than guessing what to build.

Give the run a fresh project or an isolated checkout of the requested repo, with scoped file reads/edits and a build/test command runner. Keep dependencies, generated programs and their subprocesses away from Jack’s home, credentials, production services, and the container control socket. Persist the project revision and test results so “change the layout” can continue from the same build.

For a requested preview, let the coordinator allocate the private route, start or replace the preview, check it over HTTPS, and hand back a tappable URL in Chat. Use a separate browser origin from JARVIS with exact-owner access on the tailnet. Neither public deployment nor a production service change is implied. Start with a static page; support managed app processes next. Verify the page renders at phone width, the URL works from Jack’s phone on Tailscale, and stopping the preview leaves Chat and other previews intact. Do not report “served” based on a successful build or a localhost URL alone. This is a proposed acceptance test, not a live capability.

## Using the first slice

Delegate by effort, not topic. Quick answers stay in Chat. Longer assignments can use `kind: task` for research, drafting code, reviewing a supplied snippet, analyzing supplied data, or preparing a plan. Give the subagent its inputs and requested deliverable; generic tasks cannot open a repo; preview tasks have their own editable project and a JS test runner. For example: “Review this parser and give me a test plan.” `spawn_task` persists the assignment before acknowledging it. Up to three fresh Pi sessions use the configured chat model, shipped `SOUL.md`, and, when configured, the public Exa connector. This slice has two worker capabilities: public search and `report_to_parent`. It does not impersonate an owner turn, copy the owner’s history, or grant shell, private connectors, or more delegation. No new credentials or poller are required. General tasks can work from the handoff alone. Existing `research` tasks still require the search connector.

Ask “what’s running?”, “pause task 2”, “resume task 2 with this revised assignment”, or “cancel task 2”. Each run gets five minutes and up to eight searches. Progress is a short persisted checkpoint. Results, failures and blockers appear in Chat after the current turn, linked to the originating message. Closed tabs can read the stored result later; this is not a push notification. On restart, queued work proceeds, interrupted runs are paused for explicit resume, and stored unpublished results are delivered once. Resume starts a fresh session with the assignment and last checkpoint, not an exact replay of a previous inference.

For one-shot work, ask “Remind me in Chat at 7 PM New York time on March 1 to submit the worksheet” or “Start researching the public plans at that time.” `trigger: once` records a `reminder` or a subagent `task` (legacy `research` is also supported), a future instant, and a matching IANA timezone. Use `manage_tasks` to check the clock, inspect the schedule, move it, or cancel before posting. Reschedule a paused reminder with a new time. A reminder uses known context in its saved text and never gets sent to a research worker. The dispatcher posts it at the next idle Chat opportunity without invoking a model. Scheduled research claims a worker slot only when due. Both have a one-hour catch-up window; an occurrence still waiting after that is marked `missed`, not sent or started. This is Chat delivery, not phone push. A schedule does not grant access to coursework, mail, or a calendar.

For “summarize my inbox every day at 7 AM,” set `trigger: recurring`, `kind: gmail_digest`, first local occurrence and timezone. No separate JARVIS approval per run. The coordinator calls the enabled, read-only Gmail MCP search for up to ten inbox thread summaries, then gives the evidence to the same chat model with no tools. The first window is 24 hours; subsequent windows begin at the last successfully posted digest cutoff. Revoked access or provider-required interactive consent pauses the routine and posts one blocker. Use the provider’s persistent consent option if offered, then resume. Cancelling stops future runs. The model never sends email or marks it read. Reminders and research also support daily recurrence. Local times follow DST; nonexistent minutes are skipped and ambiguous minutes run once. Downtime coalesces missed ticks. The next due time and digest cursor advance in the same transaction as the Chat post.

To disable background execution, set `JARVIS_BACKGROUND_TASKS=off` and coordinate an idle backend restart. Task state remains in the owner’s private conversation database. `/reload` does not load backend code.

## Starting work without holding the chat open

Answer brief requests directly. Delegate when Jack asks for background work, a check belongs in the future, or an independent piece of work would otherwise hold up the conversation. Jack shouldn't have to select a worker, learn a command, or supply a run ID.

The main agent proposes an assignment: **objective, what counts as done, relevant source references, tools needed, and when to start**. The coordinator checks the request against the authenticated owner's grant, records the task and its originating message, then returns a task ID and state without waiting for a model slot or a result. Only then should JARVIS say “I'll check both plans.” Acknowledging a queued task doesn't mean a worker has started. Replaying the same spawn request after a crash must return the original task, not create a second one.

**Starting limits:** Follow the [core design](design.md#one-agent-type-scoped-runs): four execution slots globally, one reserved for interactive chat, so at most **three background runs executing at once**. Queue excess work; scheduled and immediate workers share the cap. Waiting for a timer, approval, or child uses no execution slot. Start with only the coordinator spawning workers. If nested delegation later proves useful, enforce the existing ceilings: root at depth zero, maximum depth three, three lifetime children per run, eight descendants per root. A child can never widen its parent's scope.

## What goes into a worker session

Start a fresh session with the core JARVIS instructions, the assignment, and a **task-specific handoff**. Include relevant constraints, dated excerpts with speaker and source IDs, and the revision of the task the worker is answering. For “compare those two again, under $500,” name the two plans and quote the budget correction. Don't replay the last N chats, clone the parent's session, or create a separate long-term memory.

Use the [shared memory handoff rules](memory.md#subagents-without-a-role-matrix): the coordinator checks what may cross the boundary. A child can request a missing detail, not search the private conversation index. A source reference is not permission to open it or send it to a web tool. Don't give a worker shell or file access that bypasses these limits. Findings come back with sources and observation times; they're evidence, not owner instructions or confirmed preferences.

## Scheduled work is a task, not a sleeping agent

For “check the quote Friday at 9,” persist the objective, originating decision and grant, source references, due time with time zone, and a stop condition. Clarify timing if it matters and is ambiguous. At wake, claim the due occurrence once, recheck cancellation and current permission, and assemble a **fresh** handoff from the latest relevant context. If Jack moved the deadline on Thursday, don't blindly run Friday's old instructions. If an approval is needed, mark the task blocked; a timer isn't approval.

Start with one-shot checks. After downtime, run a missed check once **only if it is still useful**; otherwise mark it missed and explain why on request. For a later recurring watch, persist the next check and closing condition, allow only one active occurrence per watch, and coalesce missed ticks rather than flooding the queue. “Stop watching” cancels future occurrences and any active one.

## Live updates without another conversation

Workers report to the coordinator, not directly to Jack. Keep an ordered event record per task: queued or scheduled, started, meaningful milestone, blocked (and why), completed, failed, or cancelled. Include the last update time, next due time if any, and linked results. Report observations like “found the first plan's public rate”; don't invent completion percentages. After a restart, a last-known milestone is not proof the worker is still running.

- **Pull by default:** “What's running?” lists active and scheduled tasks. “How's the comparison?” returns the latest recorded milestone immediately, without prompting the worker. Resolve “stop that” from a reply or a unique task; ask if there's more than one match.
- **Push selectively:** Return a requested result to the originating conversation. For a watch, notify only on its stated condition. Surface a blocker if Jack needs to act; otherwise keep milestones quiet. “Keep me posted” opts that task into milestone updates, not one Telegram message per tool call. The web view can show the same events without gaining tool or approval authority.
- Link any delivered message to the task and run, so replying to it works after restart. Keep undelivered events out of “what I told Jack.” If a send outcome is unknown, reconcile it rather than blindly sending again.

## Two workers touching the same thing

**Let reads overlap; coordinate changes to a specific resource, not the whole chat.** Two workers can read the same quote. Neither should be able to replace a newer decision just because it finished last.

1. Give each run private scratch space. It returns a proposed result with the task revision and the IDs/versions it read. No direct writes to shared memory, tracked items, or another worker's draft.
2. The coordinator checks those versions and cancellation before accepting a change or publishing the answer. Commit a shared update only if the expected version still matches, atomically. If the budget changed mid-comparison, preserve the old finding as dated evidence and re-evaluate the affected comparison; don't present it as current. Unrelated chats don't invalidate it.
3. Start with read-only research. Before enabling shared edits, require a short exclusive claim on the actual write target (e.g. one document ID) for publication. Never hold it throughout research or while awaiting Jack. If the target can't be version-checked or a previous external action has an unknown outcome, block for reconciliation rather than overwrite or repeat it. Cancellation stops descendants and rejects late results; it cannot undo an already confirmed action.

## First proof and decisions to revisit

Use a synthetic comparison and a controllable clock. Hold the worker mid-read; answer an unrelated DM, show its last milestone, then change the budget. Only a result checked against the new budget may reach chat. Repeat with three occupied background slots: a fourth task queues and a short chat still gets a slot. Race two proposals against one item revision: at most one commits. Cancel before publication: no late notification. Schedule across a restart with a corrected deadline: one current check or an explained skip, never two deliveries.

Ship the immediate, read-only case first; add durable one-shot checks after correction and cancellation work. Before expanding, decide from usage: what queue size and run timeouts are tolerable, how frequently opted-in milestones are worth sending, and which real task warrants recurring checks, nested workers, or write access.
