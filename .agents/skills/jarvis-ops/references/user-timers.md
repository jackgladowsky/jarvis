# Host maintenance timers (not JARVIS follow-ups)

Use this only when the owner wants a host job. Before installing anything agree on the action, account, cadence and time zone, missed-run behavior, end condition, output destination and how to cancel. Inspect existing jobs first:

```sh
systemctl --user list-timers --all 'jarvis-*'
systemctl --user list-unit-files 'jarvis-*'
```

For example, a read-only daily trace disk-usage check can use these two **example** files under `~/.config/systemd/user/`. Choose an unused name. Don't copy the bot's environment into maintenance jobs.

`jarvis-trace-size.service`:

```ini
[Unit]
Description=Measure JARVIS trace disk usage

[Service]
Type=oneshot
ExecStart=/usr/bin/du -sh %h/.jarvis/traces
NoNewPrivileges=yes
```

`jarvis-trace-size.timer`:

```ini
[Unit]
Description=Measure JARVIS trace disk usage daily at 09:00 UTC

[Timer]
OnCalendar=*-*-* 09:00:00 UTC
Persistent=false

[Install]
WantedBy=timers.target
```

The timer activates its same-named service. This example logs a size to the user journal, skips missed runs, and does not send a DM. A user timer needs the user manager to be running; don't enable lingering or change host policy silently.

1. Preview the calendar with `systemd-analyze calendar '*-*-* 09:00:00 UTC'`. Verify both files with `systemd-analyze --user verify ~/.config/systemd/user/jarvis-trace-size.{service,timer}` (Bash).
2. After approval, `systemctl --user daemon-reload`. For this read-only example, run `systemctl --user start jarvis-trace-size.service` once and check `systemctl --user show jarvis-trace-size.service -p Result -p ExecMainStatus`. A successful oneshot normally returns to inactive.
3. Enable the **timer**, not the service: `systemctl --user enable --now jarvis-trace-size.timer`. Verify the next firing with `systemctl --user list-timers --all jarvis-trace-size.timer`; verify a completed execution after that time. Record the job name, owner, schedule and cancellation instructions. No bot restart is needed.
4. To cancel future runs: `systemctl --user disable --now jarvis-trace-size.timer`. Check whether a job is already running; disabling a timer doesn't cancel an in-flight service. If retiring the unit files, remove only the agreed pair, reload the user manager, and confirm the timer no longer has a next firing.
