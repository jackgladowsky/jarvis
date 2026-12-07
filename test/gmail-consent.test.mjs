import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { OAuth2Client } from 'google-auth-library';
import { scope, readonlyGrant, startConsent } from '../src/gmail-consent.mjs';

import { googleProfiles } from '../src/mcp/google-profiles.mjs';

const token = { scope, access_token: 'fake-access', refresh_token: 'fake-refresh' };
test('only an explicitly read-only offline grant is accepted; no access token is persisted', () => {
  assert.deepEqual(readonlyGrant(token), { scope, refresh_token: token.refresh_token });
  for (const t of [{}, { ...token, scope: undefined }, { ...token, scope: scope + ' profile' },
    { ...token, scope: scope.replace('readonly','modify') }, { ...token, refresh_token: undefined }]) assert.throws(() => readonlyGrant(t));
});

async function attempt(tokens, ttl = 3000, profile) {
  const oauth = new OAuth2Client({clientId:'fake.apps.googleusercontent.com', clientSecret:'fake-client-secret', redirectUri:'http://127.0.0.1:18764/oauth/callback'});
  let grant, exchange;
  oauth.getToken = async args => { exchange = args; return { tokens }; };
  const {url, port, done} = await startConsent({oauth, profile, save: g => { grant = g; }, port: 0, ttl});
  const a = new URL(url); const callback = params => fetch(`http://127.0.0.1:${port}/oauth/callback?${params}`);
  return {url, auth:a, state:a.searchParams.get('state'), callback, done, observed:() => ({grant,exchange})};
}

test('Google URL requests read-only PKCE; loopback rejects wrong state, then exchanges directly and saves', async () => {
  const f = await attempt(token), p = f.auth.searchParams;
  assert.equal(f.auth.origin, 'https://accounts.google.com');
  assert.equal(p.get('scope'),scope); assert.equal(p.get('include_granted_scopes'),'false');
  assert.equal(p.get('access_type'),'offline'); assert.equal(p.get('code_challenge_method'),'S256');
  assert.equal(p.get('redirect_uri'),'http://127.0.0.1:18764/oauth/callback'); assert.ok(!f.url.includes('fake-client-secret'));
  assert.equal((await f.callback('state=bad&code=fake')).status, 400); assert.equal(f.observed().exchange, undefined);
  assert.equal((await f.callback(`state=${f.state}&code=fake`)).status,200); assert.equal(await f.done,true);
  const {grant,exchange} = f.observed(); assert.deepEqual(grant,readonlyGrant(token));
  assert.equal(createHash('sha256').update(exchange.codeVerifier).digest('base64url'),p.get('code_challenge'));
});

test('Calendar consent requests only event reads, never accepts a Gmail or combined grant', async () => {
  const profile = googleProfiles.find(p => p.id === 'calendar');
  for (const granted of [scope, `${profile.scope} ${scope}`, profile.scope]) {
    const f = await attempt({ ...token, scope: granted }, 3000, profile);
    assert.equal(f.auth.searchParams.get('scope'), 'https://www.googleapis.com/auth/calendar.events.readonly');
    await f.callback(`state=${f.state}&code=fake`);
    assert.equal(await f.done, granted === profile.scope);
    assert.deepEqual(f.observed().grant, granted === profile.scope ? { scope: granted, refresh_token: token.refresh_token } : undefined);
  }
});

test('write-mode consent requests only Calendar events and refuses narrower or broader grants', async () => {
  const profile = googleProfiles.find(p => p.store === 'calendar-write');
  for (const granted of [profile.scope, profile.scope + '.readonly', profile.scope + ' ' + scope]) {
    const f = await attempt({ ...token, scope: granted }, 3000, profile);
    assert.equal(f.auth.searchParams.get('scope'), 'https://www.googleapis.com/auth/calendar.events');
    await f.callback(`state=${f.state}&code=fake`);
    assert.equal(await f.done, granted === profile.scope);
  }
});

test('denied, expired or over-scoped consent never installs a grant', async () => {
  for (const [suffix, tokens] of [['error=access_denied',token], ['code=fake',{...token,scope: scope+' email'}]]) {
    const f = await attempt(tokens); const res = await f.callback(`state=${f.state}&${suffix}`);
    assert.equal(res.status,400); assert.equal(await f.done,false); assert.equal(f.observed().grant,undefined);
    if (suffix.startsWith('error')) assert.equal(f.observed().exchange,undefined);
  }
  const expired = await attempt(token, 20); assert.equal(await expired.done,false); assert.equal(expired.observed().grant,undefined);
});
