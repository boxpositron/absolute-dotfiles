---
name: later
description: Use when a session has to wait before it can finish (data a watcher or job collects, a deploy or migration settling, a date to check on), or when a follow-up should start a session later (a PRD's last items to check, a production or staging status check). Sets a Studio reminder that brings the session back from a card in Herdr's priority queue, instead of the session sitting open.
---

# later

A Studio reminder can carry a plan: resume this omo session, or start a new one on a task. When it falls due, Herdr's priority queue shows it as a DUE card, and David's press of Resume (or Start) opens the session in Herdr and ticks the reminder off. Nothing opens by itself. A reminder without a plan gets a Start too, a fresh session in its client's folder told to help with it, so a reminder that needs a particular session or folder, or a task worded for an agent, should carry a plan.

## Park this session until later

```sh
omo-sessions later --in 4h --title "Read the overnight export and decide on the rollout" \
  --prompt "The watcher's counts are in ~/worktrees/acme/lima/out/report.csv. Compare them with yesterday's and decide whether to roll out."
```

- When: `--in 30m | 2h | 1d | 1h30m`, `--at "YYYY-MM-DD HH:MM"` or `--on YYYY-MM-DD` (all day, due from midnight). Times are Lagos time (UTC+1), as Studio's are.
- `--prompt` is what the session is told when it is back, after "Your Studio reminder ... is due": where the data is, what to check, what to decide. It keeps its transcript, so don't repeat the history.
- `--title` is what David sees on the card: the point, in the imperative. `--note` adds text he reads in Studio; `--about prd:<id>` (or `client:`, `task:`) links it to that record and puts a PRD button on the card.
- The session parks: it is filed in the session library and closes when this turn ends. End the turn with the handoff. `--stay` keeps it open (`/sq` uses it, as it closes the session itself).

## Collect the data so it outlives the session

Watchers, monitors, background shells and child tasks end when the session closes. Before parking, leave the collecting to something that keeps running: a launchd or systemd job, a cron entry, CI, the service's own logs or metrics, or a script started detached that writes to a file. Name where the results land in `--prompt`.

## Start a session later

For a follow-up no running session owns, such as a PRD's last items to check or a weekly look at production or staging, the reminder starts a new session on a task:

```sh
studio-reminders add --title "Check staging's status page" --at "2026-12-01 09:00" --repeats weekly \
  --start --cwd ~/Company/Code/acme/site --prompt "Open staging's status page and the last deploy's logs; report anything failing, and fix what is ours." \
  --about prd:<id>
```

The new session has no transcript to go on, so the prompt says everything it needs. `--tmux <session>` picks the tmux session it opens in (by default the one named after the folder's).

## Don't

- Set a reminder for a wait something else already tracks (a PRD approval in Studio, a pull request in review, a client's reply): the handoff names those.
- Expect a watcher started in this session to still be running when it comes back.

`studio-reminders due` lists what is due now; `snooze <id> 1h`, `done <id>` and `run <id>` do what the card's buttons do.
