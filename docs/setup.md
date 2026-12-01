# Setting up JARVIS

## Standalone owner workspace

Set `JARVIS_TRANSPORT=web` in the service configuration and configure the exact-owner Tailscale socket below. Keep `JARVIS_OWNER_ID` as the stable positive local owner namespace, and keep the model login, native tool and MCP configuration. This mode refuses passcode-only access, never constructs a bot, and does not need `TELEGRAM_BOT_TOKEN` (a systemd unit can use `UnsetEnvironment=TELEGRAM_BOT_TOKEN`). The listener and startup greeting no longer depend on polling or delivery. The web agent uses the normal configured tool catalog, discovery, owner notes and private memory. Host mode gives the agent the service user’s actual OS privileges, not a sandbox or per-command approval gate.

For an existing workspace, explicitly set `JARVIS_HISTORY_BOT_ID` to the numeric **bot ID, not a token**, from its `conversation/<owner>-<bot>.sqlite` filename. This keeps the original transcript in place and includes confirmed legacy exchanges in private recall without contacting Telegram. New installs omit it for a local namespace. New web question/answer pairs are indexed after the answer is stored. The checked owner/origin and exact conversation database, not a client-supplied identity, determine access.

When Google requests a decision, a permission card shows the read-only operation, literal target and supported choices. It also appears on your other connected owner devices; the first valid click wins. Expiry, restart, abort or failure to journal a decision cannot grant access. Refreshing the page never resends a chat or approves a request. Use **Reply** on any visible message to supply its stored text as context, not as authorization.

To return to legacy mode, remove the web-primary override and token suppression, reload the unit, and restart once while idle. Preserve conversation data. In standalone mode verify the HTTPS history, fresh web startup notice, owner-only socket and configured tool activity; do not look for a Telegram greeting or run a second poller.

## Host private web chat

The same `jarvis-v1.service` can serve Telegram and a web workspace. From the checkout, publish the frontend with `pnpm web:deploy` before first startup and after UI changes. This builds in staging, exercises the app with synthetic data in headless Chrome (`CHROME_BIN` to override), installs versioned assets and atomically switches the HTML entrypoint. Refresh to use the release. Existing tabs and streams continue using their original assets. The browser talks to the same owner-only `/jarvis/api/` routes; do not change Tailscale Serve or restart JARVIS for UI-only releases. `pnpm web:deploy --rollback` switches to the previous entrypoint (no restart). `pnpm web:build` is a preview build in `dist/web-preview`, never the live directory. Backend/API changes still require a coordinated service deploy. Keep API changes compatible with existing tabs. The app listens on an owner-only Unix socket (Tailscale identity mode) or `127.0.0.1:18765` (passcode mode). Put it behind **Tailscale Serve** for private HTTPS access from your devices; do not use Funnel or forward the port publicly. Pick a dedicated unused HTTPS port so other Serve routes are untouched.

1. Check `tailscale serve status` and get the server’s exact Tailscale DNS name. Use an origin like `https://<server>.<tailnet>.ts.net:8443` (no trailing slash or path). For passwordless access, set `JARVIS_WEB_ORIGIN` and `JARVIS_WEB_TAILSCALE_LOGIN` in `~/.jarvis/web.env` (0600). Set the latter to the exact Tailscale login that owns your Mac, not a display name, hostname or wildcard. This grants web access from devices signed in as that user, not every tailnet peer. Tagged devices without a user identity won’t qualify. The service directory `~/.jarvis/` must be owned by the service account and mode 0700.

   Alternatively, for passcode mode, omit `JARVIS_WEB_TAILSCALE_LOGIN` and create a fresh private environment file from the service owner’s shell:

   ```sh
   ( umask 077; set -C
     printf 'JARVIS_WEB_ORIGIN=%s\nJARVIS_WEB_PASSCODE=%s\n' \
       'https://<server>.<tailnet>.ts.net:8443' "$(openssl rand -hex 24)" > ~/.jarvis/web.env )
   ```

   Save the passcode in your password manager through a private terminal. Don’t put it in a URL or share it in chat.
2. Add a user-unit drop-in for `jarvis-v1.service` (for example, `~/.config/systemd/user/jarvis-v1.service.d/70-web.conf`):

   ```ini
   [Service]
   EnvironmentFile=%h/.jarvis/web.env
   ```

   Build and test before the cutover. Coordinate an idle restart window because the restart interrupts turns and sends a Telegram greeting. Run `systemctl --user daemon-reload` and restart `jarvis-v1.service` according to the [ops runbook](../.agents/skills/jarvis-ops/SKILL.md). Do not start another poller. If web setup fails, Telegram continues without the web listener.
