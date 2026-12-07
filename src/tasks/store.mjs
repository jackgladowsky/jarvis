import { dailySlot } from './daily.mjs';
import { catchUpMs } from './one-shot.mjs';
import { redactTraceText } from '../trace/session-trace.mjs';

// Shares the private conversation DB so publishing a result and marking it
// delivered is one transaction. Origin run is supplied by the coordinator.
export function taskStore(db, append) {
  db.exec(`CREATE TABLE IF NOT EXISTS background_tasks(id INTEGER PRIMARY KEY, origin TEXT NOT NULL, call TEXT NOT NULL,
    assignment TEXT NOT NULL, state TEXT NOT NULL, checkpoint TEXT NOT NULL DEFAULT '', result TEXT NOT NULL DEFAULT '',
    delivered INTEGER NOT NULL DEFAULT 0, UNIQUE(origin,call)) STRICT`);
  const q = sql => db.prepare(sql);
  // Additive, transactional upgrade; old immediate tasks retain their state.
  if (!q('PRAGMA table_info(background_tasks)').all().some(c => c.name === 'dueAt')) {
    db.exec('BEGIN IMMEDIATE');
    try {
      db.exec(`ALTER TABLE background_tasks ADD COLUMN dueAt INTEGER;
        ALTER TABLE background_tasks ADD COLUMN timeZone TEXT;
        ALTER TABLE background_tasks ADD COLUMN kind TEXT NOT NULL DEFAULT 'research';
        CREATE INDEX background_tasks_due ON background_tasks(state,dueAt); COMMIT`);
    } catch (e) { db.exec('ROLLBACK'); throw e; }
  }
  if (!q('PRAGMA table_info(background_tasks)').all().some(c => c.name === 'dailyTime')) {
    db.exec(`BEGIN IMMEDIATE; ALTER TABLE background_tasks ADD COLUMN dailyTime TEXT;
      ALTER TABLE background_tasks ADD COLUMN digestCursor INTEGER; COMMIT`);
  }
  db.exec('CREATE TABLE IF NOT EXISTS site_previews(taskId INTEGER PRIMARY KEY, draft TEXT, live TEXT) STRICT');
  if (!q('PRAGMA table_info(background_tasks)').all().some(c => c.name === 'updatedAt')) {
    db.exec('ALTER TABLE background_tasks ADD COLUMN updatedAt INTEGER');
  }
  db.exec(`CREATE TRIGGER IF NOT EXISTS task_activity_created AFTER INSERT ON background_tasks BEGIN
    UPDATE background_tasks SET updatedAt=CAST(unixepoch('subsec')*1000 AS INTEGER) WHERE id=NEW.id; END;
    CREATE TRIGGER IF NOT EXISTS task_activity_changed AFTER UPDATE OF state,checkpoint ON background_tasks BEGIN
    UPDATE background_tasks SET updatedAt=CAST(unixepoch('subsec')*1000 AS INTEGER) WHERE id=NEW.id; END;`);
  const activity = q(`SELECT id,kind,state,dueAt,dailyTime IS NOT NULL AS recurring,substr(assignment,1,80) AS assignment,substr(checkpoint,1,180) AS checkpoint,
    CASE WHEN state='blocked' AND kind NOT IN ('gmail_digest','proactive_review') THEN substr(result,1,180) END AS blocker,updatedAt
    FROM background_tasks WHERE kind!='reminder' ORDER BY state IN ('running','queued','paused','blocked','scheduled') DESC, updatedAt DESC,id DESC LIMIT 38`);
  const get = id => q('SELECT * FROM background_tasks WHERE id=?').get(id);
  const states = "('scheduled','queued','running','paused','blocked')";
  const room = () => q(`SELECT COUNT(*) AS n FROM background_tasks WHERE state IN ${states}`).get().n < 32;
  const summary = 'id,state,kind,dueAt,timeZone,dailyTime';
  return {
    activityRows: () => activity.all(),
    lastReceipt:id=>q("SELECT substr(text,1,2000) AS text FROM messages WHERE role='assistant' AND surface='web' AND runId GLOB ? ORDER BY id DESC LIMIT 1").get(`task:${Number(id)}:*`)?.text,
    preview:id=>q('SELECT live FROM site_previews WHERE taskId=?').get(id)?.live ?? undefined,
    get, list: () => q(`SELECT ${summary},assignment,checkpoint FROM background_tasks ORDER BY (state IN ${states}) DESC, id DESC LIMIT 32`).all(),
    enqueue(origin, call, assignment, {dueAt=null,timeZone=null,kind='research',dailyTime=null}={}) {
      const prior = q(`SELECT ${summary} FROM background_tasks WHERE origin=? AND call=?`).get(origin, call);
      if (prior) return prior;
      if (!q("SELECT 1 FROM messages WHERE role='user' AND surface='web' AND runId=?").get(origin)) throw Error('Missing verified task origin');
      if (kind==='proactive_review' && q("SELECT id FROM background_tasks WHERE kind='proactive_review' AND state!='cancelled'").get()) throw Error('A proactive review already exists; inspect or resume it.');
      if (!room()) throw Error('Background task limit reached');
      return q(`INSERT INTO background_tasks(origin,call,assignment,state,dueAt,timeZone,kind,dailyTime) VALUES(?,?,?,?,?,?,?,?) RETURNING ${summary}`)
        .get(origin,call,redactTraceText(assignment),dueAt === null ? 'queued' : 'scheduled',dueAt,timeZone,kind,dailyTime);
    },
    recover() { q("UPDATE background_tasks SET state='paused' WHERE state='running'").run(); },
    wake(now) {
      let rearmed = 0;
      for (const t of q(`SELECT * FROM background_tasks WHERE dailyTime IS NOT NULL AND dueAt < ? AND
        (state='scheduled' OR (kind='reminder' AND state='done' AND delivered=0))`).all(now-catchUpMs)) {
        const due = dailySlot(now,t.timeZone,t.dailyTime,{includeRecent:true,lower:t.dueAt+1});
        q("UPDATE background_tasks SET dueAt=?,state='scheduled',result='',delivered=0 WHERE id=?").run(due,t.id);
        if (t.kind !== 'reminder') rearmed++;
      }
      const missed = q(`UPDATE background_tasks SET state='missed',result='Missed the one-hour catch-up window.' WHERE dailyTime IS NULL AND dueAt < ? AND
        (state='scheduled' OR (kind='reminder' AND state='done' AND delivered=0))`).run(now-catchUpMs);
      q("UPDATE background_tasks SET state='done',result=assignment WHERE state='scheduled' AND kind='reminder' AND dueAt<=?").run(now);
      return missed.changes + rearmed;
    },
    claim(now = Date.now()) { return q(`UPDATE background_tasks SET state='running' WHERE id=(SELECT id FROM background_tasks WHERE kind IN ('task','research','gmail_digest','preview','repo','proactive_review') AND
      (state='queued' OR (state='scheduled' AND dueAt BETWEEN ? AND ?)) ORDER BY id LIMIT 1) RETURNING *`).get(now-catchUpMs,now); },
    reschedule(id,{dueAt,timeZone},dailyTime) {
      if (get(id)?.kind==='proactive_review') throw Error('The proactive review uses fixed Eastern daytime hours.');
      if (['missed','done'].includes(get(id)?.state) && !room()) throw Error('Background task limit reached');
      return q(`UPDATE background_tasks SET state='scheduled',dueAt=?,timeZone=?,dailyTime=CASE WHEN dailyTime IS NULL THEN NULL ELSE ? END,result='',delivered=0 WHERE id=? AND dueAt IS NOT NULL AND
        (state IN ('scheduled','paused','missed') OR (kind='reminder' AND state='done' AND delivered=0)) RETURNING ${summary}`).get(dueAt,timeZone,dailyTime??get(id)?.dailyTime??null,id);
    },
    checkpoint(id, text) { return q("UPDATE background_tasks SET checkpoint=? WHERE id=? AND state='running'").run(redactTraceText(text), id).changes > 0; },
    finishQuietReview(id,now) {
      const t=get(id); if(t?.kind!=='proactive_review' || t.state!=='running' || !t.dailyTime) return false;
      const next=dailySlot(Math.max(now,t.dueAt),t.timeZone,t.dailyTime);
      return q("UPDATE background_tasks SET state='scheduled',digestCursor=dueAt,dueAt=?,checkpoint='Last review completed silently.',result='',delivered=0 WHERE id=? AND state='running' AND dueAt=?").run(next,id,t.dueAt).changes>0;
    },
    finish(id, state, text, artifact) {
      if (artifact !== undefined && (typeof artifact !== 'string' || Buffer.byteLength(artifact)>(get(id)?.kind==='repo'?1300000:200000) || !['preview','repo'].includes(get(id)?.kind) || state!=='done')) throw Error('Invalid preview');
      db.exec('BEGIN IMMEDIATE');
      try {
        const ok=q("UPDATE background_tasks SET state=?,result=?,delivered=0 WHERE id=? AND state='running'").run(state,redactTraceText(text),id).changes>0;
        if(ok && artifact) q('INSERT INTO site_previews(taskId,draft) VALUES(?,?) ON CONFLICT(taskId) DO UPDATE SET draft=excluded.draft').run(id,artifact);
        db.exec('COMMIT'); return ok;
      } catch(e){db.exec('ROLLBACK');throw e;}
    },
    pause(id) { return q("UPDATE background_tasks SET state='paused' WHERE id=? AND state IN ('queued','running','scheduled')").run(id).changes > 0; },
    cancel(id) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const ok=q(`UPDATE background_tasks SET state='cancelled',result='' WHERE id=? AND (state IN ${states} OR (state IN ('failed','done') AND (delivered=0 OR kind IN ('preview','repo'))))`).run(id).changes>0;
        if(ok) q('DELETE FROM site_previews WHERE taskId=?').run(id);
        db.exec('COMMIT');return ok;
      } catch(e){db.exec('ROLLBACK');throw e;}
    },
    retryFailedReview(id) {
      const t=get(id);
      if(t?.kind!=='proactive_review' || t.state!=='failed' || !t.delivered || !room()) return;
      // Keep the failed occurrence and the last successful cursor. Normal completion re-arms the schedule.
      return q(`UPDATE background_tasks SET state='queued',result='',delivered=0 WHERE id=? AND state='failed' AND delivered=1 RETURNING ${summary}`).get(id);
    },
    resumeDaily(id,now) {
      const t=get(id);
      if (!t?.dailyTime || !['paused','blocked','failed'].includes(t.state) || (t.state==='failed' && !room())) return;
      return q(`UPDATE background_tasks SET state='scheduled',result='',checkpoint='',dueAt=?,delivered=0 WHERE id=? RETURNING ${summary}`).get(dailySlot(now,t.timeZone,t.dailyTime),id);
    },
    resume(id, context, now = Date.now()) {
      const task = get(id);
      if (!task || task.dailyTime || !['task','research','preview','repo'].includes(task.kind) || (task.dueAt !== null && task.dueAt > now)) return false;
      if (['failed','cancelled','done'].includes(task.state) && !room()) throw Error('Background task limit reached');
      return q("UPDATE background_tasks SET state='queued',assignment=?,result='',delivered=0 WHERE id=? AND (state IN ('paused','blocked','failed','cancelled') OR (kind IN ('preview','repo') AND state='done' AND delivered=1 AND ?=1))").run(context ? redactTraceText(context) : task.assignment,id,context?1:0).changes > 0;
    },
    hasPending: () => !!q("SELECT 1 FROM background_tasks WHERE delivered=0 AND state IN ('done','blocked','failed') LIMIT 1").get(),
    publish(now = Date.now()) {
      const task = q("SELECT * FROM background_tasks WHERE delivered=0 AND state IN ('done','blocked','failed') ORDER BY id LIMIT 1").get();
      if (!task) return;
      const target = q("SELECT id FROM messages WHERE role='user' AND runId=?").get(task.origin);
      db.exec('BEGIN IMMEDIATE');
      try {
        if(task.kind==='repo' && task.state==='done') q('UPDATE site_previews SET live=draft,draft=NULL WHERE taskId=?').run(task.id);
        if(task.kind==='preview' && task.state==='done') {
          const ok=q('UPDATE site_previews SET live=draft,draft=NULL WHERE taskId=? AND draft IS NOT NULL').run(task.id).changes;
          if(!ok) throw Error('Missing checked build');
        }
        const row = append({role:'assistant', surface:'web', runId:`task:${task.id}:${crypto.randomUUID()}`, replyTo:target.id,
          text:task.kind === 'reminder' ? `Reminder: ${task.result}` : `Task #${task.id} · ${task.state}\n\n${task.result}`}, false);
        if (task.dailyTime && task.state==='done') {
          const next=dailySlot(Math.max(now,task.dueAt),task.timeZone,task.dailyTime);
          q(`UPDATE background_tasks SET state='scheduled',dueAt=?,digestCursor=CASE WHEN kind IN ('gmail_digest','proactive_review') THEN dueAt ELSE NULL END,
            delivered=0,checkpoint='',result='' WHERE id=?`).run(next,task.id);
        } else q('UPDATE background_tasks SET delivered=1 WHERE id=?').run(task.id);
        db.exec('COMMIT'); return row;
      } catch (e) { db.exec('ROLLBACK'); throw e; }
    },
  };
}
