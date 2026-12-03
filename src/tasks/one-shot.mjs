// A one-shot stores a resolved instant, not a cron expression or server-local date.
// Require a matching named zone and UTC offset so DST gaps and ambiguous wall
// times are never silently normalized by Date.parse or by the server timezone.
export function oneShot(at, timeZone, now = Date.now()) {
  const m = typeof at === 'string' && /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})(?::(\d{2}))?(Z|[+-]\d{2}:\d{2})$/.exec(at);
  if (!m || typeof timeZone !== 'string' || timeZone.length > 80 || !/^(?:UTC|[A-Za-z_]+(?:\/[A-Za-z0-9_+-]+)+)$/.test(timeZone)) throw Error('Specify a local timestamp with explicit offset and an IANA time zone (or UTC).');
  const ms = Date.parse(at);
  if (!Number.isFinite(ms) || ms <= now) throw Error('Choose a valid future reminder or start time.');
  let parts;
  try {
    const fmt = new Intl.DateTimeFormat('en-US', {timeZone, hourCycle:'h23',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit'});
    parts = Object.fromEntries(fmt.formatToParts(ms).map(p=>[p.type,p.value]));
  } catch { throw Error('Unknown IANA time zone.'); }
  if (`${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}` !== `${m[1]}T${m[2]}:${m[3] ?? '00'}`) throw Error('Local time and offset do not match the named zone. Clarify the intended time.');
  return { dueAt:ms, timeZone };
}

// After downtime do not send a day-old "tonight" reminder or start stale work.
export const catchUpMs = 60 * 60 * 1000;
