# Security policy

JARVIS is for a single trusted owner. Use `JARVIS_OWNER_ID` to restrict Telegram access. Only enable host tools if you trust the bot with the service account’s shell and filesystem privileges; the workspace is not a sandbox.

Keep bot tokens, OAuth credentials, the MCP catalog, workspace and session traces private and outside the checkout. See the [setup and authorization notes](docs/setup.md) before enabling a connector.

Report vulnerabilities privately to the repository owner. Include the affected configuration and reproduction steps, without credentials, mail or private trace payloads.
