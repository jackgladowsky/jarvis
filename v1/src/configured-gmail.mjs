import { createGmailTools } from './gmail-mcp.mjs';

// A config entry grants access to specific operations, never to the OAuth
// store or a general-purpose transport. Keep Google's identity and endpoint
// pinned inside the existing adapter with its owner-turn and approval guards.
export function selectGmailEntry(servers, legacyMode) {
  // Retain the old explicit OFF switch. "readonly" alone no longer enables mail.
  if (legacyMode !== undefined && legacyMode !== 'readonly') return undefined;
  const entries = servers.filter(s => s.enabled && s.adapter === 'gmail-readonly');
  if (entries.length > 1) throw new Error('Only one configured Gmail identity is supported');
  return entries[0];
}

const remotes = { jarvis_gmail_search: 'search_threads', jarvis_gmail_read: 'get_thread' };
export function createConfiguredGmailTools(entry, options) {
  if (!entry) return [];
  if (!entry.enabled || entry.adapter !== 'gmail-readonly' || entry.url !== 'https://gmailmcp.googleapis.com/mcp/v1' ||
      Object.keys(entry.headers).length || Object.keys(entry.toolExposure).some(n => !Object.values(remotes).includes(n))) {
    throw new Error('Invalid protected Gmail entry');
  }
  return createGmailTools(options).flatMap(def => {
    const exposure = entry.toolExposure[remotes[def.name]];
    return exposure === 'deferred' || exposure === 'direct' ? [{ ...def, exposure }] : [];
  });
}
