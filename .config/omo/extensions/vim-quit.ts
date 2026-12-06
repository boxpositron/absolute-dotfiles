// :q quits omo, and :sq quits safely, in any case (:Q, :SQ). Enter is caught before the editor submits, where omo
// handles /quit, so :q never fires prompt hooks such as UserPromptSubmit. ctx.shutdown() waits for the agent to go
// idle, so a quit typed mid-turn happens after it. :sq is swapped for /sq and submitted as if typed: a person's
// input resumes a paused session, where a message sent by the extension would be held until someone resumes it.
//
// :sq (or /sq) runs the /sq checklist (.config/omo/prompts/sq.md) as a turn: trackers, logged time, git and
// memory brought up to date, then a handoff that ends in `SQ: done`, `SQ: park <open items>` or `SQ: hold <reason>`.
// Done means the session has nothing of its own left (what waits on the user in Studio or Linear is listed in the
// handoff and doesn't count): in an owt workspace that is committed and merged it runs /owt-done, which stops what still runs
// in the workspace (dev servers, watchers, containers), removes it and ends the session; outside a workspace the
// session just closes. Park means the session has work of its own to come back to: it is filed in the session library
// (`omo-sessions file`) and quits, as is a done in a workspace that can't be finished yet. On hold it stays open.
// `SQ: ready`, from before done and park, still finishes a merged workspace and parks anything else.
//
// :box [machine] (or /box) moves the session's work to another machine (.config/omo/prompts/box.md): it writes a
// handoff and runs `omo-sessions move --self`, which pushes the branch and waits for a session there to start. Its
// verdict is `BOX: moved <machine>` (omo-sessions files this session and asks it to quit), `BOX: queued <machine>`
// (full there, so this session keeps working) or `BOX: hold <reason>`.
//
// `omo-sessions` asks a session to quit (park, nightly idle close), to quit so it can be restarted
// (reboot), to take a task handed over from another session, or to move to another machine (a Board action, or a
// slot freeing for a queued move), by writing requests/<session id>.json in its state folder. A session that starts
// leaves the library, however it was reopened.
import type { ExtensionAPI } from "@code-yeongyu/senpi";
import { Key, matchesKey } from "@earendil-works/pi-tui";
import { execFile } from "node:child_process";
import { type FSWatcher, mkdirSync, readFileSync, rmSync, watch } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const QUIT_COMMANDS = new Set([":q", ":q!", ":qa", ":wq"]);
const STATE = process.env.OMO_SESSIONS_DIR ?? join(homedir(), ".local/state/omo-sessions");
const REQUESTS = join(STATE, "requests");
const OMO_SESSIONS = join(homedir(), ".local/bin/omo-sessions");
const OWT = join(homedir(), ".local/bin/owt");

// A message with `box` asks the session to move to that machine (`omo-sessions move`): run /box there. The text says the
// same in words, for sessions started before this extension knew about moves.
type Request = { action: "quit" | "reboot" | "message"; text?: string; handoff?: string; from?: string; box?: string };

function omoSessions(args: string[]): Promise<void> {
	return new Promise((resolve) => {
		execFile(OMO_SESSIONS, args, { timeout: 20_000 }, () => resolve());
	});
}

// `owt done --check` from the session's folder: "finishable" for a committed, merged workspace, "kept" for a
// workspace that isn't, and nothing outside one.
function owtWorkspace(cwd: string): Promise<"finishable" | "kept" | undefined> {
	return new Promise((resolve) => {
		execFile(OWT, ["done", "--check"], { cwd, timeout: 60_000 }, (error, stdout) => {
			if (!error) resolve("finishable");
			else resolve(stdout.includes("workspace=") ? "kept" : undefined);
		});
	});
}

function lastAssistantText(messages: unknown): string {
	if (!Array.isArray(messages)) return "";
	for (let i = messages.length - 1; i >= 0; i--) {
		const message = messages[i] as { role?: string; content?: unknown };
		if (message?.role !== "assistant") continue;
		if (typeof message.content === "string") return message.content;
		if (Array.isArray(message.content)) {
			return message.content
				.map((part) => (part && typeof part === "object" && "text" in part ? String(part.text) : ""))
				.join("\n");
		}
	}
	return "";
}

type Verdict = { kind: "done" | "park" | "hold" | "ready"; reason: string };
type BoxVerdict = { kind: "moved" | "queued" | "hold"; reason: string };

const lastLine = (text: string) => text.trim().split("\n").at(-1)?.trim() ?? "";

// The checklist's verdict: its last non-empty line, `SQ: done`, `SQ: park <open items>` or `SQ: hold <reason>`.
function verdict(text: string): Verdict | undefined {
	const match = /^`?SQ:\s*(done|park|hold|ready)\b\s*(.*?)`?$/i.exec(lastLine(text));
	return match ? { kind: match[1].toLowerCase() as Verdict["kind"], reason: match[2] } : undefined;
}

// /box's verdict, its last non-empty line: `BOX: moved <machine>`, `BOX: queued <machine> <place>` or `BOX: hold <reason>`.
function boxVerdict(text: string): BoxVerdict | undefined {
	const match = /^`?BOX:\s*(moved|queued|hold)\b\s*(.*?)`?$/i.exec(lastLine(text));
	return match ? { kind: match[1].toLowerCase() as BoxVerdict["kind"], reason: match[2] } : undefined;
}

