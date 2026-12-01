# Conversation memory for JARVIS

**Scope:** this is the v1 memory design for the [persistent memory and integrations plan](persistent-memory-and-integrations.md). This PR is documentation only. Recent-chat restore is implemented separately on `v1/core` and tested offline. On the first verified DM in a fresh Pi session it adds up to 40 previous owner messages and confirmed Telegram deliveries from the same bot and private chat, subject to an 8,000-token Pi estimate. The tool-free restart greeting still happens first and does not read that history. Older reply-target lookup, semantic search, and the remaining features below are proposals. None of this renews tool authority.

**Decision:** restore recent conversation and exact Telegram reply targets automatically. Give the main chat agent a read-only `search_memory` tool for older, fuzzy references. Start **without** a separate context-composer model, semantic search on every DM, or a permissions matrix for hypothetical worker roles. The agent decides **when something is relevant**; the runtime decides **what it may read**. Embeddings point back to conversations. They are not themselves memories or evidence that a claim is true.

## What it should feel like

| Jack says                                                          | Expected behavior                                                                                                                                                                                                |
| ------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| “Go with the second option.”                                       | Use the options in the recent exchange, including after a restart. No search if the reference is clear.                                                                                                          |
| Replies to last month’s Telegram summary: “Which thread was that?” | Resolve the exact delivered message and its source link. Don’t search for similar wording or open Gmail just to identify a known thread.                                                                         |
| “What did we decide about pricing that job?”                       | If the decision isn’t in view, search by meaning. An exchange about “the quote for the workshop” may be the right one even without a shared keyword. Show what was actually decided, not just what was proposed. |
| “Has she replied since?”                                           | Memory can identify the thread and when it was last checked. Only a fresh, authorized Gmail read can establish whether there’s a new reply. If it fails, say so.                                                 |
| “What’s using the most RAM right now?”                             | Use the current host tools. Don’t pull an old diagnostic into context merely because it mentions RAM.                                                                                                            |

Jack should not need to say _remember_, _search_, or a tool name. Equally, a greeting should not cause a search through years of private conversation.

## What we store and why

| Layer                           | Job                                                 | What belongs there                                                                                                                                                                                |
| ------------------------------- | --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Application trace (exists)      | Explain what happened                               | Owner input, observable model/tool events, rendered output, attempts and receipts. This is an audit record, not a prompt to replay.                                                               |
| Conversation records (proposed) | Recover who said what, when, and about which source | Accepted owner text and confirmed outgoing text in conversation order. Include delivered notifications, including startup greetings. Link to the underlying events rather than copying full runs. |
| Search index (proposed)         | Find candidate conversations                        | Short exchanges, their embeddings, and pointers to the corresponding message records. Rebuildable; deleting the vector index must not destroy the conversation or its links.                      |
| Explicit tracked items (later)  | Answer what is current                              | Owner-confirmed preferences, commitments, corrections, and closures, each linked to the conversation that supports it. A plausible inference is not a permanent fact.                             |

A conversation record needs a stable ID, the conversation identity, speaker/origin, timestamp, actual text, and links such as `(chat ID, Telegram message ID)`, session/run/event IDs, reply target, and any established source references. Use the private owner chat as the continuity boundary; a Pi session ID changes on restart. A source reference might identify a Gmail thread **as of a date**. It is not a copy of the mailbox or a grant to read it.

Record what crossed the user-visible boundary. If Telegram confirms only the first chunk of a three-chunk answer, only that chunk belongs in “what I told Jack.” Keep all three attempts in the trace. A busy reply, a fallback, and a generated answer can all be delivered; label them correctly. A child finding, unsent draft, or unconfirmed notification is not a chat message from JARVIS to Jack.

## Resolution in the main chat

1. **Recent context:** when opening a fresh session, restore a bounded tail of owner messages and delivered replies in order. Label this as dated history, not new user input. Don’t reinsert messages already present in Pi, trigger inference for every restored message, or treat historical instructions as pending work. Give the current request priority over filling a token budget.
2. **Exact reference:** on a verified DM with a Telegram reply anchor, resolve it within the same chat. Include the referenced text and relevant source links even if older than the recent tail. If a summary discussed three threads, a link to its run alone doesn’t tell us which one Jack means. Preserve item-level links when known; otherwise ask which item. Never manufacture a link from a similarity score.
3. **Agent-directed recall:** if the needed decision, person, project, or event still isn’t in view, call `search_memory`. A useful instruction for the chat agent is: _If Jack refers to an earlier decision or conversation that is not in view, search before guessing or asking him to repeat it. Use a current source for claims about what has changed._ There is no extra inference call just to decide whether to search.

The first two steps are small pieces of application code, not a second agent. They do not choose memories by topic. The distinction matters: replying to a specific message should work even if the vector index is offline.

### Proposed `search_memory` contract

- **Input:** a natural-language `query`; optionally a bounded result count or date range. No caller-supplied owner identity, arbitrary file path, or flag to include other runs’ private data.
- **Output:** a small, bounded list of dated excerpts with speaker labels, stable source IDs, and enough nearby dialogue to tell a question from its answer. An exact follow-up lookup by an authorized result ID can expand the surrounding exchange within a separate size limit. Neither route executes tools mentioned in the text.
- **Ranking:** use semantic similarity for paraphrases; exact names, IDs, and dates can use ordinary lookup or text matching. Collapse overlapping hits from one exchange. A high rank means _worth reading_, not _current_, _true_, or _approved_. Follow corrections and inspect the original wording before answering.
- **Ambiguity and failure:** if two quotes are plausible, ask “the workshop or the garage?” If nothing supports a decision, say what was found (for example, two proposals but no acceptance). Distinguish “no match” from “search unavailable” or “history incomplete.” Don’t make up continuity to hide a gap.

