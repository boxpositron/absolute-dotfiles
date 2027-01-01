// priority-queue: what needs you, at the top of the netrunner layout's right column (block "queue";
// side-fit folds it or the side panel to a bar when both are open), which opens by itself when something new
// needs you and closes when nothing does. One card
// per omo agent in tmux, on this Mac or another machine:
//   - a question (omo-status's "input"): each question with its options as buttons. A click on an option
//     answers it; with several questions or a multiple choice, the picks go with Send. Comment opens a box whose
//     text goes with the picks as omo's one comment covering everything (a last "Comment:" paragraph, which the
//     board extension hands the question as its comment), or alone as an answer typed out; while the box is open, a
//     click on an option picks it rather than sending it.
//   - a failure ("error"), a finished turn ("done") or a finished step ("partial": tasks still open): the
//     "For you" part of the agent's last reply, the whole reply a click away. Seen clears it
//     (`omo-status ack`) as looking at the pane does; Reply sends the agent its next prompt.
//   - a session agent-state holds blocked (a goal blocked with a reason) that no other card covers.
//   - a Studio reminder that has fallen due (`studio-reminders due`, read once a minute and right after a card's action):
//     its note and what its plan does. Resume, Fresh and Start carry the plan out (`studio-reminders run`, which shows
//     the session in Herdr and ticks the reminder off), and a reminder without a plan has Start too, a session that
//     helps you with it in its client's folder (`start_cwd`); Snooze 1h, Tomorrow and Done change it; Studio opens it there,
//     and PRD the PRD it is about in the preview's focus mode, as the PRDs panel does. A reminder that falls due again
//     (snoozed, or the next date of a repeating one) is a new card.
// Questions, failures and blocks come first, then finished turns, each the longest waiting first, as
// `omo-status next` goes. A card names its tmux session with the session's colour (tmux-session-tint), and when it
// joined the queue: a date and time of day, then how long ago. A card with a question open counts down to when omo stops waiting
// (agent-state's deadlineAt: the agent then goes on without your answer, or, for a required question, leaves what it gates
// undone and stops), and one whose session has a wake-up scheduled counts down to that (resumeAt), as a bar burning down.
// Text is Markdown, and Mermaid fences are drawn by herdr-render into the preview's cache. Go to, or a
// click on a card's top line, shows the pane in Herdr (`omo-status show`). A card you answered (an option, Send
// or Reply) greys out under a spinner, below the rest, until the agent takes the answer: its pane works again,
// or its question closes. agent-state hears of an answer a few seconds after the pane goes back to work, so until it
// has, what the session asked before your answer raises no card of its own (shared "omo.queue.answered": when you
// last answered each session).
//
// Which panes need you is omo-status's own state (shared "omo.list", from the hidden omo-tmux copy), so a
// card goes once you look at its pane, however you got there, and the pane Herdr shows gets none.
// Questions with their options, titles and replies come from agent-state (this Mac's copy, 127.0.0.1:4747, which
// syncs with the central one by itself), matched by omo session id, which names each omo pane's transcript
// (@omo_transcript).
// Answers go through agent-state's
// reply route to the session's board extension: straight from this machine's agent-state when the session listens
// there, else through the board hub, the path Telegram replies take. The extension makes it the answer to an open
// question, else the next prompt, or a steer while it works.
//
// Like jobs-tmux, a hidden copy beside the status bar (props {headless: true}) does the reading, the moment
// omo.list changes and every 5 s, and publishes shared "omo.queue" ({items, problem}); the column only
// draws. The hidden copy shows the column (layout.show) when a card it hasn't shown before arrives, and
// hides it when the queue empties. Cmd+Shift+J and the status bar's queue chip toggle it. Seen adds the
// card to shared "omo.queue.dismissed", so it goes at once, and a new state of that pane comes back.
//
// The pin in a card's header keeps the card in the queue, in a Pinned group below the rest, until you unpin it or
// answer it from here: shared "omo.queue.pinned" keeps the cards as they were when pinned, and the hidden copy adds
// back those its pane no longer has, marked stale. A pinned card never opens the column, and the column doesn't
// close by itself while one is pinned.
import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex, TextView, InputState, Input } from "gpui-base";
import { exec, home, appHome, theme, props, settings, shared, setShared, run, readTextFile, layout, window, openOverlay, notify } from "herdr";
import { INK, GLASS, isHud, isGlass, sheen, spinner, display, frame, fill, caps, button as hudButton, title as hudTitle, TEXT, PERIOD, HEIGHT, INSET } from "./hud.js";

const SEP = "|^|";
const AGENT_STATE = "http://127.0.0.1:4747";
// How long this Mac's agent-state may go without an exchange with the central one before the queue says so: a held
// exchange answers at least every 25 s.
const SYNC_STALE = 60000;
// A reply's states once it left here: taken by the hub, or waiting in agent-state's outbox for the hub to be back.
const SENT = new Set(["sent", "queued"]);
const sentLabel = (status) => (status === "sending" ? "Sending" : status === "queued" ? "Queued" : "Answered");
// The remote servers' Cyberpunk yellow, as in the Agents tree.
const REMOTE = "#fcee0a";
// omo-status's states that need you, and agent-state's blocked sessions. Rank 2 comes first.
const KINDS = {
  input: { label: "NEEDS YOU", tone: "accent", rank: 2 },
  error: { label: "FAILED", tone: "ansi1", rank: 2 },
  blocked: { label: "BLOCKED", tone: "blocked", rank: 2 },
  done: { label: "FINISHED", tone: "done", rank: 1 },
  partial: { label: "STEP DONE", tone: "done", rank: 1 },
  reminder: { label: "DUE", tone: "blocked", rank: 2 },
  move: { label: "MOVE FAILED", tone: "ansi1", rank: 2 },
  stalled: { label: "STALLED", tone: "blocked", rank: 2 },
};
// The queue's order, by kind: what is waiting on you (a question or a block), then failures, stalls, due reminders, and
// last finished turns and steps. rank says what needs you (the pulse, the count, opening the column), not the order.
const ORDER = { input: 0, blocked: 0, error: 1, move: 1, stalled: 2, reminder: 3, done: 4, partial: 4 };
const GENERIC = new Set(["bun", "node", "omo", "zsh", "bash", "fish", "sh", "mosh-client", "ssh"]);
// A reply longer than this is cut: shared values are kept on disk.
const MAX_TEXT = 20000;
// A read that hasn't come back in this long is left behind for a new one.
const STALL = 60000;
const omoStatus = () => `${home()}/.local/bin/omo-status`;
const bun = () => `${home()}/.bun/bin/bun`;
const studioReminders = () => `${home()}/.local/bin/studio-reminders`;
const mono = () => settings().font_family ?? "JetBrains Mono";

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

function ago(ms) {
  const m = Math.floor(ms / 60000);
  if (m < 1) return "now";
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h}h` : `${Math.floor(h / 24)}d`;
}

// Element backgrounds take one colour, so a gradient is drawn as steps between two #rrggbb colours.
function mix(a, b, f) {
  const at = (c, i) => parseInt(c.slice(1 + i * 2, 3 + i * 2), 16);
  return "#" + [0, 1, 2].map((i) => Math.round(at(a, i) + (at(b, i) - at(a, i)) * f).toString(16).padStart(2, "0")).join("");
}
const steps = (a, b, n) => Array.from({ length: n }, (_, i) => div().flex_1().h_full().bg(mix(a, b, i / (n - 1))));

// Text and marks on a solid fill (chips, Send buttons) take the theme's background without its alpha: a
// see-through layout (netrunner's frosted glass) clears that colour, which would leave them invisible.
const solid = (c) => (typeof c === "string" && c.length === 9 ? c.slice(0, 7) : c);

const pad = (n) => String(n).padStart(2, "0");
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const hm = (d) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
// A date and time of day on the 24-hour clock: "27 Nov 14:32". The date is always there, today's too, so a card from a
// session that runs for days says which day, whenever it is drawn.
function stamp(ms) {
  const d = new Date(ms);
  return `${d.getDate()} ${MONTHS[d.getMonth()]} ${hm(d)}`;
}
// The whole of it, for tooltips: "Fri 28 Nov, 14:32:05".
function fullStamp(ms) {
  const d = new Date(ms);
  return `${DAYS[d.getDay()]} ${d.getDate()} ${MONTHS[d.getMonth()]}, ${hm(d)}:${pad(d.getSeconds())}`;
}
// Time left: "4:05", "23:41", "1:02:09".
function clock(ms) {
  const s = Math.ceil(ms / 1000), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60);
  return h ? `${h}:${pad(m)}:${pad(s % 60)}` : `${m}:${pad(s % 60)}`;
}

// What a card's countdown runs to: omo stops waiting on a question and the agent goes on without your answer ("carry")
// or, for a required one, leaves the action it gates undone and ends its turn ("pause"); or a scheduled wake-up ("resume").
const gated = (c) => (c.what ? `"${c.what}"` : "what this decides");
const FUSE = {
  carry: { label: "Carries on in", then: () => "Unanswered, it goes on with its own call.", over: () => "Time's up: it goes on without your answer." },
  pause: {
    label: "Pauses in", then: (c) => `Unanswered, it leaves ${gated(c)} undone and stops.`,
    over: (c) => `Time's up: it stops, leaving ${gated(c)} undone.`,
  },
  resume: { label: "Resumes in", then: () => "A wake-up is scheduled: it picks up by itself.", over: () => "Its wake-up is due: it picks up by itself." },
};
// netrunner's HUD draws the countdown as a row of cells going dark.
const CELLS = 30;

// What a card counts down to, if anything: omo giving up on the soonest of its open questions (from when it was asked),
// else the session's scheduled wake-up (from when the card joined the queue).
function countdownOf(it) {
  const q = (it.questions ?? []).filter((x) => x.deadlineAt).sort((a, b) => a.deadlineAt - b.deadlineAt)[0];
  if (q) return { from: q.askedAt, to: q.deadlineAt, then: q.required ? "pause" : "carry", what: q.header || null };
  return it.resumeAt > it.since ? { from: it.since, to: it.resumeAt, then: "resume", what: null } : null;
}

// Two cards in the queue's order (ORDER): among those waiting on you the one that stops waiting soonest comes first, then
// the longest waiting; finished turns and steps go newest first, and the rest longest standing first.
function byUrgency(a, b) {
  const tier = ORDER[a.kind] - ORDER[b.kind];
  if (tier) return tier;
  if (ORDER[a.kind] === 0) {
    const ta = countdownOf(a)?.to ?? Infinity, tb = countdownOf(b)?.to ?? Infinity;
    if (ta !== tb) return ta - tb;
  }
  return ORDER[a.kind] === 4 ? b.since - a.since : a.since - b.since;
}

// Text cut at a word near n characters, with an ellipsis.
const shorten = (s, n) => (s.length > n ? `${s.slice(0, n - 1).replace(/\s+\S*$/, "")}\u2026` : s);

