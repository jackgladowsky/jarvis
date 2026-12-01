import { gmailEndpoint, gmailOperations } from './gmail-operations.mjs';

// Only local policy selects credentials, scope, destination and callable RPCs.
const localTime = { maxLength: 35, pattern: /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?(?:Z|[+-]\d\d:\d\d)?$/ };
export const googleProfiles = [
  { id: 'gmail', label: 'Gmail', evidence: 'mailbox', endpoint: gmailEndpoint, scope: 'https://www.googleapis.com/auth/gmail.readonly', operations: gmailOperations },
  { id: 'calendar', label: 'Google Calendar', evidence: 'calendar', endpoint: 'https://calendarmcp.googleapis.com/mcp/v1',
    scope: 'https://www.googleapis.com/auth/calendar.events.readonly', operations: {
      search_events: { label: 'Search Google Calendar', description: 'Search primary calendar events by topic. Returns up to ten matches.', field: 'query', maxLength: 512, fixedArgs: { pageSize: 10 } },
      list_events: { label: 'List Google Calendar events', description: 'List up to ten primary calendar events, soonest first. Only specify bounds for a requested period. Use local ISO timestamps, and an IANA timeZone only if the owner specifies it.',
        fields: { startTime: localTime, endTime: localTime, timeZone: { maxLength: 64, pattern: /^[A-Za-z0-9_+/-]+$/ } }, fixedArgs: { pageSize: 10, orderBy: 'startTime' } },
    } },
];
export const profileForEndpoint = url => googleProfiles.find(p => p.endpoint === url);
export const protectedGoogleHost = host => googleProfiles.find(p => { const domain = new URL(p.endpoint).hostname; return host === domain || host.endsWith(`.${domain}`); });
export function selectedGoogleEntries(servers, gmailMode) {
  return servers.filter(s => s.enabled && googleProfiles.some(p => s.adapter === `${p.id}-readonly` && s.url === p.endpoint &&
    (p.id !== 'gmail' || gmailMode === undefined || gmailMode === 'readonly')));
}
