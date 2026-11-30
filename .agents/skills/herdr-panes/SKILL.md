---
name: herdr-panes
description: Launch and supervise independent Pi workers in Herdr panes.
---

# Herdr panes

List panes, then set `PARENT` to the address of your current pane from the listing. Never hard-code a parent address. Launch each independent worker under the same parent so the workers are siblings.

```sh
HC="$HOME/.local/bin/herdr-core"
"$HC" ls
read -rp 'Current parent pane address: ' PARENT
"$HC" run --bg --parent "$PARENT" --no-notify --name review-a --cwd "$PWD" -- \
  "$HOME/.pi/agent/bin/pi" --no-session --no-extensions --no-context-files --no-skills --tools read \
  "Review the assigned files and report findings. Do not edit."
```

Inspect or continue a worker (use the address returned by `run`):

```sh
read -rp 'Worker address: ' CHILD
"$HC" get "$CHILD"
"$HC" wait --timeout 30 "$CHILD"
"$HC" read "$CHILD"
"$HC" send "$CHILD" 'Summarize the checks you actually ran.'
"$HC" attach "$CHILD"   # Ctrl+\ detaches without stopping it
```

- Give each sibling a distinct name and a self-contained assignment. Record the pane address returned by each `run`; use that address for follow-ups.
- Use `get` for pane state, `read` for output, `wait` for the relevant completion event, `attach` for interactive inspection, and `send` for follow-up instructions. Check flags with `"$HC" <subcommand> --help` (for example, `"$HC" wait --help`).
- A done agent turn means the worker finished responding; the Pi process can still be running. Read the result after the turn; check terminal exit separately when it matters.
- Default to `--tools read`. For edits, explicitly authorize them in the assignment, enable only the needed editing tools, and give each worker an exact file list that does not overlap with any sibling’s.
- Keep secrets out of assignments and pane messages. Use Herdr panes, not raw background shell processes. Interrupt, kill, or remove (`rm`) only panes you launched.
