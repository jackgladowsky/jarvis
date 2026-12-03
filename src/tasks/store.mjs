import { redactTraceText } from '../trace/session-trace.mjs';

// Shares the private conversation DB so publishing a result and marking it
// delivered is one transaction. Origin run is supplied by the coordinator.
export function taskStore(db, append) {
  db.exec(`CREATE TABLE IF NOT EXISTS background_tasks(id INTEGER PRIMARY KEY, origin TEXT NOT NULL, call TEXT NOT NULL,
    assignment TEXT NOT NULL, state TEXT NOT NULL, checkpoint TEXT NOT NULL DEFAULT '', result TEXT NOT NULL DEFAULT '',
    delivered INTEGER NOT NULL DEFAULT 0, UNIQUE(origin,call)) STRICT`);
  const q = sql => db.prepare(sql);
  const get = id => q('SELECT * FROM background_tasks WHERE id=?').get(id);
  const states = "('queued','running','paused','blocked')";
  return {
    get, list: () => q('SELECT id,assignment,state,checkpoint FROM background_tasks ORDER BY id DESC LIMIT 30').all(),
    enqueue(origin, call, assignment) {
      const prior = q('SELECT id,state FROM background_tasks WHERE origin=? AND call=?').get(origin, call);
      if (prior) return prior;
      if (!q("SELECT 1 FROM messages WHERE role='user' AND surface='web' AND runId=?").get(origin)) throw Error('Missing verified task origin');
      if (q(`SELECT COUNT(*) AS n FROM background_tasks WHERE state IN ${states}`).get().n >= 32) throw Error('Background task limit reached');
      return q("INSERT INTO background_tasks(origin,call,assignment,state) VALUES(?,?,?,'queued') RETURNING id,state").get(origin, call, redactTraceText(assignment));
    },
    recover() { q("UPDATE background_tasks SET state='paused' WHERE state='running'").run(); },
    claim() { return q("UPDATE background_tasks SET state='running' WHERE id=(SELECT min(id) FROM background_tasks WHERE state='queued') RETURNING *").get(); },
    checkpoint(id, text) { return q("UPDATE background_tasks SET checkpoint=? WHERE id=? AND state='running'").run(redactTraceText(text), id).changes > 0; },
    finish(id, state, text) { return q("UPDATE background_tasks SET state=?,result=?,delivered=0 WHERE id=? AND state='running'").run(state, redactTraceText(text), id).changes > 0; },
    pause(id) { return q("UPDATE background_tasks SET state='paused' WHERE id=? AND state IN ('queued','running')").run(id).changes > 0; },
    cancel(id) { return q(`UPDATE background_tasks SET state='cancelled',result='' WHERE id=? AND (state IN ${states} OR (state IN ('failed','done') AND delivered=0))`).run(id).changes > 0; },
    resume(id, context) { return q("UPDATE background_tasks SET state='queued',assignment=?,result='',delivered=0 WHERE id=? AND state IN ('paused','blocked','failed','cancelled')").run(context ? redactTraceText(context) : get(id)?.assignment ?? '', id).changes > 0; },
    hasPending: () => !!q("SELECT 1 FROM background_tasks WHERE delivered=0 AND state IN ('done','blocked','failed') LIMIT 1").get(),
    publish() {
      const task = q("SELECT * FROM background_tasks WHERE delivered=0 AND state IN ('done','blocked','failed') ORDER BY id LIMIT 1").get();
      if (!task) return;
      const target = q("SELECT id FROM messages WHERE role='user' AND runId=?").get(task.origin);
      db.exec('BEGIN IMMEDIATE');
      try {
        const row = append({role:'assistant', surface:'web', runId:`task:${task.id}:${crypto.randomUUID()}`, replyTo:target.id,
          text:`Task #${task.id} · ${task.state}\n\n${task.result}`}, false);
        q('UPDATE background_tasks SET delivered=1 WHERE id=?').run(task.id);
        db.exec('COMMIT'); return row;
      } catch (e) { db.exec('ROLLBACK'); throw e; }
    },
  };
}