// A card's button on glass: squared off (a 2 px radius), 28 px tall with 12 px either side, a faint fill under a hairline,
// or its tone's stronger fill for the card's main action (on).
function glassButton(t, id, label, { icon = null, tone = null, on = false } = {}) {
  const c = (tone ?? t.working).slice(0, 7);
  return h_flex().id(id).h(HEIGHT.row).px(12).gap(8).flex_none().items_center().cursor_pointer().rounded(2)
    .bg(on ? c + "33" : "#ffffff0f").border_1().border_color(on ? c + "8c" : GLASS.line).text_color(on ? t.foreground : c)
    .hover((s) => s.bg(on ? c + "4d" : GLASS.hover).text_color(t.foreground))
    .when(Boolean(icon), (el) => el.child(svg(`mods/workspace-chrome/${icon}.svg`).size(12)))
    .child(div().text_size(TEXT.body).font_weight(600).child(label));
}

// omo-status list: pane, session, window, folder, state, since, wake-up, message. Another machine's pane
// and session carry its name in front ("server/%3", "server/work").
function parse(out) {
  const panes = [];
  for (const line of (out ?? "").split("\n")) {
    const [pane, session = "", win = "", path = "", state, since, , ...msg] = line.split(SEP);
    if (!pane || !KINDS[state]) continue;
    const machine = pane.includes("/") ? pane.split("/")[0] : "";
    panes.push({
      pane, machine, state, window: win, msg: msg.join(SEP),
      session: machine && session.startsWith(`${machine}/`) ? session.slice(machine.length + 1) : session,
      project: path.split("/").filter(Boolean).pop() ?? "~", since: Number(since) * 1000 || Date.now(),
    });
  }
  return panes;
}

// omo names a transcript <time>_<session id>.jsonl.
const sidOf = (path) => path.split("/").pop().replace(/\.jsonl$/, "").split("_").pop();

// What a reply says to you: the "For you:" part of omo's handoff block (Ask, For you, Now, Next), else
// its opening paragraphs.
function summaryOf(text) {
  const all = (text ?? "").trim();
  const forYou = all.match(/For you:\s*([\s\S]*?)(?=\s*\bNow:|\n\s*\n|$)/)?.[1]?.trim();
  if (forYou) return forYou;
  let out = "";
  for (const para of all.split(/\n\s*\n/)) {
    if (out && out.length + para.length > 700) break;
    out = out ? `${out}\n\n${para}` : para;
  }
  return out;
}

// A due reminder (studio-reminders due) as a card: named by the tmux session its plan uses, else what it is about.
function reminderItem(r) {
  const p = r.plan;
  return {
    key: `reminder|${r.id}|${r.since}`, kind: "reminder", pane: null, machine: p && p.machine !== "mac" ? p.machine : "",
    session: p?.tmux ?? r.about?.client ?? r.about?.label ?? null, window: null, project: "", since: r.since, msg: r.note,
    sid: null, at: null, name: r.title, reminder: r, looking: false,
  };
}

// A long note's opening: its first paragraph, cut at a word near 280 characters. The card shows the rest on a click.
function opening(note, n = 280) {
  const first = note.trim().split(/\n\s*\n/)[0];
  if (first.length <= n) return first;
  const cut = first.slice(0, n), space = cut.lastIndexOf(" ");
  return `${space > n * 0.7 ? cut.slice(0, space) : cut}\u2026`;
}

// What a reminder's plan does when you press its button, or why it couldn't be read.
function planLine(r) {
  const p = r.plan;
  if (!p) return r.plan_error ? `Its plan couldn't be read: ${r.plan_error}. Fix it in Studio.` : null;
  const on = p.machine === "mac" ? "on this Mac" : `on ${p.machine}`;
  const where = p.cwd ? ` in ${p.cwd.startsWith(`${home()}/`) ? `~${p.cwd.slice(home().length)}` : p.cwd}` : "";
  if (p.do === "resume") return `Resumes ${p.name ? `"${p.name}"` : "its session"} ${on}${where}.`;
  return `Starts a session ${on}${where}: ${p.prompt.length > 160 ? `${p.prompt.slice(0, 159)}\u2026` : p.prompt}`;
}

// The questions open in an agent-state session, each {header?, question, multiSelect?, options, askedAt, deadlineAt?,
// required?} (older collectors leave the last two out).
// Why a card offers no reply: the session neither listens to this machine's agent-state nor is on the board hub.
const offBoard = (it) => `This session on ${it.at} isn't listening here or on the board, so a reply from here can't reach it: answer it in its pane.`;

const questionsOf = (d) => (d.openQuestions ?? []).flatMap((q) =>
  (q.items?.length ? q.items : q.questions.map((question) => ({ question, options: [] })))
    .map((item) => ({ ...item, askedAt: q.askedAt, deadlineAt: q.deadlineAt, required: q.required })));

// The preview's cache key, so a diagram either of them drew is drawn once.
function hash(text) {
  let a = 5381, b = 52711;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    a = ((a << 5) + a + c) >>> 0;
    b = ((b << 5) ^ b ^ c) >>> 0;
  }
  return a.toString(16) + b.toString(16);
}

// Markdown cut at its Mermaid fences: [{type: "md" | "mermaid", text}]. Other fences stay in the prose,
// which TextView draws as code.
function splitMermaid(text) {
  const lines = text.split("\n"), out = [];
  let prose = [];
  const flush = () => { if (prose.join("").trim()) out.push({ type: "md", text: prose.join("\n") }); prose = []; };
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(/^ {0,3}(`{3,}|~{3,})\s*([^\s`]*)/);
    if (!m) { prose.push(lines[i]); continue; }
    const close = new RegExp(`^ {0,3}${m[1][0] === "`" ? "`" : "~"}{${m[1].length},}\\s*$`), body = [];
    let j = i + 1;
    while (j < lines.length && !close.test(lines[j])) body.push(lines[j++]);
    if (m[2].toLowerCase() === "mermaid") {
      flush();
      out.push({ type: "mermaid", text: body.join("\n") });
    } else {
      prose.push(...lines.slice(i, j + 1));
    }
    i = j;
  }
  flush();
  return out;
}

const cacheRoot = () => `${appHome()}/preview-cache`;
const rel = (abs) => abs.slice(appHome().length + 1);
const sh = (cmd, args, timeout) => exec(cmd, args, timeout ? { timeout } : {}).catch(() => ({ code: -1, stdout: "", stderr: "cannot run" }));

// Mermaid drawn by herdr-render (~/.local/bin, through bun) as the preview draws it, once per diagram and
// background: {<code>: {src, dims} | {error}}. A diagram Mermaid can't parse keeps its error.
async function renderMermaid(codes) {
  const bg = String(theme().background ?? "#0a0a14"), out = {}, todo = [];
  for (const code of codes) {
    const key = `mm-${hash(`${bg}\n${code}`)}`, png = `${cacheRoot()}/${key}.png`, json = `${cacheRoot()}/${key}.json`;
    try {
      const d = JSON.parse(await readTextFile(json));
      if (d) { out[code] = d.error ? { error: d.error } : { src: rel(png), dims: { w: d.w, h: d.h } }; continue; }
    } catch {}
    todo.push({ code, key, png, json });
  }
  if (!todo.length) return out;
  const src = `${cacheRoot()}/mm-src`;
  await sh("mkdir", ["-p", src]);
  await Promise.all(todo.map((x) => sh("sh", ["-c", 'printf %s "$2" > "$1"', "_", `${src}/${x.key}.mmd`, x.code])));
  // The first diagram ever installs Mermaid, which takes a minute.
  const r = await sh(`${home()}/.bun/bin/bun`, [`${home()}/.local/bin/herdr-render`, "mermaid", cacheRoot(), bg, ...todo.map((x) => `${src}/${x.key}.mmd`)], 180000);
  let results = null;
  try { results = r.code === 0 ? JSON.parse(r.stdout) : null; } catch {}
  for (const [i, x] of todo.entries()) {
    const d = results?.[i];
    if (!d) { out[x.code] = { error: r.stderr.trim().split("\n").pop() || "herdr-render could not run" }; continue; }
    out[x.code] = d.error ? { error: d.error } : { src: rel(x.png), dims: { w: d.w, h: d.h } };
    sh("sh", ["-c", 'printf %s "$2" > "$1"', "_", x.json, JSON.stringify(d.error ? { error: d.error } : { w: d.w, h: d.h })]);
  }
  sh("rm", ["-rf", src]);
  return out;
}

export default class PriorityQueue extends View {
  init(_props, cx) {
    this.headless = Boolean(props()?.headless);
    if (this.headless) {
      this.sessions = [];
      this.etag = null;
      this.handoffs = [];
      this.handoffEtag = null;
      this.localMachine = null;
      this.moveProblem = null;
      this.problem = null;
      // pane -> {since, sid}: the omo session in it, looked up again when its state changes.
      this.sids = new Map();
      // session id -> what its card shows, read again when the session's lastActivity moves.
      this.details = new Map();
      // Cards that already opened the column (or that you were looking at): they don't open it again.
      this.opened = new Set(JSON.parse(localStorage.getItem("opened") ?? "[]"));
      this.hadItems = false;
      cx.timer.every(5000, (cx) => this.refresh(cx));
      return;
    }
    this.expanded = new Set();
    this.picks = new Map();
    this.status = new Map();
    // card key -> {at, kind, questions, text}: answers sent or on their way, whose cards hold until the agent takes them.
    this.answered = new Map();
    this.replyTo = null;
    // card key -> what its reminder action is doing, while studio-reminders runs.
    this.working = new Map();
    this.width = 440;
    this.diagrams = {};
    this.drawing = new Set();
    this.split = new Map();
    this.input = InputState.new({ placeholder: "Type a reply, Enter sends" });
    this.input.on("submit", (_e, cx) => this.sendTyped(cx));
    // The ages on the cards move on, and a countdown each second while one shows (render sets ticking).
    this.ticks = 0;
    cx.timer.every(1000, (cx) => { if (this.ticking || ++this.ticks % 30 === 0) cx.notify(); });
  }

  // A change while a read runs reads again in the same task: a task started by one that is ending is dropped.
  // No one read can stop the queue: one that fails keeps the cards there were and says why, and one that hasn't
  // come back in a minute (a call that never settles, or a task Herdr dropped) is left behind, its late answer
  // ignored.
  refresh(cx) {
    if (this.busy && Date.now() - this.busy < STALL) { this.again = true; return; }
    const run = (this.run ?? 0) + 1;
    this.run = run;
    cx.spawn(async () => {
      do {
        this.again = false;
        this.busy = Date.now();
        try {
          const queue = await this.read();
          if (this.run !== run) return;
          this.publish(queue);
        } catch (e) {
          if (this.run !== run) return;
          this.problem = `The queue couldn't read what needs you: ${e?.message ?? e}`;
          this.publish(shared("omo.queue")?.items ?? []);
        }
      } while (this.again);
      this.busy = 0;
    });
  }