3. For passwordless mode, use `tailscale serve --bg --https=8443 "unix:$HOME/.jarvis/web.sock"` (add `sudo` if required). Serve supplies the authenticated `Tailscale-User-Login` on this protected socket. Use only Tailscale Serve as the proxy; do not bridge the socket to TCP or another proxy. No HTTP login, cookie or passcode is used. For passcode mode instead, use `tailscale serve --bg --https=8443 http://127.0.0.1:18765`; those browser sessions expire after seven days or on service restart. Confirm the proxy says **tailnet only**. On your Tailscale device, open `https://<server>.<tailnet>.ts.net:8443/jarvis/`. To switch back from identity to passcode mode, remove the login setting, restore the private passcode setting, coordinate a restart and switch this one proxy back to loopback.
4. Send a test word on the web, ask for it on Telegram, then ask on the web what you just asked in Telegram. On the next coordinated restart, reopen the page and confirm the conversation is still there. To disable web access, turn off just its Serve port (`tailscale serve --https=8443 off`), remove the web drop-in, then reload and restart at an idle point. Leave the transcript and other Serve routes alone.

Each assistant reply has a collapsed **Activity** disclosure. New answers record elapsed generation time, tool call count and up to 24 tool names with observed outcomes. Direct answers show zero calls; older messages and service greetings without a snapshot show that activity is unavailable. This is an execution recap, not model reasoning. No tool inputs or outputs are included, and the recap is not fed back into model context.

The web UI displays the latest 100 messages and receives new committed chat text over a live connection, catching up after reconnect. **In legacy mirror mode only**, new web prompts and completed answers are also posted silently in the configured private Telegram DM, with a **You** · *via web* header above your prompt. JARVIS replies use Telegram’s native reply preview to point back to that prompt, with no web label on the answer. If the prompt’s delivery was not confirmed or it was deleted, the answer can still arrive as a standalone message. This does not repost old history, stream partial tokens into Telegram, or turn mirrored messages into Telegram commands. If Telegram delivery is uncertain the web reply stays saved; the server does not automatically resend it. First startup seeds it with up to 100 accepted messages and confirmed answer chunks from the existing Telegram bot/owner conversation, if available. New web and Telegram text is stored under `~/.jarvis/conversation/` (private SQLite); back it up as private state. `JARVIS_RESTORE_MESSAGES` limits what the model receives from this history, not what is stored or visible in the browser. Telegram keeps its existing tools and approval flow. Web has its own tool-free Pi context; only transcript text crosses over, not raw tool output, credentials, or approval grants. If either interface is answering, the other asks you to retry instead of starting a second turn.

## Try private Telegram chat (foreground preview)