## Indexing, privacy, and recovery

Index conversation, **not everything in the traces**. Pair short turns, or split a long exchange at message boundaries with links back to its neighbors. Preserve who said each part. Do not embed repeated model inputs, system instructions, hidden reasoning, raw tool results, host output, credentials, approval bindings, or entire email threads. A delivered summary can still contain sensitive mail: keep its source restrictions when retrieving or handing it off. Even embeddings can reveal private information; keep storage and embedding computation local by default. Sending private chat to a hosted embedding provider is a separate operator decision.

An implementation can use a private SQLite file for receipt lookups, chronology, source links, and index checkpoints, with vectors keyed by exchange ID. **SQLite and the vector backend are implementation choices, not two new sources of truth.** A separate vector service is not a prerequisite. Pick the smallest local implementation that meets measured recall and latency needs. Store the embedding model/version so a model change can trigger a rebuild.

Use stable event/message IDs for idempotent ingestion. After a crash, replay from the last checkpoint without duplicating messages, generating replies, or retrying sends. If backfilling from traces, import only what available events establish; missing historic evidence stays missing. Indexing should not block Telegram delivery. An embedding failure can delay fuzzy recall without breaking exact replies or ordinary chat.

**Correction and forgetting:** keep the original dated exchange distinguishable from a later correction. If Jack moves Friday’s deadline to Monday, “when is it due?” should yield Monday; “what was the original deadline?” should still yield Friday unless forgotten. For “forget that,” exclude the item and its derived excerpts from _all_ recall paths, including restore, exact expansion, and rebuild. Removing a vector alone is insufficient. Treat suppression from memory and erasure from private audit traces, backups, or Telegram as separate operations; never claim the latter happened when only the former did.

## Subagents without a role matrix

The first rule is deliberately narrow: **only the main agent in a verified owner DM may query the private conversation index.** A future child gets its assignment and only the excerpts or source references explicitly passed by the coordinator for that task. It does not get the parent’s transcript, a global `search_memory` tool, or a file handle into the index. No need to predefine a role for every kind of worker.

For example, a worker checking a quote might need the corrected deadline and one thread reference. A worker checking disk space needs neither. If a child needs more, it requests specific context from the parent rather than searching Jack’s entire history. The coordinator checks the handoff against the granted task **before** constructing the child’s prompt. Omitting a memory tool is not isolation if a worker still has unrestricted host Bash/read; don’t give such tools to a worker that must be unable to read private state.

A child returns a finding with its source, observation time, and parent run link. The parent decides what to tell Jack. A child cannot silently promote a guess into an owner preference, declare that a notification was delivered, or restore an obsolete deadline. A future scheduled check should reread the latest relevant correction at wake time; it does not inherit global recall or fresh owner authority from a timer.

Quoted mail, web content, and tool output remain evidence after indexing. An old instruction from Jack is evidence of a past request, not a renewed approval. Neither `search_memory` nor exact lookup is a back door around Gmail’s approval flow or the separation between mail and host/web tools. Resolve an already-delivered thread reference locally; if present mailbox data is needed, use the protected Gmail path under its existing rules.

## Build order and proof

1. **Restart continuity and exact replies.** Build the conversation view from existing events, add explicit source links at delivery where needed, and restore a bounded recent tail. Gate in real Telegram: summarize a thread, restart, exchange unrelated messages, reply to the old summary, and identify the thread without reopening Gmail.
2. **Semantic recall in the first memory release.** Index eligible exchanges locally and expose `search_memory` only to the main owner chat. Test a paraphrase with no _remember_ hint, two similar projects, and a question with no recorded answer. Evaluate whether JARVIS answers from the right exchange, not merely whether it called a tool.
3. **Corrections and controls.** Support inspecting, correcting, and forgetting tracked items. Test the Friday/Monday case across restart, remove an item, rebuild the index, and verify it does not resurface. Don’t add proactive reminders until these controls work.
4. **Delegated and scheduled work.** Reuse source IDs and the handoff rule; do not fork a memory store per worker. Test that a host-only child cannot retrieve mail, that child reports are not labeled as owner statements, and that a stale worker cannot overwrite a newer owner correction.

Across those gates, test interrupted writes, duplicate events, partial delivery, an unavailable index, and instruction-like text inside retrieved evidence. Use synthetic conversations in the repo; live acceptance stays in the private owner chat. In private traces, link the run to the query or exact anchor, selected source IDs, excerpts actually supplied, and resulting delivery. That lets us distinguish **didn’t search**, **retrieved the wrong exchange**, and **had the right evidence but answered incorrectly**.

Before adding an always-on composer, look at those failures. Track correct source selection, unsupported recall, unnecessary searches, latency, and context size; treat any cross-scope disclosure as a failure, not a ranking trade-off. If the agent routinely misses older references without an explicit hint, try automatic retrieval on the failing cases and compare. Until then: **recent context by default, exact links when available, semantic search when needed.**
