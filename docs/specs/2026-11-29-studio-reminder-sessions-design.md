# Reminder sessions from Studio: Design

**Date:** 2026-11-29
**Status:** Approved, built
**Targets:** `.local/bin/studio-reminders` (CLI, code in `studio-reminders.d/`), `.local/bin/studio-mcp` (one Studio MCP call, shared with `studio-prds`), `.local/bin/omo-sessions` (`later`, a first message on `resume` and `open`), `.config/herdr-app/mods/priority-queue/` (reminder cards), `.config/omo/prompts/sq.md` and a `later` skill (agents)

## Purpose

Some work has to wait: a watcher collecting a day of data, a deploy settling on staging, a PRD with a few items left to check. Instead of a session sitting open and idle while it waits, it sets a reminder in Studio and parks. When the reminder falls due, Herdr shows it, and one press resumes that session (or starts a new one) with a message saying why it is back. The same cards bring up follow-ups that start a fresh session: a pending PRD's last items, a production or staging status check.

## Decisions

- Every due Studio reminder shows in Herdr, not only session ones: a reminder with a plan gets Resume or Start; a plain one ("Call Ada about the deposit") gets Start too, a session that helps with it in its client's folder, beside Snooze, Done and Studio.
- They show as cards in the priority queue, which opens by itself when a new one falls due, beside questions and finished turns.
- Nothing starts by itself: a session resumes or starts when you press Resume or Start.
- Herdr's Studio key becomes a "Read and drafts" key, so the cards can snooze and complete reminders and the commands can create them.
- The plan lives in the reminder's note, in a fenced `herdr` block, so Studio needs no change and you can read or edit the plan in Studio.
- Sessions resume through `omo-sessions` (`open`, `resume`, `fresh`, `start`), the same path the Board's Parked column and Alfred's Resume button take, on this Mac or another Herdr machine.

## Non-goals (v1)

- No automatic resume or start at the due time.
- No change to Studio: no new reminder fields, pages or emails.
- No Telegram delivery: Studio's Home already lists due reminders, and Alfred is unchanged.
- No folder picker: a plain reminder's Start opens in its client's folder, found by name, else `~`. A reminder about a PRD also offers the PRD itself (the PRDs panel's focus view).
- Watchers a session started don't survive its parking (they end with it). The `later` skill says so: what collects data while a session is parked must outlive it (a launchd or systemd job, CI, the service's own logs or metrics, or a detached script that writes a file), and the plan's prompt says where the data lands.

## Architecture

### The plan in a reminder's note

The note is what you read in Studio, then the plan, last:

````
Read the overnight export numbers and decide on the rollout.

```herdr
{"v": 1, "do": "resume", "machine": "mac", "session": "01a2fd3c-...", "name": "export check", "cwd": "~/worktrees/acme/lima", "prompt": "The watcher's results are in ~/worktrees/acme/lima/out/report.csv."}
```
````

- `do: "resume"`: `session` (an omo session id) is required; `name` and `cwd` are shown on the card; `prompt` is added to the message the resumed session gets.
- `do: "start"`: `cwd` and `prompt` are required (the prompt is the new session's task); `tmux` names the tmux session to start it in (default: the one named after `cwd`'s folder, as `omo-sessions start` does).
- `machine` is agent-state's machine name (`mac` for this Mac), as `omo-sessions open` takes it.
- A note with no `herdr` block is a plain reminder. A block that isn't valid JSON, or lacks what its `do` needs, makes a plain reminder whose card says the plan couldn't be read.

### `studio-mcp` (one Studio call)

`studio-mcp <tool> <json arguments>` calls Studio's MCP over HTTP and prints the tool's JSON answer, or exits 1 with the reason on stderr (no key, key refused, Studio didn't answer, the tool's error). It is `studio-prds`' `mcp_call` moved into a command of its own, and `studio-prds` calls it instead. The key: on a Mac, the login Keychain item `boxmarshall-studio-herdr` (now a "Read and drafts" key); elsewhere `$STUDIO_KEY`, else `~/.config/boxmarshall-studio/key` (mode 600). `STUDIO_ORIGIN` overrides the address.

### `studio-reminders` CLI (Bun)

```
studio-reminders due
studio-reminders add --title T (--at "YYYY-MM-DD HH:MM" | --on YYYY-MM-DD | --in <30m | 2h | 1d>)
                     [--repeats daily|weekly|monthly|yearly] [--about <type>:<id>] [--note N]
                     [--resume <session> [--name N] | --start --cwd <dir>] [--cwd <dir>] [--tmux <session>]
                     [--machine M] [--prompt P]
studio-reminders snooze <id> (<30m | 2h | 1d> | tomorrow | --until "YYYY-MM-DD HH:MM")
studio-reminders done <id>
studio-reminders run <id> [--fresh]
```

