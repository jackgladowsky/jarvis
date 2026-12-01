# Contributing

Use Node 22.19+ and the pnpm version pinned in `package.json`. From the repository root:

```sh
pnpm install --frozen-lockfile --ignore-scripts
pnpm test
```

The suite runs offline without a Telegram bot or OAuth grant. No compile step is required for the backend. For web UI changes run `pnpm web:build`, then `node scripts/smoke-web-ui.mjs` to exercise the built app at desktop and mobile sizes in an isolated Chrome profile with fixture data. Set `CHROME_BIN` for a different Chromium binary. For a foreground preview with a separate test bot, see the [setup guide](docs/setup.md). Never commit tokens, private traces or host data.

Keep product changes in `src/` and regression tests in `test/`. Include setup or migration notes and the checks run in your PR. When targeting `main`, use a SemVer version greater than the base version and update `CHANGELOG.md`. See [AGENTS.md](AGENTS.md) for contributor guidance and [SECURITY.md](SECURITY.md) for private vulnerability reporting.
