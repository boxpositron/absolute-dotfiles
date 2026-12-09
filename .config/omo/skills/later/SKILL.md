---
name: later
description: Use when a session has to wait before it can finish (David's decision on something staged in Studio, data a watcher or job collects, a deploy or migration settling, a date to check on), or when a follow-up should start a session later (a PRD's last items to check, a production or staging status check). For a decision in Studio it watches the decision and carries on when it lands; for the rest it sets a Studio reminder that brings the session back from a card in Herdr's priority queue, instead of the session sitting open.
---

# later

A Studio reminder can carry a plan: resume this omo session, or start a new one on a task. When it falls due, Herdr's priority queue shows it as a DUE card, and David's press of Resume (or Start) opens the session in Herdr and ticks the reminder off. Nothing opens by itself. A reminder without a plan gets a Start too, a fresh session in its client's folder told to help with it, so a reminder that needs a particular session or folder, or a task worded for an agent, should carry a plan.

## Wait for David's decision in Studio

When the session can't go on until David decides something it staged in Studio (a PRD in review, a designed or report PDF, a price quote, a contract draft, a removal request, a payment suggestion), watch the decision instead of stopping or setting a reminder:

1. Call `watch_approvals` with the items: each `kind` and the id the staging tool returned (`prd` with the `prd_id`, `price_quote` with the `quote_id`, and so on). Add `until: "any"` when one decision is enough. It returns `shell`, a loop that holds on Studio and prints `APPROVALS_READY` once he has decided.
2. Run that loop as a persistent monitor, so it outlives a restart of the session:

   ```js
   await tool.monitor({ description: "David's decision on <what>", command: "<shell from watch_approvals>", filter: "^APPROVALS_READY$", persistent: true })
   ```

3. Do the work that doesn't depend on the decision, then end the turn with one line: what you wait for and its `studio_url`. The session stays open, and nothing runs in the model until the monitor fires.
4. When it fires, call `check_approvals` with the same items. `approved`: carry on with what the decision allows. `declined` or `withdrawn`: read his `note` and act on it. A price he sent stays `waiting` with `waiting_on: "client"` until the client agrees; watch it again if the work needs the agreement.

Watch only what still waits: an item already decided makes the loop fire at once. An address works for 7 days unless you ask for more (`days`, at most 30), and a persistent monitor ends after 7 days, so a longer wait needs a new watch. Closing the session (/sq, /owt-done) stops the watch, and the decision goes under For you in the handoff like any wait Studio tracks.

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

- Set a reminder for a decision in Studio (watch it, as above), or for a wait another tool tracks (a pull request in review, a client's reply): the handoff names those.
- Expect a watcher started in this session to still be running when it comes back.

`studio-reminders due` lists what is due now; `snooze <id> 1h`, `done <id>` and `run <id>` do what the card's buttons do.