export default function (pi: ExtensionAPI) {
	let unsubscribe: (() => void) | undefined;
	let watcher: FSWatcher | undefined;
	let safeQuit = false;
	let boxing = false;
	let lastText = "";

	pi.on("session_start", (_event, ctx) => {
		const sid = ctx.sessionManager.getSessionId();

		const takeRequest = () => {
			if (!sid) return;
			const file = join(REQUESTS, `${sid}.json`);
			let request: Request;
			try {
				request = JSON.parse(readFileSync(file, "utf8")) as Request;
			} catch {
				return;
			}
			rmSync(file, { force: true });
			if (request.action === "quit" || request.action === "reboot") {
				ctx.ui.notify(request.action === "reboot" ? "Restarting this session" : "Closing this session (kept in the library)", "info");
				ctx.shutdown();
			} else if (request.action === "message" && request.box) {
				// After the turn under way, if any: the move commits and pushes the work as it is then.
				boxing = true;
				ctx.ui.notify(`Moving this session to ${request.box} once it is idle`, "info");
				pi.sendUserMessage(`/box ${request.box}`, {
					expandPromptTemplates: true,
					...(ctx.isIdle() ? {} : { deliverAs: "followUp" as const }),
				});
			} else if (request.action === "message" && request.text) {
				// A message with no handoff (a Studio reminder falling due, through `omo-sessions resume`) says what it is.
				const framed = request.handoff ? `[Handoff ${request.handoff} from ${request.from ?? "another session"}] ${request.text}` : request.text;
				pi.sendUserMessage(framed, ctx.isIdle() ? undefined : { deliverAs: "followUp" });
				if (request.handoff) void omoSessions(["taken", request.handoff, sid]);
			}
		};

		unsubscribe?.();
		unsubscribe = ctx.ui.onTerminalInput((data) => {
			if (!matchesKey(data, Key.enter)) return undefined;
			const text = ctx.ui.getEditorText().trim().toLowerCase();
			if (QUIT_COMMANDS.has(text)) {
				ctx.ui.setEditorText("");
				ctx.shutdown();
				return { consume: true };
			}
			if (text === ":sq") {
				// The Enter goes on to the editor, which submits /sq; the input handler below marks the safe quit.
				ctx.ui.setEditorText("/sq");
				ctx.ui.notify("Safe quit: syncing this session, then closing it", "info");
				return undefined;
			}
			const box = /^:box(?:\s+(\S+))?$/i.exec(ctx.ui.getEditorText().trim());
			if (box) {
				ctx.ui.setEditorText(box[1] ? `/box ${box[1]}` : "/box");
				ctx.ui.notify(`Moving this session${box[1] ? ` to ${box[1]}` : ""}: handoff, push, then a session there`, "info");
				return undefined;
			}
			return undefined;
		});

		if (!sid) return;
		void omoSessions(["unfile", sid]);
		// A session started to take over a handoff says so once. Removed so sessions it starts don't claim it too.
		const handoff = process.env.OMO_HANDOFF_ID;
		if (handoff) {
			delete process.env.OMO_HANDOFF_ID;
			void omoSessions(["taken", handoff, sid]);
		}
		mkdirSync(REQUESTS, { recursive: true });
		watcher?.close();
		watcher = watch(REQUESTS, (_type, name) => {
			if (name === `${sid}.json`) takeRequest();
		});
		takeRequest();
	});

	pi.on("input", (event) => {
		if (event.source === "interactive" && event.text.trim() === "/sq") safeQuit = true;
		if (event.source === "interactive" && /^\/box(\s|$)/.test(event.text.trim())) boxing = true;
		return { action: "continue" };
	});

	pi.on("agent_end", (event) => {
		lastText = lastAssistantText(event.messages);
	});

	pi.on("agent_settled", async (_event, ctx) => {
		if (boxing && ctx.isIdle()) {
			// A move closes the session itself (omo-sessions files it and writes a quit request), so this only reports.
			boxing = false;
			const result = boxVerdict(lastText);
			if (!result) ctx.ui.notify("The move stopped before it finished; the session stays", "warning");
			else if (result.kind === "moved") ctx.ui.notify(`Moved to ${result.reason}: this session closes`, "info");
			else if (result.kind === "queued") ctx.ui.notify(`Move queued (${result.reason}): this session keeps working until a slot frees`, "info");
			else ctx.ui.notify(`The move is holding: ${result.reason || "see the last message"}`, "warning");
			return;
		}
		if (!safeQuit || !ctx.isIdle()) return;
		safeQuit = false;
		const result = verdict(lastText);
		if (!result) {
			ctx.ui.notify("Safe quit stopped before it finished; the session stays open", "warning");
			return;
		}
		if (result.kind === "hold") {
			ctx.ui.notify(`Safe quit is holding: ${result.reason || "see the last message"}`, "warning");
			return;
		}
		const workspace = await owtWorkspace(ctx.cwd);
		if (result.kind !== "park" && workspace === "finishable") {
			// It stops what runs in the workspace, removes it and closes this window, so the session is not filed.
			ctx.ui.notify("Safe quit is done: cleaning up and finishing this workspace", "info");
			pi.sendUserMessage("/owt-done", { expandPromptTemplates: true });
			return;
		}
		if (result.kind === "done" && workspace === undefined) {
			// Nothing to come back to, so it stays out of the library.
			ctx.ui.notify("Safe quit is done: closing this session", "info");
			ctx.shutdown();
			return;
		}
		if (result.kind === "park") ctx.ui.notify(`Safe quit is parking this session: ${result.reason || "work is left"}`, "info");
		else if (workspace === "kept") ctx.ui.notify("This workspace can't be finished yet, so the session is parked", "info");
		const sid = ctx.sessionManager.getSessionId();
		const file = ctx.sessionManager.getSessionFile();
		if (sid) await omoSessions(["file", sid, "--reason", "sq", "--cwd", ctx.cwd, ...(file ? ["--session-file", file] : [])]);
		ctx.shutdown();
	});

	pi.on("session_shutdown", () => {
		unsubscribe?.();
		unsubscribe = undefined;
		watcher?.close();
		watcher = undefined;
	});
}
