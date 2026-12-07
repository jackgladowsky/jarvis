import { createHash } from 'node:crypto';
import { redactTraceText } from '../trace/session-trace.mjs';

const minute = 60_000;
const idleMs = 8 * minute;
const budgetMs = 30 * minute;
const conservativeMs = 5 * minute;
const checkMs = 10 * minute;
const maxReportCredits = 6;
const immediateKinds = new Set(['task', 'research', 'preview', 'repo']);
const reportKey = note => createHash('sha256').update(redactTraceText(note).trim().replace(/\s+/g, ' ').toLowerCase()).digest('hex');

export const watchdogClock = {
  now: () => performance.now(),
  setTimeout: (fn, ms) => setTimeout(fn, ms).unref(),
  clearTimeout,
};

// This is a per-attempt policy. Only the dispatcher owns the clock and stop
// decision. Raw trace events, tool starts and model streaming are not progress.
export function taskWatchdog(task, signal, clock, expire, expectedTree) {
  const extended = task.dueAt == null && immediateKinds.has(task.kind);
  const start = clock.now();
  const hard = start + (extended ? budgetMs : conservativeMs);
  let idle = extended ? start + idleMs : hard;
  let lease = 0, timer, reports = 0, staged, review, stagedAt;
  const repo = extended && task.kind === 'repo';
  const notes = new Set(task.checkpoint ? [reportKey(task.checkpoint)] : []);
  const repoSteps = new Set();
  const clear = () => { if (timer !== undefined) clock.clearTimeout(timer); timer = undefined; };
  function expireIfDue(at = clock.now()) {
    if (signal.aborted) return;
    if (at >= hard) {
      if (repo && lease > at) return; // Let an already-running bounded check finish.
      const candidate = repo && review && lease === 0 && stagedAt !== undefined && at - stagedAt < idleMs ? {tree:staged, ...review} : undefined;
      const message = repo ? 'Repo task reached its 30-minute review without new saved progress to resume. Inspect the checkpoint and branch.' :
        extended ? 'Task exhausted its 30-minute attempt budget. Inspect the checkpoint and resume with a narrower assignment.' :
          'Task exceeded its 5-minute scheduled run budget. Inspect the checkpoint before retrying.';
      expire(message, candidate);
    } else if (at >= Math.max(idle, lease)) {
      expire('Task stalled without new progress. Inspect the checkpoint or resume from it.');
    }
  }
  function arm() {
    clear();
    const at = clock.now();
    expireIfDue(at);
    const due = repo && at >= hard && lease > at ? lease : Math.min(hard, Math.max(idle, lease));
    if (!signal.aborted) timer = clock.setTimeout(arm, due - at);
  }
  function assertActive() {
    expireIfDue();
    signal.throwIfAborted();
  }
  function advance() {
    idle = clock.now() + idleMs;
    arm();
  }
  signal.addEventListener('abort', clear, {once:true});
  arm();
  return {
    assertActive, expireIfDue,
    checkpoint(note) {
      assertActive();
      // Notes remain useful for resume even when repeated or out of time credit.
      if (!extended || reports >= maxReportCredits || !note.trim()) return;
      const key = reportKey(note);
      if (!notes.has(key)) { notes.add(key); reports++; advance(); }
    },
    repo: repo ? {
      trackTree(base, verify) {
        assertActive();
        if (expectedTree && base !== expectedTree) throw Error('Repo work changed after automatic continuation review');
        review = {base, verify};
        repoSteps.add(`tree:${base}`);
      },
      stagedTree(tree) {
        assertActive();
        staged = tree;
        if (!repoSteps.has(`tree:${tree}`)) {
          repoSteps.add(`tree:${tree}`);
          stagedAt = clock.now();
          advance();
        } else {
          // Returning to an old tree does not borrow credit from newer edits.
          stagedAt = undefined;
        }
      },
      checkedTree(tree) {
        assertActive();
        if (repoSteps.has(`check:${tree}`)) return;
        repoSteps.add(`check:${tree}`);
        // A new check on the current, novel staged tree can confirm progress
        // even if the edit predated the idle window. A rerun cannot refresh it.
        if (staged === tree && stagedAt !== undefined) stagedAt = clock.now();
        advance();
      },
      progress(key) {
        assertActive();
        if (!repoSteps.has(key)) { repoSteps.add(key); advance(); }
      },
      async check(work) {
        assertActive();
        // A running, validated repo check can be quiet through dependency
        // resolution, sandbox execution and cleanup. This is a temporary lease,
        // not a reset: a check with no new outcome can't chain past idle.
        lease = clock.now() + checkMs;
        arm();
        try { return await work(); }
        finally { lease = 0; arm(); }
      },
    } : undefined,
    dispose() { clear(); signal.removeEventListener('abort', clear); },
  };
}