1. From the repository root, install the pinned dependencies as above. Use a separate test bot from BotFather so you don't compete with a production poller. Never paste a token into chat or commit it.
2. On the server, create the isolated Pi directory (`install -d -m 700 ~/.jarvis/pi`), run `PI_CODING_AGENT_DIR="$HOME/.jarvis/pi" pnpm exec pi`, and use `/login` → OpenAI (Sign in with ChatGPT). Note a supported model ID from `/model`, then exit Pi. Use the corresponding provider ID if you choose a different login. Alternatively, set `JARVIS_PI_AUTH_PATH` to an existing trusted Pi `auth.json` to reuse its OAuth login without copying refresh tokens.
3. In Bash, set the preview configuration (the token prompt has no echo and won't put the token in shell history):

   ```bash
   read -rsp 'Test bot token: ' TELEGRAM_BOT_TOKEN; echo; export TELEGRAM_BOT_TOKEN
   export JARVIS_OWNER_ID='YOUR_NUMERIC_TELEGRAM_USER_ID'
   export JARVIS_PROVIDER='openai' JARVIS_MODEL='YOUR_EXACT_MODEL_ID'
   export JARVIS_THINKING_LEVEL='high'   # optional; otherwise Pi chooses its default
   pnpm chat
   ```

4. DM the bot two messages: “My test word is apricot” and “What was my test word?” Ctrl-C stops it. Only direct, non-forwarded owner text is accepted. The Pi session is in memory; restart continuity uses the private traces described below. The preview starts without host tools by default. Set `JARVIS_NATIVE_TOOLS=host` to let verified owner DMs use Pi Bash and read on the actual server as the service user. This is not read-only or sandboxed: that account’s files and group privileges are accessible. Destructive-action confirmation is a model instruction, not an OS guarantee. Unset the flag to disable the host tools. Text files and private Pi output artifacts can be read under `~/.jarvis/workspace/`; [session traces](traces.md) are in `~/.jarvis/traces/sessions/`. To disable the host tools, turn the flag off and coordinate a restart.

After the first successful Telegram poll of each process, the chat agent gets a one-time startup event. It writes a short opening message to the configured owner with tools disabled for that turn. If generation fails, JARVIS sends a plain restart notice instead. When web chat is enabled, the same greeting appears in the web conversation after Telegram confirms delivery. Failed or uncertain sends aren't shown there or retried. No restart script is needed; the notification is part of normal startup.

### Recent conversation after restart

On the first verified owner DM after the greeting, JARVIS adds a dated history block to Pi: the last **40 messages total** by default, newest first for selection, oldest first for reading. Only accepted owner text and confirmed text receipts from the same bot and private chat count (each delivered chunk counts once). It drops whole older messages to stay within an **estimated 8,000 tokens** using Pi’s estimator. No raw tool results, approvals, undelivered drafts, or old requests to execute. Stale or unprovable legacy records are not a reason to guess. It does not request Telegram history or need a second database.

Set `JARVIS_RESTORE_MESSAGES` to `0` to disable restore without disabling the restart greeting, or `1`–`100` to change the count. This limits context, not trace retention. Apply at a coordinated restart. To verify in Telegram, DM a fresh test word, restart when idle, check for the greeting, then ask “What was my test word?” without repeating it. A direct Telegram reply to your own or JARVIS’s text can use the original text attached by Telegram, regardless of this limit. It does not fetch hidden source links.

### Search earlier Telegram conversations

Run `pnpm memory:setup` once to download and SHA-256 verify the pinned quantized `Xenova/all-MiniLM-L6-v2` weights and tokenizer into `~/.jarvis/models/minilm/`. Normal chat never downloads models or sends text to an embedding service. Coordinate a restart to load the feature. `JARVIS_SEARCH_MEMORY=off` disables the tool and indexer without disabling recent-chat restore. Neither switch erases stored history.

In legacy mode only the main verified Telegram DM gets `search_memory`; standalone mode grants it to the verified web owner instead. A query returns five dated candidates by default (maximum eight); an `ex_…` ID opens that exchange and optionally up to two neighboring exchanges on either side. Results are bounded excerpts, not proof that an old claim is current. MiniLM indexes the first 256 tokens of each owner-message/confirmed-answer pair. The indexer runs separately from delivery, backfills verified Telegram traces, and catches up after restart. It skips unanswered turns, uncertain chunks, web mirrors, greetings and raw tools. New exchanges become searchable after confirmed delivery. Query embedding, ranking and storage are local; selected excerpts still go to the configured chat model as ordinary tool results. Private memory, Gmail, and host/public tools cannot share a turn. The legacy web mirror remains tool-free.

The SQLite file under `~/.jarvis/recall/` is private per owner/bot pair and rebuildable from the available traces. No vector server or extension is needed. If the model is missing, semantic search reports unavailability; opening an existing ID does not require the model. To smoke-test in Telegram, ask about an older decision outside the restore window, without naming a tool. Check that the answer cites the right exchange, not merely that a search was called.

### Add a hosted MCP server

JARVIS reads only `~/.jarvis/mcp.json` (0600, directory 0700), **not** your Pi CLI config. Start from [`examples/mcp.json`](../examples/mcp.json). For an ordinary Streamable HTTP server, choose a trusted HTTPS URL, set `exposure` to `hidden`, and list exact remote tool names in `toolExposure`. Use `direct` for frequently used tools and `deferred` to load their schemas on demand through Pi's local `tool_search`. Unlisted tools are not registered; search cannot install servers or grant permissions. Only list read-only operations you have reviewed and are authorizing for owner turns. Use least-privilege credentials; a tool name or MCP hint is not a permission boundary. Do not configure write-capable or user-approval tools as ordinary tools; they need an adapter that enforces their policy.

Put key values in the service's private `chat.env`, not in JSON or git. In `headers`, reference `${JARVIS_MCP_<SERVER>_<KEY>}` (optionally prefixed with `Bearer `). Only the canonical Exa endpoint may reference the legacy `${EXA_API_KEY}`. Keep `mcp.json` 0600, never under the workspace. Server IDs are lowercase alphanumeric; remote tool names use lowercase letters/digits separated by single hyphens or underscores. The model sees MCP tools as `<server>__<tool>` (e.g. `openrouter__list-models`); the config and remote call still use `list-models`. Spell names exactly: `list-models` and `list_models` are distinct tools. A missing key does not silently enable anonymous fallback. Run `pnpm mcp:check` on the host to validate configuration and check advertised standard tools, without sending a tool call. Restart at an idle point to apply changes. Use `enabled: false` and restart to disable an entry. Missing config means no config-backed tools; a malformed file is rejected, not replaced by global discovery. An unavailable standard server does not prevent the remaining tools and chat from starting.

The example Exa entry exposes `exa__web_search_exa`. Like other MCP entries, its catalog key supplies the namespace and `toolExposure` selects the exact operation and visibility. Its search policy accepts only a public query and requests four results. With a different entry name, use that entry's scoped credential reference rather than the legacy `${EXA_API_KEY}`. No changes to the Exa account are needed; fetch and agent runs are not registered.

### Google OAuth connectors in `mcp.json`

Use `"oauth": "google"` with either `url` or `serverUrl` (not both). The exact endpoint selects a trusted service profile. Gmail and Calendar share PKCE, token refresh and owner approval handling, **not grants**. Arbitrary endpoints, headers, OAuth scopes, credential locations and write operations cannot be selected by the flag. Existing Gmail entries and grants need no migration.

For Calendar, enable the Calendar API and **Calendar MCP API** in your Google Cloud project, and configure an AI-agent web OAuth client with the redirect below. See [Google’s Calendar MCP setup](https://developers.google.com/workspace/calendar/api/guides/configure-mcp-server). Place the web client JSON in `~/.jarvis/calendar/client.json` (file `0600`, directory `0700`; a separately configured Calendar client is fine). Do **not** copy the Gmail grant. Using the SSH forwarding command below, replace `src/gmail-consent.mjs` with `src/google-consent.mjs calendar`. Approve exactly `https://www.googleapis.com/auth/calendar.events.readonly`. The helper saves a separate `~/.jarvis/calendar/grant.json` and refuses to overwrite it.

Copy the `calendar` entry from [`examples/mcp.json`](../examples/mcp.json) into your private catalog. `calendar__list_events` returns upcoming primary calendar events or a requested time range; `calendar__search_events` looks for a topic. Both return at most ten items. No event creation, updates, deletion or invitations. Run `pnpm mcp:check` to verify registration (not consent or calendar access). Publish the updated web UI if using web approvals, then coordinate a service restart. A live acceptance check is “What’s on my calendar tomorrow?” and, if Google asks, an owner approval on the active surface. An authorization failure is not an empty schedule.

### Read-only Gmail and Telegram approvals

Use a Google **web** OAuth client configured for an AI-powered agent, with Gmail API and Gmail MCP enabled and the exact authorized redirect `http://127.0.0.1:18764/oauth/callback`. Place the downloaded client at `~/.jarvis/gmail/client.json` (0600; directory 0700). From the computer running your browser, open an interactive SSH session with port forwarding and start the one-time helper:

```sh
ssh -t -o ExitOnForwardFailure=yes -L 127.0.0.1:18764:127.0.0.1:18764 jack@jacks-server '~/.local/share/pi-node/current/bin/node ~/jarvis/src/gmail-consent.mjs'
```

Open the Google link printed in that terminal and approve Gmail read-only access. Don't copy a callback, authorization code or token into chat. The helper exchanges the code using PKCE, requires the token response to report exactly `gmail.readonly`, saves only the offline grant in `~/.jarvis/gmail/grant.json` (0600), and exits. It won't overwrite an existing grant. Cancel with Ctrl-C. Consent alone does not enable mail tools or restart the bot.

To opt in after consent, add the Gmail entry from [`examples/mcp.json`](../examples/mcp.json) to the private config and coordinate a restart. Its exact Google URL selects the protected adapter automatically; the existing `"adapter": "gmail-readonly"` setting still works. With the example entry name, `gmail__search_threads` and `gmail__get_thread` are deferred; Pi's local `tool_search` loads their definitions when needed. The Gmail endpoint and read-only operations are pinned; no Google OAuth secrets go into the config, and mail never uses the generic connector. `JARVIS_GMAIL=off` remains an emergency disable switch; `readonly` alone does not register the tools. JARVIS can search and read threads via Google's hosted MCP endpoint, not send or modify mail. Ask “Find my latest email and tell me what it says.” When Google asks for confirmation, the bot sends an inline keyboard to the authorized private chat for that exact request. **Allow once** applies only to this call; **Always allow this tool** lets Google remember this tool for this agent; **Deny** stops the read. Only choices actually offered by Google are shown. Typed replies are not approvals. A stale card, timeout or restart cannot grant permission. While waiting, only the button click continues that turn; resend other questions after the bot finishes. There is no JARVIS-side “always allow” switch or fallback to the Gmail REST API. Mail and host/web tools cannot be mixed in the same turn.

## Migrating an older installation

V1 is the root package. V0 is historical (see Git history), not a compatibility target. The state directory is `~/.jarvis/` (0700). For an older preview installation, verify a private backup of any legacy v0 state first. With both services stopped, move v0 aside, rename `~/.jarvis-v1/` to `~/.jarvis/` without merging, and update the preview unit’s `EnvironmentFile` to `%h/.jarvis/chat.env` before reloading systemd and starting v1 only. For an existing preview deployment, install dependencies at the root, then point the service’s working directory and any absolute entrypoint paths there at a coordinated restart. Keep its old directory until cutover; never run two pollers on the same bot token.