  publish(queue) {
    const studio = this.due?.problem ? `Studio reminders may be missing: ${this.due.problem}` : null;
    const next = { items: queue, problem: [this.problem, this.syncProblem, this.moveProblem, studio].filter(Boolean).join("\n\n") || null };
    if (JSON.stringify(shared("omo.queue") ?? null) !== JSON.stringify(next)) setShared("omo.queue", next);
    this.steer(queue);
  }

  async read() {
    const w = shared("tmux.where");
    const looking = window()?.active && w?.tmux && w.pane ? (w.on ? `${w.on}/${w.pane}` : w.pane) : null;
    const panes = parse(shared("omo.list")?.out);
    await this.matchSessions(panes);
    await this.readSessions();
    await this.readHandoffs();
    // omo-status sets a pane working the moment its question is answered; agent-state takes a few seconds more to
    // hear it, and holds the session blocked on the question until then. So a block that began before your last
    // answer to the session raises no card, and its questions from before then make no other card a question: the
    // card you answered holds them until the agent takes the answer (release).
    const answeredAt = new Map((shared("omo.queue.answered") ?? []).map((a) => [a.sid, a.at]));
    const bySid = new Map(this.sessions.map((s) => [s.sid, s]));
    const items = [], covered = new Set();
    for (const p of panes) {
      const sid = this.sids.get(p.pane)?.sid, s = sid ? bySid.get(sid) : null;
      if (s) covered.add(s.sid);
      items.push({
        key: `${p.pane}|${p.state}|${p.since}`, kind: p.state, pane: p.pane, machine: p.machine, session: p.session,
        window: p.window, project: p.project, since: p.since, msg: p.msg, sid: s?.sid ?? null, at: s?.machine ?? null,
        name: s?.name ?? null, resumeAt: s?.resumeAt ?? null, looking: p.pane === looking,
      });
    }
    for (const s of this.sessions) {
      if (s.stalled || s.lifecycle !== "blocked" || covered.has(s.sid) || s.lifecycleSince < (answeredAt.get(s.sid) ?? 0)) continue;
      // agent-state can hold a Herdr tab's grouped session ("work~12:1.1"): its window is the same in the session it stands for.
      const target = s.tmux?.replace(/~\d+(?=:|$)/, "") ?? null;
      items.push({
        key: `${s.machine}/${s.sid}|blocked|${s.lifecycleSince}`, kind: "blocked", pane: null, machine: s.machine === "mac" ? "" : s.machine,
        session: target?.split(":")[0] ?? null, window: null, project: s.project ?? "", since: s.lifecycleSince ?? s.lastActivity,
        msg: s.needsDavid ?? "", sid: s.sid, at: s.machine, name: s.name ?? null, tmux: target, host: s.host ?? null,
        resumeAt: s.resumeAt ?? null, looking: false,
      });
    }
    for (const it of items) {
      if (!it.sid) continue;
      const activity = bySid.get(it.sid)?.lastActivity;
      let d = this.details.get(it.sid);
      if (d?.activity !== activity || !d.board) {
        const r = await sh("curl", ["-s", "-m", "5", `${AGENT_STATE}/api/sessions/${encodeURIComponent(it.at)}/${encodeURIComponent(it.sid)}`]);
        try {
          const full = JSON.parse(r.stdout);
          if (full?.sid) {
            // A reply reaches a session listening to this machine's agent-state straight from there (listening), and
            // any other through the board hub, which reaches only the sessions live on it (boardState). One that is
            // neither takes no reply, so its card says so rather than failing on send.
            d = { activity, name: full.name ?? null, questions: questionsOf(full), reply: (full.lastReply?.text ?? "").slice(0, MAX_TEXT),
              board: full.listening === true || full.boardState != null };
            this.details.set(it.sid, d);
          }
        } catch {}
      }
      if (d) {
        const before = answeredAt.get(it.sid) ?? 0;
        const questions = it.kind === "input" ? d.questions : d.questions.filter((q) => !(q.askedAt < before));
        Object.assign(it, { name: d.name ?? it.name, questions, reply: d.reply, summary: summaryOf(d.reply), board: d.board });
      }
      // A question still open is what the card is about, whatever the pane says: omo-status can call a pane done
      // once its turn ends after asking without holding the turn, or a blocked session can be waiting on one.
      if (it.questions?.length) it.kind = "input";
    }
    for (const sid of [...this.details.keys()]) if (!items.some((it) => it.sid === sid)) this.details.delete(sid);
    for (const h of this.handoffs) {
      if (h.to.mode !== "work" || !this.localMachine || h.from?.machine !== this.localMachine
        || Date.now() - h.updatedAt > 24 * 3600000
        || !(h.status === "failed" || (h.status === "cancelled" && h.detail))) continue;
      items.push({
        key: `move|${h.id}|${h.updatedAt}`, kind: "move", move: h, machine: h.to.machine,
        sid: h.from.sid ?? null, at: h.from.machine, name: h.from.name || bySid.get(h.from.sid)?.name || h.from.sid || "Session",
        since: h.updatedAt, msg: h.detail || "The move failed without a reason.", looking: false,
      });
    }
    for (const s of this.sessions) {
      if (!s.stalled) continue;
      const target = s.tmux?.replace(/~\d+(?=:|$)/, "") ?? null;
      items.push({
        key: `${s.machine}/${s.sid}|stalled|${s.stalled.reason}|${s.stalled.since}`, kind: "stalled", stalled: s.stalled,
        machine: s.machine, at: s.machine, sid: s.sid, name: s.name || s.project || "omo session",
        session: target?.split(":")[0] ?? null, tmux: target, host: s.host ?? null,
        since: s.stalled.since, looking: false,
      });
    }
    items.push(...(await this.readReminders()));
    const dismissed = new Set(shared("omo.queue.dismissed") ?? []);
    const shown = items.filter((it) => !dismissed.has(it.key)).sort(byUrgency);
    // The pane Herdr shows is in front of you: it gets no card, and won't open the column later.
    for (const it of shown) if (it.looking) this.opened.add(it.key);
    const live = shown.filter((it) => !it.looking), keys = new Set(live.map((it) => it.key));
    const pins = shared("omo.queue.pinned") ?? [], pinned = new Set(pins.map((p) => p.key));
    return [...live.map((it) => (pinned.has(it.key) ? { ...it, pinned: true } : it)),
      ...pins.filter((p) => !keys.has(p.key)).map((p) => ({ ...p, pinned: true, stale: true }))];
  }

  // Studio's reminders that have fallen due: studio-reminders due once a minute, and at once after a card's action
  // (shared "omo.queue.reminders.changed"). One that can't run keeps the cards there were, and the column says why.
  async readReminders() {
    const nudged = shared("omo.queue.reminders.changed") ?? 0;
    if (!this.due || Date.now() - this.dueAt >= 60000 || nudged > this.dueAt) {
      this.dueAt = Date.now();
      const r = await sh(bun(), [studioReminders(), "due"], 30000);
      try {
        this.due = JSON.parse(r.stdout);
      } catch {
        this.due = { reminders: this.due?.reminders ?? [], problem: r.stderr.trim() || "studio-reminders didn't run" };
      }
    }
    return (this.due.reminders ?? []).map(reminderItem);
  }

  // The omo session id in each queued pane, from its transcript's name: one tmux listing per machine.
  async matchSessions(panes) {
    const want = panes.filter((p) => this.sids.get(p.pane)?.since !== p.since);
    for (const machine of new Set(want.map((p) => p.machine))) {
      const args = ["-u", "list-panes", "-a", "-F", `#{pane_id}${SEP}#{@omo_transcript}`];
      const r = await exec(machine ? "tmux" : "/opt/homebrew/bin/tmux", args, machine ? { on: machine, timeout: 10000 } : {}).catch(() => null);
      if (r?.code !== 0) continue;
      const found = new Map();
      for (const line of r.stdout.split("\n")) {
        const [id, transcript] = line.split(SEP);
        if (id && transcript) found.set(machine ? `${machine}/${id}` : id, sidOf(transcript));
      }
      for (const p of want) if (p.machine === machine) this.sids.set(p.pane, { since: p.since, sid: found.get(p.pane) ?? null });
    }
    for (const pane of [...this.sids.keys()]) if (!panes.some((p) => p.pane === pane)) this.sids.delete(pane);
  }

  // Live sessions, compact (no transcripts). curl rather than fetch: the ETag is how agent-state says
  // "unchanged" (a 304 with no body), and fetch doesn't expose headers.
  async readSessions() {
    try {
      const args = ["-s", "-m", "5", "-D", "/dev/stderr", `${AGENT_STATE}/api/sessions?alive=1&compact=1`];
      if (this.etag) args.unshift("-H", `If-None-Match: ${this.etag}`);
      const r = await exec("curl", args);
      const status = Number(r.stderr.match(/^HTTP\/[\d.]+ (\d{3})/m)?.[1] ?? 0);
      if (r.code !== 0 || !status) throw new Error("agent-state didn't answer, so questions and replies are missing. Is it running on this Mac (com.agent-state.server)?");
      if (status === 200) {
        this.sessions = JSON.parse(r.stdout);
        this.etag = r.stderr.match(/^etag:\s*(\S+)/im)?.[1] ?? null;
      } else if (status !== 304) {
        throw new Error(`agent-state answered ${status}, so questions and replies are missing.`);
      }
      this.problem = null;
    } catch (e) {
      this.problem = `${e?.message ?? e}`;
    }
    // Cards from other machines are only as fresh as this Mac's copy's last exchange with the central one.
    const health = await exec("curl", ["-fsS", "-m", "3", `${AGENT_STATE}/healthz`]).catch(() => null);
    let sync = null;
    try { sync = JSON.parse(health?.stdout ?? "").sync ?? null; } catch {}
    const silent = sync?.at ? Date.now() - sync.at : 0;
    this.syncProblem = sync && (!sync.at || silent > SYNC_STALE)
      ? `Cards from other machines may be out of date: this Mac's agent-state ${sync.at ? `last heard from the hub ${ago(silent)} ago` : "hasn't reached the hub yet"}${sync.error ? ` (${sync.error})` : ""}.`
      : null;
  }

  async readHandoffs() {
    try {
      if (!this.localMachine) {
        const host = await exec("hostname", []);
        const state = await exec("curl", ["-fsS", "-m", "5", `${AGENT_STATE}/api/state`]);
        if (host.code !== 0 || state.code !== 0) throw new Error("Couldn't identify this computer in agent-state.");
        this.localMachine = JSON.parse(state.stdout).machines.find((m) => m.host === host.stdout.trim())?.name ?? null;
        if (!this.localMachine) throw new Error("This computer hasn't reported to agent-state yet.");
      }
      const args = ["-s", "-m", "5", "-D", "/dev/stderr", `${AGENT_STATE}/api/handoffs?limit=200`];
      if (this.handoffEtag) args.unshift("-H", `If-None-Match: ${this.handoffEtag}`);
      const r = await exec("curl", args);
      const status = Number(r.stderr.match(/^HTTP\/[\d.]+ (\d{3})/m)?.[1] ?? 0);
      if (r.code !== 0 || (status !== 200 && status !== 304)) throw new Error(`Couldn't read moves (${status || r.code}).`);
      if (status === 200) {
        this.handoffs = JSON.parse(r.stdout);
        this.handoffEtag = r.stderr.match(/^etag:\s*(\S+)/im)?.[1] ?? null;
      }
      this.moveProblem = null;
    } catch (e) {
      this.moveProblem = `Move failures may be missing: ${e?.message ?? e}`;
    }
  }

