---
name: box
description: Use when a session on the Mac takes on work expected to run for hours (a ulw-loop, a goal with several verify-and-fix rounds, an overnight watcher or job, a long test matrix, migration or backfill), or when David asks to move a session to the box or bring it back, or when work on the box needs something checked on the Mac. Offers once to move the work to the box and moves only on a yes, with /box; a check on the Mac is a request, never a move.
---

# box

David keeps a second machine for long-running sessions: the box, the machine with a slot limit in agent-state. A session's work moves there as its git branch. `/box` (or `:box` typed in the session) writes a handoff and runs `omo-sessions move`, which commits what isn't committed as "WIP: moved to <machine>", pushes the branch, and waits for a new session on the box to open a workspace on that branch and start from the handoff. This session is then filed in the library and closes. The conversation itself doesn't move: the new session gets the handoff and a pointer to this transcript.

## Offer once

When this session, on the Mac (`uname` is Darwin), takes on work you expect to run for hours, ask David once, before the long part starts, whether to move it to the box:

- a ulw-loop, or a goal with several verify-and-fix rounds
- a watcher or job that runs overnight
- a long test matrix, benchmark, migration or data backfill

Move only on a yes, and don't ask again in this session after a no. Don't offer for short work, a question or a review, or work that needs this Mac: its apps, its browser sign-ins, a device plugged into it, files outside the repository.

## Move

Run `/box`, or `/box <machine>`. Without a machine, the move picks the one the work came from, else the one machine with a slot limit. The work must be in a git repository with an origin remote and a branch checked out. The move refuses:

- a client listed in `~/.config/omo-work/box-deny` (contracts that forbid hosting their code elsewhere): that work stays here
- when agent-state isn't answering, since it can't check for room

When the box is full the move queues: this session keeps working here, and when a slot frees it is asked to run /box again (a parked one moves in the background).

## On the box

A session started by a move has no dependencies installed yet, and binds the Studio tasks the handoff names before changing anything. Work usually finishes there: commit, push, a PR, `owt done`. `/box` from there brings it back to the machine it came from.

## Test on the Mac

A check that needs the Mac (its apps and system extensions, a `sudo` prompt, the browser David is signed into, Xcode or a simulator, launchd) is a request, not a move: never move the session for it, and never use omo's own device relay. Commit first, since the request runs against your pushed commit, then call the `board` tool with action `ask` and `machine: mac`:

- `kind: run` with `command`: a command that prints what you need. Files it writes to `$BOARD_OUT` (screenshots, logs) come back with the result. Prefer printed text (status JSON, logs, a page's text) to screenshots: it is exact and cheaper to read, and screenshots come back at most 1600 px wide.
- `kind: attended` with `command`: for `sudo` or a system dialog. It opens in a window on the Mac that David watches and answers.
- `kind: task` with `prompt`: an agent on the Mac checks something interactively (the app, the signed-in browser) and reports, with screenshots. Its result is the report it sends once the whole check is done, so a long check (builds, `sudo` prompts) stays open while it waits.

Every request needs a `title` (a few words: "Reoclo VPN up on the Mac") and a `description` (what it checks and why, in a sentence or three). Set `within` (minutes, default 30) when it must run soon: the request expires unapproved after that. Write the command in plain text, as you would type it: never base64 or gzip it, and never wrap a script in `echo <encoded> | base64 -d`. David reads every command before approving, and an encoded one is the hardest to approve. A long script is fine as a multi-line command.

David approves each request in Herdr's Requests tab or on Telegram, and can let a session's run requests through for a while. It runs in a throwaway checkout of your commit on the Mac, with the Mac's own `.env` files. Say exactly what to check: that is what David reads before approving. Then keep working or end your turn: the result arrives as a message (`board` action `result` with `wait` blocks for a short run).

## From outside the session

- `omo-sessions move [--to <machine>] <session>` (or Send to box on Herdr's Board): a live session is asked to run /box; a parked one moves at once, on its last handoff.
- `omo-sessions move --cancel <handoff id>` cancels a queued or sent move.
- `curl -s localhost:4747/api/capacity` shows each machine's slots, sessions, pending moves and queue.
