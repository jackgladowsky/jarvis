# JARVIS dashboard and chat

The private `/jarvis/` URL opens the native Dashboard. Dashboard and Chat (`#chat`) are views in one React app: switching uses browser history without reloading the document, restarting streams, or clearing the chat draft. The dashboard message box shares Chat’s draft and reply target. Submitting sends once and opens Chat without reloading. The clock, calendar and scratchpad require no Glance server. Its scratchpad is a device-local note on the JARVIS origin; it does not read the old Glance scratchpad or send notes to the model. Both views use the existing owner workspace access checks. Deploy and roll back with the [UI-only procedure](setup.md#host-private-web-chat).

### Chat activity drawer

In primary owner Chat, hover the right-edge handle to peek at **Activity** without moving typing focus. Move away to fold it back, or click, tap or use Enter to keep it open. The handle is muted when idle, green while workers run, and sand-colored when a worker is blocked (not necessarily waiting for you). The running count excludes queued tasks, future schedules and reminders. Activity separates **On demand** workers (started immediately) from **Scheduled** workers (started by a one-time or recurring schedule). Each keeps its group through execution, pause, and completion. Upcoming starts are folded under Scheduled, ordered by next start in your browser’s local time; reminders are not workers. Within each group, blocked workers come first; paused workers are folded away and never light up the handle. A pause can be intentional or follow a restart; it does not generate a chat message. A block means the worker could not proceed, not that it asked a question. Expand a row to read the state behind its icon and jump to the latest matching report if it is in recent Chat. Each compact row shows one line: the current action if known, otherwise the latest note. Expand a row for the full available checkpoint and timing. Recent finishes stay under one disclosure (up to six); empty groups are omitted. Click outside or press Escape to dismiss. Checkpoints are shortened worker reports; current tool labels come from observed calls (not guessed progress). Inbox and proactive reviews show only generic labels, never their evidence or findings. The existing owner event stream sends an initial snapshot and updates; reconnect replaces stale state. No extra model, transcript replay, polling request, or chat message is involved.

### Feeds and System

`GET /jarvis/api/feeds` and `GET /jarvis/api/system` use the same authenticated read boundary as history. Feeds rotates five links from Hacker News and Ars Technica. It samples from each source’s top 20: HN front-page order and Ars RSS comment count (discussion, not page views). Each refresh tries to represent both sources, prefers unseen links, and favors better ranks among equally fresh choices. The server remembers the last eight batches in memory; cached reads do not consume a batch. Only fixed RSS endpoints are fetched, on demand, with a 10-minute server cache (one-minute retry on partial failure). The visible Feeds card checks every 15 minutes. **Refresh** rechecks the RSS sources immediately via a same-origin authenticated `POST /jarvis/api/feeds`, bypassing the cache; concurrent requests share one fetch. Story links open externally; **Ask Jarvis** inserts the URL in the draft, never sends or fetches the article. Source configuration is in `src/dashboard/feeds.mjs`.

System shows host one-minute load average against available cores (not CPU utilization), RAM, and used/total disk capacity for the three configured Linux mount points. An absent mount reads **Not mounted**, not the parent filesystem’s usage. Visible dashboards poll system stats every 15 seconds. These cards need the updated HTTP backend: coordinate an idle restart before publishing this UI.

### YouTube · For you (hidden)

The dashboard currently does not mount or poll this card. The integration and any existing consent are unchanged.

Up to three recent public uploads from a sample of subscribed channels and two discoveries from other channels, based on a tag or category from a liked video. The reason names the liked video. Picks stay in server memory across page reloads until **Show me different videos**, a service restart, or a grant change. A reshuffle prefers videos not in the previous batch and reuses its pool for an hour to limit API quota. Small libraries or unavailable API results can yield fewer than five. This isn't YouTube Home: no browser extension, watch history, cookies, embeds or model calls. Likes and subscriptions stay out of chat and traces.

**Connect once:** enable **YouTube Data API v3** in your Google Cloud project. Under OAuth Data Access allow only `https://www.googleapis.com/auth/youtube.readonly` for this client (add your Google account as a test user if needed). Configure a web OAuth client with the exact redirect `http://127.0.0.1:18764/oauth/callback`. On the host, place its web client JSON at `~/.jarvis/youtube/client.json` (file `0600`, directory `0700`). Don't copy Gmail or Calendar grants. From the computer with your browser:

```sh
ssh -t -o ExitOnForwardFailure=yes -L 127.0.0.1:18764:127.0.0.1:18764 jack@jacks-server '~/.local/share/pi-node/current/bin/node ~/jarvis/src/google-consent.mjs youtube'
```

Open the printed Google URL, approve the read-only scope and reload Dashboard. The loopback helper validates the scope and stores only the refresh grant in `~/.jarvis/youtube/grant.json`; it refuses to overwrite a grant. To disconnect locally, move that file outside the YouTube directory. To revoke Google's grant too, use your Google Account connections settings. No deployment step should request or print the owner's credentials.

### Codex usage

The owner-only Codex card refreshes every five minutes while visible. Like [Codex Usage](https://github.com/jackgladowsky/codex-usage), it reads the signed-in Codex CLI’s `account/rateLimits/read` and `account/usage/read` over app-server stdio. It shows remaining percentage and reset time per reported subscription window, plus lifetime account tokens if supported. The service account needs a ChatGPT login in a compatible `codex` CLI on its PATH (or set `JARVIS_CODEX_BIN` to its absolute path). A Pi login alone is not a Codex CLI login. No credentials, account identifiers, raw RPC responses, or CLI diagnostics are returned to the browser.

The separate seven-day estimate counts SDK-reported Codex tokens from JARVIS traces on this host, including compressed sessions. It is not account-wide, a cost estimate, or a conversion from tokens to quota. It works without the CLI. If limits aren't available, the card links to the account usage page instead of guessing. Concurrent reads share a five-minute in-memory cache; the widget starts no model turns.

## Optional legacy Glance dashboard

The previous Glance installation can remain on its original URL for existing widgets and data; it is not needed to run the native workspace. It uses ordinary navigation to reach JARVIS, not an iframe. Keep them on **different HTTPS origins** (different ports are sufficient). In particular, do not serve widgets, third-party extensions, or custom HTML on the tool-bearing chat origin.

The starter configuration in [`deploy/glance/glance.yml`](../deploy/glance/glance.yml) has a chat launcher, a scratchpad saved in each browser (not synced or fed to the assistant), clock and month calendar, plus an Operations page with host CPU load, memory and disk. Planner groups the month calendar and the same browser-local scratchpad. The month calendar is not connected to Google. The only dashboard data served locally is the layout and host metrics; Glance has no chat history, agent connection, or tool credentials.

## Install alongside the existing owner workspace

Example for Linux x86-64 with user systemd, Node 22.19+ on the unit's PATH, a checkout at `~/jarvis`, and an already configured [exact-owner workspace](setup.md#standalone-owner-workspace). Choose an unused Tailscale HTTPS port (`9443` here) and confirm loopback `18766` is free. Do not change the active chat route on `8443` or enable Funnel.

1. Download and verify the pinned upstream release in a temporary directory:

   ```sh
   archive=$(mktemp -d)
   curl -fL https://github.com/glanceapp/glance/releases/download/v0.8.8/glance-linux-amd64.tar.gz -o "$archive/glance.tgz"
   (cd "$archive" && printf '%s  glance.tgz\n' 396b1ee30337afd5cac8d2e744dd449674d9691156536363096c1b92d96b291b | sha256sum -c - && tar -xzf glance.tgz glance)
   ```

   Stop if verification fails. For other architectures get the corresponding binary and digest from the [upstream release](https://github.com/glanceapp/glance/releases/tag/v0.8.8).

2. For a **new** installation, from `~/jarvis`:

   ```sh
   home="$HOME/.jarvis/dashboard"
   install -d -m 0700 "$home" "$home/assets"
   install -m 0755 "$archive/glance" "$home/glance"
   install -m 0600 deploy/glance/glance.yml "$home/glance.yml"
   install -m 0644 deploy/glance/assets/* src/web/ui/mark.svg "$home/assets/"
   install -D -m 0644 deploy/glance/jarvis-dashboard.service "$HOME/.config/systemd/user/jarvis-dashboard.service"
   install -D -m 0644 deploy/glance/jarvis-dashboard-gateway.service "$HOME/.config/systemd/user/jarvis-dashboard-gateway.service"
   ```

   Create two `0600` files: `$home/dashboard.env` contains `JARVIS_CHAT_URL=https://<your-server>:8443/jarvis/`; `$home/owner.env` contains only `JARVIS_WEB_TAILSCALE_LOGIN=<the same exact login as the chat>`. Do not copy the chat env file or credentials. The template adds `#chat` to the launcher URL for direct access to Chat. The native UI does not read `$home/url` or require a dashboard build variable.

3. Validate and start only the new services:

   ```sh
   chat_url='https://your-server.your-tailnet.ts.net:8443/jarvis/'
   (cd "$home" && JARVIS_CHAT_URL="$chat_url" ./glance --config glance.yml config:validate)
   systemctl --user daemon-reload
   systemctl --user enable --now jarvis-dashboard-gateway.service
   curl --fail http://127.0.0.1:18766/api/healthz
   sudo tailscale serve --bg --https=9443 "unix:${XDG_RUNTIME_DIR:-/run/user/$(id -u)}/jarvis-dashboard/serve.sock"
   tailscale serve status
   pnpm web:deploy
   ```

   Use the actual Tailscale DNS name in `chat_url` above. Check that Serve says **tailnet only**, that the dashboard root and Operations page render on an owner device, and that Open chat takes you to the native Chat view. `curl` to the gateway socket without an identity header must return `403`. Verify the original chat URL separately; no JARVIS restart is needed.

The gateway trusts the exact identity injected by Tailscale Serve only on its protected Unix socket. It only forwards reads to Glance on loopback and passes no cookies, authorization or identity headers. The loopback listener itself is reachable by local processes. Keep private data out of Glance unless the local access and widget risks are explicitly addressed. Do not expose loopback Glance directly through Serve, LAN or a public proxy.

## Customize and roll back

The legacy Glance bar still links Dashboard, Chat, Planner and Operations. Its destinations and styles live in `deploy/glance/assets/workspace-bar.{js,css}`; the native workspace has its own fluid layout and does not import Glance’s styles. For legacy bar changes, install the updated assets into `$home/assets`. Keep the corresponding page slugs in `glance.yml`. Extra local Glance pages appear in a secondary dashboard menu.

**Check tab flicker after a Glance upgrade:** in Chrome DevTools Performance, enable screenshots and throttle the network, then record a Planner → Operations click at desktop and mobile widths. The first painted frame should already have the JARVIS bar, not Glance’s native header or bottom menu; widgets should appear without sliding or fading in. A real slow load can still show the loading indicator. In Network, the page-content preload should be reused, not followed by a second transfer for the same widgets.

Edit `~/.jarvis/dashboard/glance.yml` for the installed layout. Validate with `glance --config glance.yml config:validate` from that directory with `JARVIS_CHAT_URL` set before restarting `jarvis-dashboard.service`. Changes to the template in git do not replace your local configuration. Use the [widget catalog](https://github.com/glanceapp/glance/blob/v0.8.8/docs/configuration.md) for layouts and widgets. Future last-run cards or summaries should publish purpose-built read-only data; do not reuse privileged chat endpoints or mount private workspace files into Glance's assets directory.

To take the dashboard offline, run `sudo tailscale serve --https=9443 off`, then `systemctl --user disable --now jarvis-dashboard-gateway.service` and `systemctl --user stop jarvis-dashboard.service`. `pnpm web:deploy --rollback` restores the previous chat UI entrypoint. None of this removes data or restarts the user unit `jarvis.service`.