  // Shows the column for a card it hasn't shown before; hides it when the last card goes.
  steer(items) {
    const block = find(layout(), "queue");
    const fresh = items.filter((it) => !it.pinned && !this.opened.has(it.key));
    for (const it of fresh) this.opened.add(it.key);
    this.opened = new Set([...this.opened].slice(-300));
    localStorage.setItem("opened", JSON.stringify([...this.opened]));
    if (block && fresh.length && block.hidden) run("layout.show", { id: "queue" });
    else if (block && !items.length && this.hadItems && !block.hidden) run("layout.hide", { id: "queue" });
    this.hadItems = items.length > 0;
  }

  // Markdown in parts, kept per text: splitting a long reply on every draw would cost.
  parts(text) {
    let segs = this.split.get(text);
    if (!segs) {
      if (this.split.size > 60) this.split.clear();
      segs = splitMermaid(text);
      this.split.set(text, segs);
    }
    return segs;
  }

  wantDiagrams(items, cx) {
    const codes = new Set();
    for (const it of items) {
      for (const text of [it.reply, it.msg, ...(it.questions ?? []).map((q) => q.question)]) {
        for (const s of this.parts(text ?? "")) if (s.type === "mermaid") codes.add(s.text);
      }
    }
    const todo = [...codes].filter((c) => !(c in this.diagrams) && !this.drawing.has(c));
    if (!todo.length) return;
    for (const c of todo) this.drawing.add(c);
    cx.spawn(async (cx) => {
      Object.assign(this.diagrams, await renderMermaid(todo));
      for (const c of todo) this.drawing.delete(c);
      cx.notify();
    });
  }

  goTo(it, cx) {
    cx.spawn(async (cx) => {
      const args = it.pane ? ["show", it.pane, "exact"] : ["open", it.tmux, it.host ?? ""];
      const r = await exec(omoStatus(), args).catch((e) => ({ code: -1, stderr: String(e?.message ?? e) }));
      if (r.code !== 0) {
        this.status.set(it.key, r.stderr.trim() || `omo-status ${args[0]} failed`);
        cx.notify();
      }
    });
  }

  seen(it, cx) {
    setShared("omo.queue.dismissed", [...(shared("omo.queue.dismissed") ?? []), it.key].slice(-200));
    if (it.pane) cx.spawn(async () => { await exec(omoStatus(), ["ack", it.pane]).catch(() => null); });
  }

  reply(it, text, cx) {
    if (!it.sid || !it.at || !text.trim()) return;
    // A second click while the answer is on its way, or once it went, would send it twice.
    if (this.answered.has(it.key)) return;
    const answer = { sid: it.sid, at: Date.now() };
    this.answered.set(it.key, { at: answer.at, kind: it.kind, questions: it.questions?.length ?? 0, text: text.trim() });
    setShared("omo.queue.answered", [...(shared("omo.queue.answered") ?? []), answer].slice(-100));
    this.status.set(it.key, "sending");
    cx.notify();
    cx.spawn(async (cx) => {
      const url = `${AGENT_STATE}/api/sessions/${encodeURIComponent(it.at)}/${encodeURIComponent(it.sid)}/reply`;
      const r = await exec("curl", ["-s", "-m", "15", "-X", "POST", "-H", "content-type: application/json", "-H", "x-agent-state-intent: reply",
        "--data-binary", JSON.stringify({ text: text.trim() }), url]).catch((e) => ({ code: -1, stdout: "", stderr: String(e?.message ?? e) }));
      let res = null;
      try { res = JSON.parse(r.stdout); } catch {}
      // queued: the hub is out of reach, and this Mac's agent-state sends the answer once it is back.
      this.status.set(it.key, res?.ok ? (res.queued ? "queued" : "sent") : res?.error ?? (r.stderr.trim() || "agent-state didn't answer"));
      // An answer is the card handled, so its pin goes.
      if (res?.ok) this.unpin(it.key);
      else {
        this.answered.delete(it.key);
        setShared("omo.queue.answered", (shared("omo.queue.answered") ?? []).filter((a) => a.sid !== answer.sid || a.at !== answer.at));
      }
      cx.notify();
    });
  }

  // An answer the agent took lets its card go: the card left the queue (its pane works again), or its question
  // closed (the session's board extension answered it, and agent-state heard) and the card fell back to what its
  // pane says. A Seen rather than waiting, as that pane state was there before the answer.
  release(items, cx) {
    for (const key of [...this.answered.keys()]) {
      if (!items.some((it) => it.key === key)) { this.answered.delete(key); this.status.delete(key); }
    }
    for (const it of items) {
      const sent = this.answered.get(it.key);
      if (!sent || sent.taken || !SENT.has(this.status.get(it.key))) continue;
      if (it.kind === sent.kind && !(sent.questions && !it.questions?.length)) continue;
      sent.taken = true;
      cx.spawn(async () => this.seen({ ...it, pane: null }, cx));
    }
  }

  openReply(it, cx) {
    this.replyTo = this.replyTo === it.key ? null : it.key;
    this.input.set_value("");
    if (this.replyTo) this.input.focus();
    cx.notify();
  }

  // The box's text, with the card's picks when it has any: the picks first, the text as a comment on them.
  sendTyped(cx) {
    const it = (shared("omo.queue")?.items ?? []).find((x) => x.key === this.replyTo);
    const text = this.input.value().trim(), picks = it ? this.answerOf(it) : "";
    if (!it || !(text || picks)) return;
    this.reply(it, picks && text ? `${picks}\n\nComment: ${text}` : picks || text, cx);
    this.input.set_value("");
    this.replyTo = null;
  }

  // A pin keeps the card as it is now, whatever its pane does next.
  togglePin(it) {
    const pins = shared("omo.queue.pinned") ?? [];
    if (pins.some((p) => p.key === it.key)) return this.unpin(it.key);
    const card = { ...it };
    delete card.looking; delete card.pinned; delete card.stale;
    setShared("omo.queue.pinned", [...pins, card].slice(-30));
  }

  unpin(key) {
    const pins = shared("omo.queue.pinned") ?? [];
    if (pins.some((p) => p.key === key)) setShared("omo.queue.pinned", pins.filter((p) => p.key !== key));
  }

  pick(it, qi, label, multi, cx) {
    const picks = { ...(this.picks.get(it.key) ?? {}) };
    const now = picks[qi] ?? [];
    picks[qi] = multi ? (now.includes(label) ? now.filter((x) => x !== label) : [...now, label]) : now[0] === label ? [] : [label];
    this.picks.set(it.key, picks);
    cx.notify();
  }

  // The picks as one answer: the labels, and with several questions each one's header or question first.
  answerOf(it) {
    const qs = it.questions ?? [], picks = this.picks.get(it.key) ?? {};
    if (qs.length === 1) return (picks[0] ?? []).join(", ");
    return qs.map((q, i) => (picks[i]?.length ? `${q.header || q.question}: ${picks[i].join(", ")}` : null)).filter(Boolean).join("\n");
  }

  // tone: the prose's colour (a card's note goes quieter than its title off the HUD), else the view's own.
  markdown(t, id, text, tone = null) {
    const md = (key, s) => { const v = TextView.markdown(key, s).selectable().w_full().text_size(TEXT.body); return tone ? v.text_color(tone) : v; };
    const segs = this.parts(text ?? "");
    if (segs.length === 1 && segs[0].type === "md") return md(id, segs[0].text);
    return v_flex().w_full().gap(8).children(segs.map((s, i) => (s.type === "md" ? md(`${id}:${i}`, s.text) : this.diagram(t, `${id}:${i}`, s.text))));
  }

  // A Mermaid picture, never wider than the card; its source and Mermaid's error when it can't be drawn.
  diagram(t, id, code) {
    const d = this.diagrams[code];
    if (d?.src) {
      const f = Math.min(1, Math.max(120, this.width - 64) / d.dims.w);
      return h_flex().id(id).w_full().justify_center().child(div().overflow_hidden().child(image(d.src).w(d.dims.w * f).h(d.dims.h * f)));
    }
    if (d?.error) {
      return v_flex().id(id).w_full().gap(4)
        .child(TextView.markdown(`${id}:src`, "```\n" + code + "\n```").w_full().text_size(TEXT.small))
        .child(div().text_size(TEXT.meta).text_color(t.dim).child(`Mermaid couldn't draw this: ${d.error}`));
    }
    return div().id(id).py(6).font_family(mono()).text_size(TEXT.meta).text_color(t.dim).child("DRAWING DIAGRAM\u2026");
  }

  question(t, it, q, qi, count) {
    const chosen = this.picks.get(it.key)?.[qi] ?? [];
    const known = Boolean(it.sid && it.at) && it.board !== false, can = known && !this.answered.has(it.key);
    // One question with one answer sends on a click, unless the comment box is open to go with it.
    const now = count === 1 && !q.multiSelect && this.replyTo !== it.key;
    return v_flex().gap(6)
      .when(Boolean(q.header), (el) => el.child(this.hud ? caps(q.header, TEXT.small, 700).text_color(t.dim)
        : div().font_family(mono()).text_size(TEXT.caption).font_bold().text_color(t.dim).child(q.header.toUpperCase())))
      .child(this.markdown(t, `q-${it.key}-${qi}`, q.question))
      .children((q.options ?? []).map((o, oi) => {
        const on = chosen.includes(o.label);
        return v_flex().id(`opt-${it.key}-${qi}-${oi}`).px(10).py(6).gap(2)
          .when(!this.hud, (el) => el.border_1().border_color(on ? t.accent : t.border).bg(on ? t.accent + "1f" : t.background).when(isGlass(), (e) => e.rounded(2)))
          .when(this.hud, (el) => el.relative().children(frame(6, { bg: on ? t.accent + "1f" : t.accent + "08", line: on ? t.accent : t.accent + "4d" })))
          .when(can, (el) => el.cursor_pointer().hover((s) => (this.hud ? s.bg(t.accent + "0d") : s.border_color(t.accent + "b3").bg(t.accent + "14")))
            .on_click((_e, cx) => {
              if (!now) return this.pick(it, qi, o.label, q.multiSelect, cx);
              // The option stays marked on the answered card.
              this.picks.set(it.key, { [qi]: [o.label] });
              this.reply(it, o.label, cx);
            }))
          .when(!known, (el) => el.tooltip(it.board === false ? offBoard(it) : "agent-state doesn't know this session: answer it in its pane"))
          .child(h_flex().gap(8).items_center()
            .when(!now, (el) => el.child(div().size(10).flex_none().rounded(this.hud ? 0 : q.multiSelect ? 2 : 5).border(1.5).border_color(on ? t.accent : t.dim).when(on, (e) => e.bg(t.accent))))
            .child(div().text_size(TEXT.body).font_semibold().text_color(t.foreground).child(o.label)))
          .when(Boolean(o.description), (el) => el.child(div().text_size(TEXT.small).line_height(1.4).text_color(t.muted).child(o.description)));
      }));
  }

