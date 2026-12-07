// Read-only projection for the primary owner's workspace. Never retain tool
// inputs, outputs, model messages, mailbox contents or finished deliverables.
const titles = { repo:'Test a JARVIS change', preview:'Build preview', research:'Research', gmail_digest:'Inbox digest', proactive_review:'Proactive review' };
const line = (s, n) => (s ?? '').trim().split(/\r?\n/,1)[0].slice(0,n).toWellFormed();
export function taskActivity(readRows, now = Date.now) {
  const listeners = new Set(), live = new Map();
  let queued = false;
  function snapshot() {
    return readRows().map(({id,kind,state,assignment,checkpoint,blocker,updatedAt,dueAt,recurring}) => {
      const privateReview = kind === 'gmail_digest' || kind === 'proactive_review';
      const info = state === 'running' && live.get(id);
      const latestTool = info && [...info.calls.values()].at(-1);
      return { id, state, trigger: recurring ? 'recurring' : dueAt != null ? 'once' : 'now', nextAt: state === 'scheduled' ? dueAt : null, title: (!privateReview && line(assignment,80)) || titles[kind] || 'Background task',
        note: privateReview ? (state === 'blocked' ? 'See the private task update in Chat.' : '') : line(state === 'blocked' ? blocker : checkpoint,180),
        updatedAt: Math.max(updatedAt ?? 0, info?.at ?? 0) || null, tool: latestTool?.label ?? null, toolSince: latestTool?.since ?? null };
    });
  }
  function changed() {
    if (queued || !listeners.size) return;
    queued = true; queueMicrotask(() => {
      queued = false;
      if (!listeners.size) return;
      try { const rows=snapshot(); for (const fn of listeners) { try { fn(rows); } catch { /* disconnected */ } } }
      catch { /* Observation cannot interrupt task execution. */ }
    });
  }
  return { snapshot, subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); }, changed,
    started(id) { live.set(id,{at:now(),calls:new Map()}); changed(); },
    stopped(id) { live.delete(id); changed(); },
    observe(e) {
      if (e.kind !== 'worker' || (e.type !== 'tool.start' && e.type !== 'tool.outcome')) return;
      const match=/^(?:worker|digest|review):(\d+):[\w-]+$/.exec(e.runId);
      const info=match && live.get(Number(match[1])); if (!info || !e.toolCallId) return;
      const key = `${e.runId}/${e.toolCallId}`;
      if (e.type === 'tool.start') {
        const label = e.toolName === 'exa__web_search_exa' ? 'Searching the web' : e.toolName === 'jarvis_project' ? 'Working on the preview' :
          e.toolName === 'report_to_parent' ? 'Reporting progress' : e.toolName?.endsWith('__search_threads') ? 'Checking inbox' : 'Using a tool';
        info.calls.set(key,{ label, since:now() });
      } else if (!info.calls.delete(key)) return;
      info.at = now(); changed();
    },
  };
}
