// Compatibility entrypoint for existing Gmail setup instructions.
import { pathToFileURL } from 'node:url';
import { main } from './google-consent.mjs';
export { readonlyGrant, scope, startConsent } from './google-consent.mjs';
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { process.exitCode = await main('gmail'); }
  catch { console.error('Cannot start Gmail consent. Check the private client file, terminal, and local port.'); process.exitCode = 1; }
}