  body(t, it) {
    // Off the HUD the target, the stall's reason and a step's or failure's message sit under the title (description).
    if (it.kind === "move") return v_flex().gap(8)
      .when(this.hud, (el) => el.child(div().text_size(TEXT.small).text_color(t.muted).child(`Target: ${it.move.to.machine}`)))
      .child(this.markdown(t, `move-${it.key}`, it.msg, this.hud ? null : t.muted));
    if (it.kind === "stalled") {
      if (!this.hud) return null;
      const minutes = Math.max(0, Math.floor((Date.now() - it.stalled.since) / 60000));
      const reason = it.stalled.reason === "blocked" ? `Blocked on a question for ${minutes} min`
        : `Silent for ${(minutes / 60).toFixed(1)} h with work open`;
      return v_flex().gap(4)
        .child(div().text_size(TEXT.body).font_semibold().text_color(t.blocked).child(`Stalled on ${it.machine}`))
        .child(div().text_size(TEXT.body).line_height(1.4).text_color(t.foreground).child(reason));
    }
    if (it.kind === "reminder") return this.reminderBody(t, it);
    if (it.kind === "input" || (it.kind === "blocked" && it.questions?.length)) {
      const qs = it.questions?.length ? it.questions : [{ question: it.msg.replace(/^Needs your input:\s*/, "") || "It's waiting for you.", options: [] }];
      const answer = this.answerOf(it);
      return v_flex().gap(16)
        .children(qs.map((q, i) => this.question(t, it, q, i, qs.length)))
        .when(Boolean(answer) && (qs.length > 1 || qs[0].multiSelect) && !this.answered.has(it.key) && this.replyTo !== it.key, (el) => el.child(h_flex()
          .child((this.hud ? hudButton(t, `picks-${it.key}`, "Send answer", { on: true, h: HEIGHT.control })
            : isGlass() ? glassButton(t, `picks-${it.key}`, "Send answer", { icon: "check", on: true })
            : div().id(`picks-${it.key}`).px(10).h(HEIGHT.control).flex().items_center().bg(t.accent).text_color(solid(t.background))
              .font_family(mono()).text_size(TEXT.meta).font_bold().cursor_pointer().hover((s) => s.opacity(0.85)).child("SEND ANSWER"))
            .tooltip(answer).on_click((_e, cx) => this.reply(it, answer, cx)))));
    }
    if (it.kind === "blocked") return this.markdown(t, `b-${it.key}`, it.msg || "Blocked.", this.hud ? null : t.muted);
    const summary = it.summary || it.msg;
    const more = Boolean(it.reply) && it.reply.trim() !== summary.trim();
    const open = this.expanded.has(it.key);
    return v_flex().gap(8)
      .when(this.hud && (it.kind === "partial" || it.kind === "error"), (el) => el.child(div().font_family(mono()).text_size(TEXT.meta).line_height(1.4).text_color(it.kind === "error" ? t.ansi1 : t.dim).child(it.msg)))
      .when(Boolean(summary), (el) => el.child(this.markdown(t, `${open ? "r" : "s"}-${it.key}`, open ? it.reply : summary, this.hud ? null : t.muted)))
      .when(more, (el) => el.child(this.moreLink(t, it, open, "FULL REPLY", "SUMMARY ONLY")));
  }

  // The link between a card's short note and its whole one: the HUD's mono capitals, else "Show full note".
  moreLink(t, it, open, more, less) {
    return div().id(`more-${it.key}`).cursor_pointer().text_color(t.working).hover((s) => s.text_color(t.foreground))
      .when(this.hud, (el) => el.font_family(mono()).text_size(TEXT.meta).font_bold())
      .when(!this.hud, (el) => el.text_size(TEXT.small).font_semibold())
      .on_click((_e, cx) => { open ? this.expanded.delete(it.key) : this.expanded.add(it.key); cx.notify(); })
      .child(this.hud ? (open ? `\u25b4 ${less}` : `\u25be ${more}`) : open ? "Show less \u25b4" : "Show full note \u25be");
  }

  // A card's lesser action off the HUD (a snooze, a link out): a quiet chip of its icon and label. The HUD keeps buttons.
  chip(t, id, label, icon, tip, onClick) {
    if (this.hud) return this.button(t, id, label, icon, tip, onClick);
    return h_flex().id(id).h(HEIGHT.small).px(6).gap(5).flex_none().items_center().rounded(2).cursor_pointer()
      .text_size(TEXT.small).text_color(t.dim).hover((s) => s.bg(isGlass() ? GLASS.hover : t.hover).text_color(t.foreground))
      .tooltip(tip).on_click((_e, cx) => onClick(cx))
      .child(svg(`mods/workspace-chrome/${icon}.svg`).size(12))
      .child(label);
  }

  // A card's button: the HUD's, glass's squared one (glassButton, a stronger fill for the card's main action, on), or a
  // plain one.
  button(t, id, label, icon, tip, onClick, tone, on = false) {
    if (this.hud) return hudButton(t, id, label, { tone, icon: svg(`mods/workspace-chrome/${icon}.svg`).size(12).relative() })
      .tooltip(tip).on_click((_e, cx) => onClick(cx));
    if (isGlass()) return glassButton(t, id, label, { icon, tone, on }).tooltip(tip).on_click((_e, cx) => onClick(cx));
    return h_flex().id(id).px(8).h(HEIGHT.control).gap(6).flex_none().items_center().border_1().border_color(t.border).bg(t.background)
      .font_family(mono()).text_size(TEXT.meta).font_bold().text_color(tone ?? t.muted).cursor_pointer()
      .hover((s) => s.bg(t.hover).text_color(t.foreground)).tooltip(tip).on_click((_e, cx) => onClick(cx))
      .child(svg(`mods/workspace-chrome/${icon}.svg`).size(12))
      .child(label.toUpperCase());
  }

  // A due reminder: its note (a long one's opening, the rest a click away), and what its plan does or why it couldn't
  // be read.
  reminderBody(t, it) {
    // Off the HUD the opening is about three lines, under a title and the reminder's due line.
    const r = it.reminder, line = planLine(r), short = r.note ? opening(r.note, this.hud ? 280 : 180) : "";
    const open = this.expanded.has(it.key), more = Boolean(r.note) && short !== r.note.trim();
    return v_flex().gap(8)
      .when(Boolean(r.note), (el) => el.child(this.markdown(t, `${open ? "n" : "o"}-${it.key}`, open ? r.note : short, this.hud ? null : t.muted)))
      .when(more, (el) => el.child(this.moreLink(t, it, open, "FULL NOTE", "LESS")))
      .when(Boolean(line) && this.hud, (el) => el.child(div().font_family(mono()).text_size(TEXT.meta).line_height(1.4)
        .text_color(r.plan ? t.working : t.blocked).child(line)));
  }

  // A reminder card's buttons: its plan's (Resume and Fresh, or Start; Start for one without a plan), the snoozes and
  // Done, then Studio and the PRD. Off the HUD the plan's and Done are buttons and the rest a row of quiet chips under them.
  reminderActions(t, it) {
    const r = it.reminder, p = r.plan, busy = this.working.get(it.key), st = this.status.get(it.key);
    const act = (args, doing) => (cx) => this.remind(it, args, doing, cx);
    const folder = r.start_cwd && (r.start_cwd === home() ? "~" : r.start_cwd.startsWith(`${home()}/`) ? `~${r.start_cwd.slice(home().length)}` : r.start_cwd);
    const start = [
      p?.do === "resume" && this.button(t, `rs-${it.key}`, "Resume", "terminal", "Reopen the session, told why it's back, and tick the reminder off", act(["run", r.id], "Resuming"), null, true),
      p?.do === "resume" && this.button(t, `rf-${it.key}`, "Fresh", "plus", "Start a new session from that session's handoff, and tick the reminder off", act(["run", r.id, "--fresh"], "Starting fresh")),
      p?.do === "start" && this.button(t, `rt-${it.key}`, "Start", "terminal", "Start a session on its task, and tick the reminder off", act(["run", r.id], "Starting"), null, true),
      Boolean(folder) && this.button(t, `rt-${it.key}`, "Start", "terminal", `Start a session in ${folder} that helps you with it, and tick the reminder off`, act(["run", r.id], "Starting"), null, true),
    ].filter(Boolean);
    const snoozes = [
      this.chip(t, `rh-${it.key}`, "In 1h", "clock", "Snooze it: it comes back in an hour", act(["snooze", r.id, "1h"], "Snoozing")),
      this.chip(t, `rm-${it.key}`, "Tomorrow", "clock", "Snooze it: it comes back at 09:00 tomorrow (Lagos time)", act(["snooze", r.id, "tomorrow"], "Snoozing")),
    ];
    const done = this.button(t, `rd-${it.key}`, "Done", "check", r.repeats === "none" ? "Tick it off in Studio" : "Tick it off: it moves to its next date", act(["done", r.id], "Ticking it off"), t.done);
    const links = [
      r.about?.type === "prd" && this.chip(t, `rp-${it.key}`, "PRD", "file-text", `Read the PRD: ${r.about.label ?? ""}`, (cx) => this.readPrd(it, cx)),
      this.chip(t, `ro-${it.key}`, "Studio", "monitor", "Open the reminder in Studio", () => exec("open", [r.studio_url]).catch(() => null)),
    ].filter(Boolean);
    const row = () => h_flex().flex_wrap().gap(6).items_center();
    return v_flex().gap(this.hud ? 6 : 8).pt(2)
      .when(this.hud, (el) => el.child(row().children([...start, ...snoozes, done, ...links])))
      .when(!this.hud, (el) => el.child(row().children([...start, done]))
        .child(h_flex().items_center().gap(2).mx(-6).children(snoozes).child(div().flex_1()).children(links)))
      .when(Boolean(busy), (el) => el.child(h_flex().gap(6).items_center().font_family(mono()).text_size(TEXT.meta).font_bold().text_color(t.working)
        .child((this.hud || isGlass()) ? spinner(t.working, 12, PERIOD.quick) : svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().text_color(t.working).spin(PERIOD.quick))
        .child(`${busy.toUpperCase()}\u2026`)))
      .when(Boolean(st) && !busy, (el) => el.child(div().text_size(TEXT.small).line_height(1.4).text_color(t.ansi1).child(st)));
  }

