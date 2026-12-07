# Security policy

JARVIS is for a single trusted owner. Use `JARVIS_OWNER_ID` to restrict Telegram access. Standalone web mode trusts the exact owner identity supplied by Tailscale Serve on the private service socket, not arbitrary TCP identity headers. Root and the service account itself are trusted host principals. Passcode mode is not a tool authority. Only enable host tools if you trust the agent with the service account’s shell and filesystem privileges; the workspace is not a sandbox.

Keep bot tokens, OAuth credentials, the MCP catalog, workspace and session traces private and outside the checkout. See the [setup and authorization notes](docs/setup.md) before enabling a connector.

Report vulnerabilities privately to the repository owner. Include the affected configuration and reproduction steps, without credentials, mail or private trace payloads.
