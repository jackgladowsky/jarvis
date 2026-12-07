import { gmailEndpoint, gmailOperations } from './gmail-operations.mjs';

// Only local policy selects credentials, scope, destination and callable RPCs.
const localTime = { maxLength: 35, pattern: /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?(?:Z|[+-]\d\d:\d\d)?$/ };
// Dashboard REST client only: never register as an MCP adapter or chat tool.
export const youtubeProfile = { id: 'youtube', label: 'YouTube', scope: 'https://www.googleapis.com/auth/youtube.readonly' };
export const googleProfiles = [
  { id: 'gmail', label: 'Gmail', evidence: 'mailbox', endpoint: gmailEndpoint, scope: 'https://www.googleapis.com/auth/gmail.readonly', operations: gmailOperations },
  { id: 'calendar', label: 'Google Calendar', evidence: 'calendar', endpoint: 'https://calendarmcp.googleapis.com/mcp/v1',
    scope: 'https://www.googleapis.com/auth/calendar.events.readonly', operations: {
      search_events: { label: 'Search Google Calendar', description: 'Search primary calendar events by topic. Returns up to ten matches.', field: 'query', maxLength: 512, fixedArgs: { pageSize: 10 } },
      list_events: { label: 'List Google Calendar events', description: 'List up to ten primary calendar events, soonest first. Only specify bounds for a requested period. Use local ISO timestamps, and an IANA timeZone only if the owner specifies it.',
        fields: { startTime: localTime, endTime: localTime, timeZone: { maxLength: 64, pattern: /^[A-Za-z0-9_+/-]+$/ } }, fixedArgs: { pageSize: 10, orderBy: 'startTime' } },
    } },
];
const calendar = googleProfiles.find(p => p.id === 'calendar');
const eventId = { maxLength: 256, pattern: /^[A-Za-z0-9_-]+$/ };
const summary = { maxLength: 256 };
const timeZone = calendar.operations.list_events.fields.timeZone;
const inviteEmail = { maxLength: 254, pattern: /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/ };
export const calendarWrite = { ...calendar, adapter: 'calendar-readwrite', store: 'calendar-write', clientStore: 'gmail',
  scope: 'https://www.googleapis.com/auth/calendar.events', operations: { ...calendar.operations,
    create_event: { label: 'Create calendar event', description: 'Create a timed primary calendar event only on the owner’s explicit request. Optional inviteEmail invites one guest.',
      write: true, fields: { summary, startTime: localTime, endTime: localTime, timeZone, inviteEmail }, required: ['summary', 'startTime', 'endTime'] },
    update_event: { label: 'Move calendar event', description: 'Move an event on the primary calendar by its exact event ID. Obtain the ID from Calendar, never guess. Guests may be notified.',
      write: true, fields: { eventId, startTime: localTime, endTime: localTime, timeZone }, required: ['eventId', 'startTime'] },
    delete_event: { label: 'Delete calendar event', description: 'Delete an event on the primary calendar by exact event ID. Guests may receive cancellations.',
      write: true, fields: { eventId }, required: ['eventId'] },
  } };
googleProfiles.push(calendarWrite);
export const adapterFor = p => p.adapter ?? `${p.id}-readonly`;
export const profileForEndpoint = (url, adapter) => googleProfiles.find(p => p.endpoint === url && (!adapter || adapter === adapterFor(p)));
export const protectedGoogleHost = host => googleProfiles.find(p => { const domain = new URL(p.endpoint).hostname; return host === domain || host.endsWith(`.${domain}`); });
export function selectedGoogleEntries(servers, gmailMode) {
  return servers.filter(s => s.enabled && googleProfiles.some(p => s.adapter === adapterFor(p) && s.url === p.endpoint &&
    (p.id !== 'gmail' || gmailMode === undefined || gmailMode === 'readonly')));
}