  // A reminder card's action: studio-reminders <args>. Once it is done the card goes at once (Seen: keyed on when the
  // reminder came due, so one that falls due again is a new card), and the hidden copy reads the due reminders again.
  remind(it, args, doing, cx) {
    if (this.working.has(it.key)) return;
    this.working.set(it.key, doing);
    this.status.delete(it.key);
    cx.notify();
    cx.spawn(async (cx) => {
      const r = await exec(bun(), [studioReminders(), ...args], { timeout: 90000 }).catch((e) => ({ code: -1, stdout: "", stderr: String(e?.message ?? e) }));
      this.working.delete(it.key);
      if (r.code === 0) {
        this.unpin(it.key);
        this.seen(it, cx);
        setShared("omo.queue.reminders.changed", Date.now());
      } else {
        this.status.set(it.key, r.stderr.trim().replace(/^studio-reminders: /, "") || `studio-reminders ${args[0]} failed (${r.code})`);
      }
      cx.notify();
    });
  }

  // The PRD a reminder is about, as the PRDs panel shows it: fetched now from Studio, in the preview's focus mode.
  readPrd(it, cx) {
    if (this.working.has(it.key)) return;
    this.working.set(it.key, "Reading the PRD");
    cx.notify();
    cx.spawn(async (cx) => {
      const r = await exec(`${home()}/.local/bin/studio-prds`, ["prd", it.reminder.about.id], { timeout: 30000 }).catch((e) => ({ code: -1, stdout: "", stderr: String(e?.message ?? e) }));
      this.working.delete(it.key);
      const file = r.code === 0 ? r.stdout.trim() : "";
      if (file) openOverlay({ mod: "preview", kind: "dialog", frame: "none", width: 0.94, height: 0.92, props: { file, zen: true } });
      else this.status.set(it.key, r.stderr.trim() || `studio-prds prd failed (${r.code})`);
      cx.notify();
    });
  }

  actions(t, it) {
    if (it.kind === "move" || it.kind === "stalled") return this.moveActions(t, it);
    if (it.kind === "reminder") return this.reminderActions(t, it);
    const st = this.status.get(it.key), held = this.answered.has(it.key);
    const canReply = Boolean(it.sid && it.at) && it.board !== false && !held;
    const options = Boolean(it.questions?.some((q) => q.options?.length));
    return h_flex().gap(6).items_center().pt(2)
      .when(Boolean(it.pane || it.tmux), (el) => el.child(this.button(t, `go-${it.key}`, "Go to", "terminal", "Show this pane in Herdr", (cx) => this.goTo(it, cx))))
      .when(it.kind !== "input" && !held && !it.stale, (el) => el.child(this.button(t, `seen-${it.key}`, "Seen", "check",
        it.pane ? "Clear it, as looking at the pane would" : "Hide it until it changes", (cx) => this.seen(it, cx), t.done)))
      .when(canReply, (el) => el.child(this.button(t, `reply-${it.key}`, options ? "Comment" : "Reply", "square-pen",
        options ? "Add a comment to your picks, or type your own answer"
          : it.kind === "input" ? "Type your own answer" : "Send it a message: the next prompt, or a steer while it works", (cx) => this.openReply(it, cx))))
      .when(Boolean(it.sid) && it.board === false && !st, (el) => el.child(div().min_w(0).truncate().font_family(mono()).text_size(TEXT.meta)
        .text_color(t.dim).tooltip(offBoard(it)).child("Answer it in its pane")))
      .child(div().flex_1())
      .when(Boolean(st) && !held, (el) => el.child(div().min_w(0).truncate().font_family(mono()).text_size(TEXT.meta)
        .text_color(t.ansi1).tooltip(st).child(st)));
  }

  moveActions(t, it) {
    const busy = this.working.get(it.key), held = this.answered.has(it.key), st = this.status.get(it.key);
    return v_flex().gap(6).pt(2)
      .when(!busy, (el) => el.child(h_flex().flex_wrap().gap(6).items_center()
        .when(it.kind === "move", (row) => row
          .when(Boolean(it.sid), (buttons) => buttons.child(this.button(t, `retry-${it.key}`, "Retry", "terminal", "Try this move again",
            (cx) => this.moveCommand(it, ["move", it.sid, "--to", it.move.to.machine], null, "Retrying", cx))))
          .child(this.button(t, `keep-${it.key}`, "Keep on Mac", "check", "Dismiss this move failure",
            (cx) => { this.unpin(it.key); this.seen(it, cx); }, t.done)))
        .when(it.kind === "stalled", (row) => row
          .child(this.button(t, `open-${it.key}`, "Open", "terminal", "Show the session in Herdr", (cx) => {
            if (it.tmux) this.goTo(it, cx);
            else this.moveCommand(it, ["open", it.machine, it.sid], null, "Opening", cx);
          }))
          .when(!held, (buttons) => buttons.child(this.button(t, `nudge-${it.key}`, "Nudge", "square-pen", "Send continue to this session",
            (cx) => this.reply(it, "continue", cx))))
          .child(this.button(t, `park-${it.key}`, "Park", "check", "Park this session on its machine",
            (cx) => this.moveCommand(it, ["park", it.sid], it.machine, "Parking", cx))))))
      .when(Boolean(busy), (el) => el.child(div().font_family(mono()).text_size(TEXT.meta).text_color(t.working).child(`${busy}...`)))
      .when(Boolean(st) && !held, (el) => el.child(div().text_size(TEXT.small).line_height(1.4).text_color(t.ansi1).child(st)));
  }

  moveCommand(it, args, machine, doing, cx) {
    if (this.working.has(it.key)) return;
    this.working.set(it.key, doing);
    this.status.delete(it.key);
    cx.notify();
    cx.spawn(async (cx) => {
      const r = await exec(machine ? "sh" : `${home()}/.local/bin/omo-sessions`,
        machine ? ["-c", 'exec "$HOME/.local/bin/omo-sessions" "$@"', "_", ...args] : args,
        { ...(machine ? { on: machine } : {}), timeout: 600000 })
        .catch((e) => ({ code: -1, stderr: String(e?.message ?? e) }));
      this.working.delete(it.key);
      if (r.code === 0 && args[0] !== "open") {
        this.unpin(it.key);
        this.seen(it, cx);
      } else if (r.code !== 0) {
        const message = r.stderr.trim() || `omo-sessions ${args[0]} failed (${r.code})`;
        this.status.set(it.key, message);
        notify({ title: `${doing} failed \u00b7 ${stamp(Date.now())}`, body: message, level: "error" });
      }
      cx.notify();
    });
  }

  // On an answered card, above the greyed-out rest: what you answered, and that the agent hasn't taken it yet.
  heldNote(t, it, sent, now) {
    const said = sent.text.replace(/\s*\n\s*/g, " \u00b7 ");
    return v_flex().gap(4).px(10).py(8)
      .when(!this.hud, (el) => el.border_1().border_color(t.working + "4d").bg(t.working + "0f"))
      .when(this.hud, (el) => el.relative().children(frame(6, { bg: t.working + "0f", line: t.working + "80" })))
      .child(h_flex().gap(8).items_center().font_family(mono()).text_size(TEXT.meta).font_bold().text_color(t.working)
        .child((this.hud || isGlass()) ? spinner(t.working, 12, PERIOD.quick) : svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().text_color(t.working).spin(PERIOD.quick))
        .child(div().flex_1().min_w(0).truncate()
          .child(this.status.get(it.key) === "sending" ? "SENDING YOUR ANSWER\u2026" : this.status.get(it.key) === "queued" ? "QUEUED \u00b7 GOES WHEN THE HUB IS BACK" : "ANSWERED \u00b7 WAITING FOR THE AGENT"))
        .child(div().flex_none().font_normal().text_color(t.dim).child(ago(now - sent.at))))
      .child(div().text_size(TEXT.small).line_height(1.4).text_color(t.muted).child(said.length > 240 ? `${said.slice(0, 239)}\u2026` : said));
  }

  // The reply box; on a question with options, a line over it says what goes with the text.
  replyBox(t, it) {
    const options = it.questions?.some((q) => q.options?.length), picks = options ? this.answerOf(it) : "";
    const box = this.typeBox(t, it);
    if (!options) return box;
    return v_flex().gap(6)
      .child(div().text_size(TEXT.meta).line_height(1.4).text_color(t.dim)
        .child(picks ? `Goes with your picks: ${picks.replace(/\n/g, " \u00b7 ")}` : "Pick options above to send them with your comment, or type your own answer."))
      .child(box);
  }

  typeBox(t, it) {
    return h_flex().h(HEIGHT.tool).pl(10).pr(4).gap(6).items_center()
      .when(!this.hud, (el) => el.border_1().border_color(t.accent + "b3").bg(t.background).when(isGlass(), (e) => e.rounded(2)))
      .when(this.hud, (el) => el.relative().children(frame(6, { bg: t.accent + "0d", line: t.accent + "b3" })))
      .child(Input.new(this.input).flex_1().h_full().text_size(TEXT.body).text_color(t.foreground))
      .child((this.hud ? hudButton(t, `send-${it.key}`, "Send", { on: true, h: HEIGHT.control })
        : isGlass() ? glassButton(t, `send-${it.key}`, "Send", { on: true }).h(HEIGHT.control)
        : div().id(`send-${it.key}`).px(8).h(HEIGHT.control).flex().flex_none().items_center().bg(t.accent).text_color(solid(t.background))
          .font_family(mono()).text_size(TEXT.meta).font_bold().cursor_pointer().hover((s) => s.opacity(0.85)).child("SEND"))
        .on_click((_e, cx) => this.sendTyped(cx)));
  }

