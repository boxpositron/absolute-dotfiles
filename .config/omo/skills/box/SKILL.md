---
name: box
description: Use when a session on the Mac takes on work expected to run for hours (a ulw-loop, a goal with several verify-and-fix rounds, an overnight watcher or job, a long test matrix, migration or backfill), or when David asks to move a session to the box or bring it back. Offers once to move the work to the box and moves only on a yes, with /box.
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

## From outside the session

- `omo-sessions move [--to <machine>] <session>` (or Send to box on Herdr's Board): a live session is asked to run /box; a parked one moves at once, on its last handoff.
- `omo-sessions move --cancel <handoff id>` cancels a queued or sent move.
- `curl -s localhost:4747/api/capacity` shows each machine's slots, sessions, pending moves and queue.