- `due` prints `{read_at, problem, reminders: [...]}`: the open reminders due now (`list_reminders`, open, `due_by` today, then those whose time has come; an all-day one from the start of its day), each `{id, title, note (without the plan block), plan | null, plan_error, due_on, due_at, due (ms), since (ms), late, repeats, about, studio_url, start_cwd}`, where `since` is when it came due for you: its due time, or the end of a snooze kept here. Studio is asked at most once a minute; the last answer is kept in `~/.local/state/studio-reminders/due.json` and stays, with the problem named, while Studio can't be reached.
- `add` writes the plan block into the note (`create_reminder`, with an idempotency key) and prints `{id, due_on, due_at, studio_url}`. Times are Lagos time, as Studio's are.
- `snooze` moves the due time (`update_reminder`); `tomorrow` is 09:00 the next day. Studio's MCP has no snooze that keeps a series, and moving a repeating reminder's date or time moves its whole series, so a repeating reminder's snooze is kept in `~/.local/state/studio-reminders/snoozed.json` instead, until Studio no longer has it due at that time; it comes back as a new card when the snooze ends. `done` completes it (`complete_reminder`: a repeating one moves to its next date).
- `run` carries out the plan and then completes the reminder: `resume` runs `omo-sessions open <machine> <session> [--fresh] -- <message>`, the message `Your Studio reminder "<title>" is due (<studio_url>).`, then the note and the prompt; `start` runs `omo-sessions open <machine> --start [--tmux <tmux>] --cwd <cwd> -- <prompt and the reminder>`, so a start on another machine goes through `hc exec` and shows in Herdr the way a resume does. A plain reminder (no plan block) starts a session on this machine in `start_cwd`: the folder of the client it is about (or of the PRD's, task's, invoice's or contract's client), found by name, case aside, at the top or one level down of the folders listed in `~/.config/studio-reminders/folders` (one a line, from `~` or absolute; without the file `~/Company/Code` and `~/Projects`), else `~`. Its task is `My Studio reminder "<title>" is due (<studio_url>). It is about ... Help me handle it.`, then the note. `due` gives `start_cwd` for plain reminders only, null for one with a plan or a plan it can't read. It prints `{id, did, next}` (`next`: a repeating reminder's next date). A failure leaves the reminder open and exits 1 with the reason; a session that opened but whose reminder couldn't be ticked off says so.

### `omo-sessions`

- `later <when> [--title T] [--prompt P] [--about <type>:<id>] [--note N] [--stay]`, run by a session itself: it finds its own session (`$PI_SESSION_FILE`, else its pane's `@omo_transcript`), makes a reminder whose plan resumes it on this machine (`studio-reminders add --resume`), and parks it (filed with the reason `later: <title>`; it quits once its turn ends, as a park request always does) unless `--stay`. `<when>` takes what `add` takes (`--in 2h`, `--at ...`, `--on ...`).
- `resume <session> [-- <message>]` and `open <machine> <session> [--fresh] [-- <message>]` pass a first message to the reopened session (a live one is sent it through its request file, which `vim-quit.ts` hands it as typed text); `fresh` adds it after the handoff. `open <machine> --start [--tmux <session>] [--cwd <dir>] -- <task>` starts a session on a task there and shows it. `start` takes a folder written from `~`.

### Priority queue: reminder cards

- The queue's hidden copy runs `studio-reminders due` at most once a minute, and again right after a card's action, and adds a card per due reminder: kind `reminder`, labelled DUE in the blocked colour, counted among those that need you, its key the reminder's id and due time (a snoozed reminder that falls due again is a new card, so it opens the column again).
- The card: DUE, then the plan's tmux session or the reminder's `about` label (the client, PRD or task) and another machine's name in yellow; when it was due (the time of day and how late, as other cards say when they were queued); the title; the note in Markdown; and a line saying what the plan does ("Resumes *export check* on this Mac in ~/worktrees/acme/lima", "Starts a session in ~/code/site: Check staging's status page...").
- A long note shows its first paragraph, cut near 280 characters, with Full note to read the rest.
- Actions: Resume and Fresh (resume plans), Start (start plans, and plain reminders, its tooltip naming the folder), In 1h and Tomorrow (09:00) to snooze it, Done, Studio (opens `studio_url`), and PRD for a reminder about a PRD (`studio-prds prd <id>`, opened in the preview's focus mode as the PRDs panel does). Resume, Fresh and Start run `studio-reminders run`, which shows the session in Herdr and completes the reminder; the card goes once `due` no longer lists it. A failure shows under the card's actions, as a reply that failed to send does.
- Pins, the column opening for a new card and closing when empty work as for every other card.

### Agents: `later` skill and `/sq`

- `.config/omo/skills/later/SKILL.md`, linked as the other local skills are: when to park with a reminder instead of waiting (a watcher, a deploy, a scheduled job, data that needs a day; a PRD with items to check later; a recurring production or staging check), choosing the time, writing the prompt the resumed session will need (where the data lands, what decision to make), making data collection outlive the session, and setting a start reminder for follow-ups no session owns (`studio-reminders add --start`).
- `sq.md`: a session that parks for a later check (`SQ: park`) sets its reminder with `omo-sessions later` first, so it comes back by itself.

## Errors

- Studio can't be reached, or the key is missing or refused: `due` keeps its last answer and names the problem, which the queue shows at the top of the column (as it shows agent-state's); the missing-key problem gives the one-line Keychain command.
- A read-only key: `add`, `snooze`, `done` and `run`'s completion fail with Studio's own message saying the key can't write, and the card shows it.
- A plan that can't be read: a plain card that says so, with Studio to fix it there.
- `run` fails (machine not connected, session file gone, folder missing): the reminder stays open and the card shows the reason; Fresh is offered when a resume fails for anything but a missing transcript.
- `later` outside an omo session: exit 2, saying it needs a session (use `studio-reminders add --start` instead).

## Testing

- `bun test` beside `studio-reminders.d/`: plan parsing (valid, missing fields, broken JSON, no block), the note's plan written and read back, due filtering (timed, all-day, late, not yet), snooze arithmetic in Lagos time across midnight and month ends, argument handling, and `run`'s commands, with `studio-mcp`, `omo-sessions` and `hc` replaced by stand-ins that record what they were asked.
- `studio-prds` after the move: its output unchanged for the current panes.
- Live, with the new key: a reminder made by `omo-sessions later --in 2m` from a scratch session, which parks; its card appears when due, Resume brings the session back with the message and completes the reminder; a start reminder for a scratch folder; a plain reminder snoozed and done; the same resume from a session on another Herdr machine; screenshots of the cards in the netrunner and ash layouts. Test reminders are completed afterwards.
