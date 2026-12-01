export { createConfiguredGmailTools } from './gmail-mcp.mjs';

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
