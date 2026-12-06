---
description: Move this session's work to another machine, where a new session carries on from a handoff and this one closes; a full machine queues it and this session keeps working
argument-hint: "[machine]"
requires-arguments: false
---
Move this session's work to another machine: the one named here, if any: $ARGUMENTS. With none named, `omo-sessions move` picks it: the machine the work came from, or else the one machine with a slot limit. The work travels as its git branch, pushed. A new session on that machine opens a workspace on the branch and starts from the handoff you write here. Do not start new work and do not ask me questions.

1. Running work: stop the background tasks, monitors, child tasks and dev servers this session started. They don't move; the next session starts what it needs.
2. Client work: if `omo-work status` shows a bound task, post the logged time and progress as a dated task comment and run `omo-work posted`. The next session binds the same tasks on the other machine.
3. Handoff: write the handoff the next session starts from, as the block /sq ends with (Ask, For you, Now, Next), plus what it can't see from the branch: commands that were running, state that doesn't travel (local databases, files outside the repository, ignored files other than `.env` files, which go along), and decisions made in this conversation. Leave the git work to the move: it commits what isn't committed as "WIP: moved to <machine>" and pushes the branch.
4. Move: pass the handoff to the move on standard input, adding `--to <machine>` when a machine is named above. Give the command a timeout of at least 240 seconds: it waits up to three minutes for the other machine to start the session.

   ```
   omo-sessions move --self --to <machine> <<'HANDOFF'
   <the handoff>
   HANDOFF
   ```

5. Verdict: end with one last line, from what the move printed:
   - `BOX: moved <machine>` when it moved. This session is filed in the library and closes on its own.
   - `BOX: queued <machine> <place in the queue>` when that machine is full. This session stays and keeps the work; when a slot frees, it is asked to run /box again.
   - `BOX: hold <reason>` when the move refused or failed (no repository, branch or origin, the client's work stays on this machine, agent-state not answering, the other machine couldn't start it). This session stays as it was; say what would let it move.