  // A card, top to bottom: a square in the session's colour, the session, the kind as a tag, how long ago, the pin and the
  // fold, with where under it; the title and a line on what happened, two lines each at most; the note, short with a link
  // to the whole of it; then, below the card's one hairline, its main actions as buttons and its lesser ones as quiet
  // chips, with the reply box when open. An answered card goes grey, with a note of the answer under a spinner, until the
  // agent takes it (release).
  card(t, it, now) {
    const kind = KINDS[it.kind], tone = t[kind.tone] ?? t.accent;
    const tint = it.session ? shared("tmux.tints")?.[it.machine ? `${it.machine}/${it.session}` : it.session] ?? null : null;
    const sent = this.answered.get(it.key);
    const band = (tint ?? tone).slice(0, 7), urgent = kind.rank === 2 && !sent && !this.pinned.has(it.key);
    const title = it.name || it.project || "omo";
    // The header names the session, so a project of the same name isn't repeated.
    const where = [it.project !== title && it.project !== it.session ? it.project : null, it.window && !GENERIC.has(it.window) && it.window !== it.project && it.window !== title ? it.window : null]
      .filter(Boolean).join(" \u00b7 ");
    if (this.hud) return this.hudCard(t, it, now, { kind, tone, band, urgent, title, where, sent });
    // A folded card keeps its header and title.
    const glass = isGlass(), chip = sent ? t.muted : tone, folded = this.folded.has(it.key);
    const c = folded ? null : this.countdownFor(it), desc = folded ? null : this.description(t, it), body = folded ? null : this.body(t, it);
    // On glass a small radius inside the queue's square panel.
    return v_flex().id(`card-${it.key}`).flex_none().overflow_hidden().bg(t.chrome).border_1()
      .when(glass, (el) => el.rounded(6).border_color(GLASS.line))
      .when(!glass, (el) => el.rounded(8).border_color(urgent ? tone : band + "59"))
      .child(v_flex().px(16).pt(12).pb(folded ? 12 : 14).gap(folded ? 8 : 12)
        .child(v_flex().gap(2)
          .child(h_flex().id(`head-${it.key}`).gap(8).items_center()
            .when(Boolean(it.pane || it.tmux), (el) => el.cursor_pointer().tooltip("Show it in Herdr").on_click((_e, cx) => this.goTo(it, cx)))
            // The session's colour (as in the Agents tree) marks its name, and a clock a Studio reminder's; the kind's
            // colour stays in the tag.
            .child(it.kind === "reminder" ? svg("mods/workspace-chrome/clock.svg").size(12).flex_none().text_color(t.dim)
              : div().size(8).flex_none().rounded(2).bg(sent ? t.dim : tint ?? t.dim))
            .child(div().flex_1().min_w(0).truncate().text_size(TEXT.small).font_medium().text_color(t.muted).child(it.session || (it.kind === "reminder" ? "Reminder" : "omo")))
            .child(this.statusBadge(t, it, kind, chip, sent))
            // A fixed slot for the age, so the tags end in line down the column.
            .child(h_flex().id(`at-${it.key}`).w(28).flex_none().justify_end().font_family(mono()).text_size(TEXT.meta).text_color(t.dim)
              .tooltip(`${it.kind === "reminder" ? "Due" : "Queued"} ${fullStamp(it.since)}`).child(ago(now - it.since)))
            .child(this.pinButton(t, it))
            .child(this.foldButton(t, it)))
          .when(!folded && it.kind !== "reminder" && Boolean(it.machine || where), (el) => el.child(h_flex().pl(16).gap(6).min_w(0).font_family(mono()).text_size(TEXT.meta)
            .when(Boolean(it.machine), (row) => row.child(div().flex_none().text_color(REMOTE).child(it.machine)))
            .when(Boolean(where), (row) => row.child(div().min_w(0).truncate().text_color(t.dim).child(where)))))
          // A reminder's line says when it fell due, how it repeats and the machine its plan runs on.
          .when(!folded && it.kind === "reminder", (el) => el.child(h_flex().pl(20).gap(6).min_w(0).font_family(mono()).text_size(TEXT.meta).text_color(t.dim)
            .child(div().flex_none().child(`Due ${stamp(it.reminder.due ?? it.since)}`))
            .when(Boolean(it.reminder.repeats) && it.reminder.repeats !== "none", (row) => row.child(div().flex_none().child(`\u00b7 repeats ${it.reminder.repeats}`)))
            .when(Boolean(it.machine), (row) => row.child(div().flex_none().text_color(REMOTE).child(`\u00b7 ${it.machine}`))))))
        .when(Boolean(c), (el) => el.child(this.countdown(t, it, c, now)))
        .when(!folded && Boolean(sent), (el) => el.child(this.heldNote(t, it, sent, now)))
        .child(v_flex().gap(10).when(Boolean(sent), (el) => el.opacity(0.45))
          // The title and the line under it run to two lines each, cut there.
          .child(v_flex().gap(4)
            .child(div().text_size(TEXT.name).line_height(1.35).max_h(38).overflow_hidden().font_semibold().text_color(t.foreground).child(shorten(title, 110)))
            .when(Boolean(desc), (el) => el.child(div().text_size(TEXT.small).line_height(1.4).max_h(34).overflow_hidden().text_color(desc.tone).child(desc.text))))
          .when(Boolean(body), (el) => el.child(body))))
      .when(!folded, (el) => el.child(v_flex().px(16).py(10).gap(8).border_t(1).border_color(glass ? GLASS.line : t.border)
        .child(this.actions(t, it))
        .when(this.replyTo === it.key, (f) => f.child(this.replyBox(t, it)))));
  }

  // A card's kind (Answered or Sending once you've answered it) as a tag sized to its label: a tint of the kind's colour
  // with the label in that colour, in sentence case.
  statusBadge(t, it, kind, chip, sent) {
    const base = it.kind === "reminder" && it.reminder?.late ? "OVERDUE" : kind.label;
    const label = sent ? sentLabel(this.status.get(it.key)) : base.charAt(0) + base.slice(1).toLowerCase();
    return h_flex().h(HEIGHT.small).px(8).flex_none().items_center().rounded(2).bg(chip.slice(0, 7) + "29")
      .text_size(TEXT.small).font_semibold().text_color(chip).child(label);
  }

  // The line under a card's title, off the HUD: what happened in a sentence or two, the note itself going below it. A
  // reminder's is what its plan does (or why it couldn't be read), a move's its target, a stall's its reason, a step's
  // or failure's omo's message, and a finished one's message when its summary doesn't open with it.
  description(t, it) {
    const clip = (s) => shorten(s, 160);
    if (it.kind === "reminder") {
      const line = planLine(it.reminder);
      return line ? { text: clip(line), tone: it.reminder.plan ? t.muted : t.blocked } : null;
    }
    if (it.kind === "move") return { text: `Target: ${it.move.to.machine}`, tone: t.muted };
    if (it.kind === "stalled") {
      const minutes = Math.max(0, Math.floor((Date.now() - it.stalled.since) / 60000));
      return { text: it.stalled.reason === "blocked" ? `Blocked on a question for ${minutes} min` : `Silent for ${(minutes / 60).toFixed(1)} h with work open`, tone: t.blocked };
    }
    // omo's message without a prefix the tag already says, or a list's dash.
    const msg = (it.msg ?? "").trim().replace(/^(finished|step done|done|failed|error|blocked|needs your input)\s*:\s*/i, "").replace(/^[-*\u2022]\s+/, "");
    if (!msg) return null;
    if (it.kind === "partial" || it.kind === "error") return { text: clip(msg), tone: it.kind === "error" ? t.ansi1 : t.muted };
    if (it.kind === "done" && !(it.summary ?? "").trim().startsWith(msg.slice(0, 40))) return { text: clip(msg), tone: t.muted };
    return null;
  }

  // netrunner's HUD card: a cut-corner frame lined in the session's colour (the kind's while it needs you), the kind as
  // a solid chip with a slanted end, a rule of the session's colour under the header and an edge of it down the left,
  // stopping short of the cut corner.
  hudCard(t, it, now, { kind, tone, band, urgent, title, where, sent }) {
    const C = 10, chip = sent ? t.muted : tone;
    return v_flex().id(`card-${it.key}`).relative().flex_none()
      .children(frame(C, { bg: t.chrome, line: urgent ? tone : band + "99" }))
      .child(h_flex().id(`head-${it.key}`).h(HEIGHT.tool).flex_none().pl(8).pr(C + 4).gap(8).items_center().border_b(1).border_color(band + "66")
        .when(Boolean(it.pane || it.tmux), (el) => el.cursor_pointer().tooltip("Show it in Herdr").on_click((_e, cx) => this.goTo(it, cx)))
        .child(h_flex().h(HEIGHT.chip).flex_none()
          .child(h_flex().h_full().pl(8).pr(4).gap(6).items_center().bg(chip).text_color(INK)
            .when(urgent, (el) => el.child(div().size(6).bg(INK).loop("opacity", { from: 0.3, to: 1, period: PERIOD.pulse })))
            .child(caps(sent ? sentLabel(this.status.get(it.key)) : kind.label, TEXT.body, 700)))
          .child(div().relative().w(8).h_full().child(fill([[["0%", "0%"], ["100%", "0%"], ["0%", "100%"]]], chip))))
        .when(Boolean(it.session), (el) => el.child(div().min_w(0).truncate().font_family(display()).font_weight(600).text_size(TEXT.title).text_color(t.foreground).child(it.session)))
        .when(Boolean(it.machine), (el) => el.child(caps(it.machine, TEXT.body).flex_none().text_color(REMOTE)))
        .child(div().flex_1())
        .child(this.pinButton(t, it))
        .child(this.foldButton(t, it)))
      .child(h_flex().items_stretch()
        .child(div().w(3).mb(C).flex_none().bg(sent ? band + "66" : band))
        .child(this.folded.has(it.key)
          ? div().flex_1().min_w(0).px(12).pt(8).pb(C).truncate().font_family(display()).font_weight(600).text_size(TEXT.title).text_color(t.foreground).child(title)
          : this.inside(t, it, now, title, where, sent)));
  }

  // When the card joined the queue, as a date and time of day, then how long ago.
  queuedAt(t, it, now) {
    return h_flex().id(`at-${it.key}`).flex_none().gap(4).items_center().font_family(mono()).text_size(TEXT.meta)
      .tooltip(`${it.kind === "reminder" ? "Due" : "Queued"} ${fullStamp(it.since)}`)
      .child(div().text_color(t.muted).child(stamp(it.since)))
      .child(div().text_color(t.dim).child(`\u00b7 ${ago(now - it.since)}`));
  }

  // A card's countdown (countdownOf), but none once you've answered it, or on a pinned card its pane has moved past.
  countdownFor(it) {
    return this.answered.has(it.key) || it.stale ? null : countdownOf(it);
  }

  // A card's countdown, under its header: how long until the agent stops waiting on you and what it does then, the time it
  // will, and a bar burning down from when it began waiting: cyan, yellow under half, red under a fifth, the clock pulsing
  // in the last minute. The bar slides from one second's value to the next (a 1 s linear width transition); the HUD draws
  // it as a row of cells going dark from the right, the last one lit flickering.
  countdown(t, it, c, now) {
    const left = Math.max(0, c.to - now), f = Math.min(1, left / Math.max(1, c.to - c.from)), lit = Math.ceil(f * CELLS);
    const tone = (f > 0.5 ? t.working : f > 0.2 ? t.blocked : t.ansi1).slice(0, 7), fuse = FUSE[c.then];
    const label = left ? fuse.label : c.then === "resume" ? "Waking up" : "Time's up";
    const tip = c.then === "resume" ? `Its wake-up is due ${fullStamp(c.to)}.`
      : `Asked ${fullStamp(c.from)}. omo stops waiting ${fullStamp(c.to)}; typing in its question box in the pane pushes that back.`;
    return v_flex().id(`fuse-${it.key}`).gap(6).tooltip(tip)
      .child(h_flex().gap(6).items_center()
        .child(svg("mods/workspace-chrome/clock.svg").size(12).flex_none().text_color(tone))
        .child(this.hud ? caps(label, TEXT.body, 700).flex_none().text_color(tone)
          : div().flex_none().font_family(mono()).text_size(TEXT.meta).font_bold().text_color(tone).child(label.toUpperCase()))
        .child(div().flex_none().font_family(mono()).text_size(TEXT.body).font_bold().text_color(tone)
          .when(left > 0 && left <= 60000, (el) => el.loop("opacity", { from: 0.35, to: 1, period: PERIOD.quick }))
          .child(clock(left)))
        .child(div().flex_1())
        .child(div().flex_none().font_family(mono()).text_size(TEXT.meta).text_color(t.dim).child(`at ${stamp(c.to)}`)))
      .child(this.hud
        ? h_flex().h(6).gap(2).children(Array.from({ length: CELLS }, (_, i) => div().flex_1().h_full().bg(i < lit ? tone : tone + "1f")
          .when(i === lit - 1, (el) => el.loop("opacity", { from: 0.4, to: 1, period: PERIOD.quick }))))
        : div().h(4).w_full().bg(tone + "26")
          .child(div().h_full().w(`${(f * 100).toFixed(3)}%`).bg(tone).transition("width", { duration: 1000, easing: "linear" })))
      .child(div().text_size(TEXT.meta).line_height(1.4).text_color(t.muted).child(left ? fuse.then(c) : fuse.over(c)));
  }

  // The pin in a card's header, lit while the card is pinned.
  pinButton(t, it) {
    const on = this.pinned.has(it.key);
    return div().id(`pin-${it.key}`).size(20).flex().flex_none().items_center().justify_center().cursor_pointer()
      .when(!this.hud, (el) => el.rounded(4)).hover((s) => s.bg(t.hover))
      .tooltip(on ? "Unpin: it goes once it's handled" : "Pin: keep it in the queue until you unpin it")
      .on_click((_e, cx) => { cx.stop_propagation(); this.togglePin(it); })
      .child(svg("mods/workspace-chrome/pin.svg").size(12).text_color(on ? t.accent : t.dim));
  }

  // The chevron at the end of a card's header: folds the card to its header and title, or opens it again. Folds are kept
  // like the pins (shared omo.queue.folded), for the cards still in the queue.
  foldButton(t, it) {
    const folded = this.folded.has(it.key);
    return div().id(`fold-${it.key}`).size(20).flex().flex_none().items_center().justify_center().cursor_pointer()
      .when(!this.hud, (el) => el.rounded(4)).hover((s) => s.bg(t.hover))
      .tooltip(folded ? "Expand the card" : "Collapse the card to its title")
      .on_click((_e, cx) => {
        cx.stop_propagation();
        const next = new Set([...this.folded].filter((k) => this.keys.has(k)));
        if (folded) next.delete(it.key); else next.add(it.key);
        setShared("omo.queue.folded", [...next]);
      })
      .child(svg(`mods/workspace-chrome/chevron-${folded ? "right" : "down"}.svg`).size(12).text_color(t.dim));
  }

  // The line over the pinned cards.
  pinRule(t, n) {
    return h_flex().id("pinned-rule").flex_none().gap(8).items_center().pt(4)
      .child(svg("mods/workspace-chrome/pin.svg").size(12).flex_none().text_color(t.accent))
      .child(this.hud ? caps(`Pinned \u00b7 ${n}`, TEXT.body, 700).flex_none().text_color(t.accent)
        : div().flex_none().font_family(mono()).text_size(TEXT.meta).font_bold().text_color(t.accent).child(`PINNED \u00b7 ${n}`))
      .child(div().flex_1().h(1).bg(t.accent + "4d"));
  }

  // A card below its header: its countdown, or your answer while it is held, the title with when it was queued and where,
  // the body, actions and reply box. The time sits on the title's line, so the header keeps its room for the session and
  // another machine's name.
  inside(t, it, now, title, where, sent) {
    const c = this.countdownFor(it);
    const glass = isGlass();
    return v_flex().flex_1().min_w(0).px(glass ? 16 : 12).py(glass ? 14 : 10).gap(8)
      .when(Boolean(c), (el) => el.child(this.countdown(t, it, c, now)))
      .when(Boolean(sent), (el) => el.child(this.heldNote(t, it, sent, now)))
      .child(v_flex().gap(8).when(Boolean(sent), (el) => el.opacity(0.45))
        .child(v_flex().gap(1)
          .child(h_flex().gap(8).items_center()
            .child(div().flex_1().min_w(0).truncate().text_size(TEXT.name).font_semibold().text_color(t.foreground)
              .when(this.hud, (el) => el.font_family(display()).text_size(TEXT.title)).child(title))
            .child(this.queuedAt(t, it, now)))
          .when(Boolean(where), (el) => el.child(div().truncate().font_family(mono()).text_size(TEXT.meta).text_color(t.dim).child(where))))
        .child(this.body(t, it)))
      .child(this.actions(t, it))
      .when(this.replyTo === it.key, (el) => el.child(this.replyBox(t, it)));
  }

  render(cx) {
    if (this.headless) {
      // omo's state, a Seen, a pin, or where you are looking changed: read again.
      const w = shared("tmux.where");
      const sig = JSON.stringify([shared("omo.list")?.out ?? null, shared("omo.queue.dismissed") ?? null, shared("omo.queue.pinned") ?? null, w?.on ?? null, w?.pane ?? null, Boolean(window()?.active),
        shared("omo.queue.reminders.changed") ?? null]);
      if (sig !== this.sig) { this.sig = sig; this.refresh(cx); }
      return div();
    }
    const t = theme();
    this.hud = isHud();
    const data = shared("omo.queue");
    this.pinned = new Set((shared("omo.queue.pinned") ?? []).map((p) => p.key));
    // Pinned cards go first, then the ones still waiting on you in the queue's order (byUrgency), then the ones you
    // answered. A card you unpinned that its pane no longer has goes at once.
    const group = (it) => (this.pinned.has(it.key) ? 0 : this.answered.has(it.key) ? 2 : 1);
    const items = (data?.items ?? []).filter((it) => !it.stale || this.pinned.has(it.key)).sort((a, b) => group(a) - group(b));
    this.keys = new Set(items.map((it) => it.key));
    this.folded = new Set(shared("omo.queue.folded") ?? []);
    this.release(items, cx);
    this.wantDiagrams(items, cx);
    const now = Date.now();
    const held = items.filter((it) => group(it) === 2).length, pins = items.filter((it) => group(it) === 0).length;
    const needs = items.filter((it) => group(it) === 1 && KINDS[it.kind].rank === 2).length, finished = items.length - needs - held - pins;
    // The column redraws each second while a card counts down, and the soonest countdown goes on the line under the title.
    const clocks = items.map((it) => this.countdownFor(it)).filter(Boolean);
    this.ticking = clocks.length > 0;
    const next = clocks.filter((c) => c.to > now).sort((a, b) => a.to - b.to)[0];
    const count = [needs ? `${needs} need${needs === 1 ? "s" : ""} you` : null,
      next ? `${FUSE[next.then].label.toLowerCase()} ${clock(next.to - now)}` : null, finished ? `${finished} finished` : null, held ? `${held} answered` : null,
      pins ? `${pins} pinned` : null].filter(Boolean).join(" \u00b7 ");
    // On netrunner's glass the layout's square panel frames it, in line with the terminal's pane, and the count in its
    // header says what needs you.
    const glass = isGlass();
    return v_flex().id("priority-queue").relative().size_full().min_h(0).rounded(this.hud || glass ? 0 : 10).overflow_hidden().bg(t.background).border_1()
      .when(glass, (el) => el.children(sheen(18)))
      .border_color(glass ? "#00000000" : needs ? t.accent + "99" : this.hud ? t.accent + "4d" : t.border).text_size(TEXT.body).text_color(t.foreground)
      .on_size_change((size, cx) => { if (Math.abs(size.width - this.width) > 4) { this.width = size.width; cx.notify(); } })
      // The pink-to-cyan strip, whose square ends would poke out of glass's rounded corners: there the light along the
      // top edge stands in.
      .when(!glass, (el) => el.child(h_flex().h(3).flex_none().children(steps(t.accent.slice(0, 7), t.working.slice(0, 7), 16))))
      // On glass the header is as tall again as the card's inset, so its two lines sit as far down as in.
      .child(h_flex().h(glass ? HEIGHT.bar + INSET.card : HEIGHT.bar).flex_none().px(glass ? INSET.card : 16).gap(10).items_center().border_b(1).border_color(t.border)
        .when(this.hud, (el) => el.child(v_flex().gap(4).min_w(0).child(hudTitle(t, "Priority queue", TEXT.display))
          .child(caps(count || "all clear", TEXT.body).pl(12).text_color(needs ? t.accent : t.dim))))
        .when(!this.hud, (el) => el.child(h_flex().h(22).gap(4).flex_none().items_end().child(div().w(3).h(22).bg(t.accent)).child(div().w(3).h(13).bg(t.working)))
          .child(v_flex().gap(2).min_w(0)
            .child(div().font_family(mono()).text_size(TEXT.body).font_bold().child("PRIORITY QUEUE"))
            .child(div().font_family(mono()).text_size(TEXT.meta).text_color(needs ? t.accent : t.dim).child(count || "all clear"))))
        .child(div().flex_1())
        .child(div().id("queue-hide").size(24).flex().flex_none().items_center().justify_center().rounded(4).cursor_pointer()
          .hover((s) => s.bg(t.hover)).tooltip("Hide (\u2318\u21e7J)").on_click(() => run("layout.hide", { id: "queue" }))
          .child(svg("mods/workspace-chrome/x.svg").size(13).text_color(t.dim))))
      .when(Boolean(data?.problem), (el) => el.child(div().mx(glass ? 12 : 10).mt(glass ? 12 : 10).px(10).py(8).border_1().border_color(t.blocked + "66").bg(t.blocked + "14")
        .text_size(TEXT.small).line_height(1.4).text_color(t.blocked).child(data.problem)))
      .when(items.length === 0, (el) => el.child(v_flex().flex_1().items_center().justify_center().gap(8).px(24)
        .child(svg("mods/workspace-chrome/circle-check.svg").size(22).text_color(t.done))
        .child(div().text_size(TEXT.body).text_color(t.muted).child("Nothing needs you."))
        .child(div().text_size(TEXT.small).text_center().text_color(t.dim).child("This column opens when an agent asks you something, fails or finishes, or a Studio reminder falls due."))))
      // On glass the list scrolls inside a frame 12 px in, so cards clip short of the rounded corners, with an 8 px lane
      // for the scrollbar on the right.
      .when(items.length > 0, (el) => el.child(v_flex().flex_1().min_h(0).when(glass, (f) => f.pt(12).pb(12).pl(12).pr(4))
        .child(v_flex().id("queue-list").flex_1().min_h(0).when(glass, (l) => l.pr(8)).when(!glass, (l) => l.px(10).py(10)).gap(10).overflow_y_scrollbar()
          .children(items.flatMap((it, i) => (i === 0 && group(it) === 0
            ? [this.pinRule(t, pins), this.card(t, it, now)] : [this.card(t, it, now)]))))));
  }
}
