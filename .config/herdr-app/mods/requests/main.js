// requests: what sessions on other machines ask this Mac to run (omo-assistant's machine requests: a command, a command
// you attend, or an agent task), in a tab of their own in the right column rather than in the priority queue.
//
// Each request shows its title and description (the asking session writes them), who asks, the repository and commit it
// runs against, and the command laid out and linted (herdr-request-watch --format: shfmt, then shellcheck as bash) with
// a button that copies it as sent; an agent task shows its prompt. A pending request counts down to when it expires
// unapproved (the hub's expires_at: the asking session may set how long, 30 minutes by default), as the queue's cards
// count down, and carries its actions: Approve, Deny, and for a run request Allow for 30 minutes, 2 hours, a number of
// minutes typed in, or with no limit (its session's later run requests to this machine go through without asking). A
// live allowance is listed with Revoke. Approved or running ones show their time against the limit; finished ones stay
// listed for a day.
//
// Full screen opens a dialog (a layout overlay): this mod's detail copy (props {detail: <id>}) beside a terminal running
// herdr-request-watch <id>, which shows the request, waits while it is pending, and then the run itself (the relay's live
// log, or the attended command's or task's tmux window, attached so you can type in it). Approve there and watch.
//
// Data: a hidden copy beside the status bar (props {headless: true}) reads agent-state's /api/requests (this Mac's
// copy of the hub's requests and grants, which the central agent-state keeps current) every 3 s and right after an
// action here (shared
// "requests.changed"), and publishes shared "requests.data" ({loaded, requests, grants, pending, problem}) for the tab,
// the detail copies and the tab bar's chip. A new pending request posts a toast, plays the attention sound and shows the
// tab; a click on the toast opens it full screen (requests.full-<id>). requests.open (keys.json) shows the tab.
import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, TextView, Input, InputState, Editor, EditorState } from "gpui-base";
import { exec, hc, home, theme, props, shared, setShared, settings, run, layout, terminals, openOverlay, closeOverlay, notify, nextCommand, checking, playSound } from "herdr";
import { isGlass, isHud, mono, display, frame, caps, readout, spinner, button as hudButton, title as hudTitle, TEXT, PERIOD, HEIGHT } from "./hud.js";

const AGENT_STATE = "http://127.0.0.1:4747";
const POLL = 3000;
const FINAL = new Set(["finished", "failed", "denied", "expired", "cancelled"]);
// The hub's default life of an unapproved request, for requests made before it kept expires_at.
const EXPIRE_MS = 30 * 60000;
const RECENT_MS = 24 * 3600000, RECENT_MAX = 12;
const CELLS = 30;
const KIND = { run: ["RUN", "working"], attended: ["ATTENDED", "blocked"], task: ["AGENT TASK", "accent"] };
const STATE = {
  pending: ["WAITING", "blocked"], approved: ["APPROVED", "working"], running: ["RUNNING", "working"], finished: ["FINISHED", "done"],
  failed: ["FAILED", "ansi1"], denied: ["DENIED", "ansi1"], expired: ["EXPIRED", "dim"], cancelled: ["CANCELLED", "dim"],
};
const LINT = { error: "ansi1", warning: "blocked", info: "working", style: "dim" };
// Code is drawn by Herdr's read-only editor (syntax colours, line numbers in full screen) in the terminal's font and
// size (settings.json "font" and "font_size", as omo shows in the panes; the layout's font_family is its UI face). Its
// height is the lines times a line height with room to spare, since it scrolls inside rather than growing.
const codeFont = () => settings().font || "JetBrains Mono";
const codeSize = () => Number(settings().font_size) || 14;
const lineHeight = () => Math.ceil(codeSize() * 1.75);

const bun = () => `${home()}/.bun/bin/bun`;
const watcher = () => `${home()}/.local/bin/herdr-request-watch`;
const message = (e) => (e instanceof Error ? e.message : String(e));
// Text on a solid fill takes the theme's background without its alpha (netrunner's glass clears it).
const solid = (c) => (typeof c === "string" && c.length === 9 ? c.slice(0, 7) : c);
const tint = (c, a) => solid(c) + a;
const pad = (n) => String(n).padStart(2, "0");
function clock(ms) {
  const s = Math.max(0, Math.ceil(ms / 1000)), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60);
  return h ? `${h}:${pad(m)}:${pad(s % 60)}` : `${m}:${pad(s % 60)}`;
}
function ago(ms) {
  const m = Math.floor(ms / 60000);
  if (m < 1) return "now";
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h}h` : `${Math.floor(h / 24)}d`;
}
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
// When something happens, as its date and time of day on this Mac's clock: "18 Dec 14:32". The date is always there, so a
// request or allowance that spans days says which day.
const stamp = (at) => { const d = new Date(at); return `${d.getDate()} ${MONTHS[d.getMonth()]} ${pad(d.getHours())}:${pad(d.getMinutes())}`; };
const expiresAt = (r) => r.expires_at ?? r.at + EXPIRE_MS;
const text = (r) => (r.kind === "task" ? r.prompt : r.command) ?? "";
const KIND_WORDS = { run: "Command", attended: "Attended command", task: "Agent task" };
// A request from before titles: its first line when that reads as one, else what it is and who asks.
function titleOf(r) {
  if (r.title) return r.title;
  const first = text(r).split("\n")[0].trim();
  return first && first.length <= 80 ? first : `${KIND_WORDS[r.kind] ?? "Request"} from ${r.requester.machine}${r.requester.project ? ` \u00b7 ${r.requester.project}` : ""}`;
}
// The tab shows this much of a command; full screen shows it all.
const TAB_LINES = 12, TAB_LINE = 160;
function clipped(body) {
  const lines = body.split("\n");
  const shown = lines.slice(0, TAB_LINES).map((l) => (l.length > TAB_LINE ? `${l.slice(0, TAB_LINE - 1)}\u2026` : l));
  const cut = lines.length > TAB_LINES || lines.some((l) => l.length > TAB_LINE);
  return { body: shown.join("\n"), cut, lines: lines.length };
}
const repoName = (url) => url.replace(/^.*[:/]([^/:]+\/[^/]+?)(?:\.git)?$/, "$1");

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}
function tabShown() {
  const root = layout(), panel = find(root, "panel");
  return Boolean(panel && !panel.hidden && find(root, "panel-body")?.active === "requests");
}
function showTab() {
  run("layout.select", { stack: "panel-body", child: "requests" });
  run("layout.show", { id: "panel" });
}

async function curl(args) {
  const r = await exec("curl", ["-s", "-m", "15", ...args]).catch((e) => ({ code: -1, stdout: "", stderr: message(e) }));
  let body = null;
  try { body = JSON.parse(r.stdout); } catch {}
  if (r.code !== 0 || !body || body.error) throw new Error(body?.error ?? (r.stderr.trim() || `agent-state didn't answer (curl ${r.code})`));
  return body;
}

// Laid-out commands and what shellcheck found, by command text; every copy of the mod shares the module.
const checks = new Map();
function checkOf(command, cx) {
  if (!checks.has(command)) {
    checks.set(command, null);
    cx.spawn(async (cx) => {
      const r = await exec(bun(), [watcher(), "--format", command], { timeout: 20000 }).catch((e) => ({ code: -1, stdout: "", stderr: message(e) }));
      let res = null;
      try { res = JSON.parse(r.stdout); } catch {}
      checks.set(command, res ?? { formatted: command, lint: [], error: r.stderr.trim() || "herdr-request-watch --format failed" });
      cx.notify();
    });
  }
  return checks.get(command);
}

// Settles a request (approve, deny, grant with minutes or null for no limit, cancel) or revokes a grant, through
// agent-state, then has the data copy read again.
async function settle(kind, id, action, minutes) {
  const revoke = action === "revoke";
  const args = ["-X", revoke ? "DELETE" : "POST", "-H", "content-type: application/json", "-H", `x-agent-state-intent: ${revoke ? "revoke" : "settle"}`];
  if (!revoke) args.push("--data-binary", JSON.stringify(action === "grant" ? { action, minutes } : { action }));
  try {
    const answer = await curl([...args, `${AGENT_STATE}/api/${kind}/${id}`]);
    if (answer.queued) notify({ title: `Queued · ${stamp(Date.now())}`, body: "The hub is out of reach, so this Mac's agent-state sends it as soon as the hub is back.", level: "warning" });
  } finally {
    setShared("requests.changed", Date.now());
  }
}

// The full-screen view: this mod's detail copy beside a terminal watching the request. The terminal is started once
// and found again by its name while it lives.
async function openFull(r) {
  const name = `req-view-${r.id}`;
  if (!terminals().some((x) => x.name === name && x.state !== "finished" && x.status !== "finished")) {
    const started = await hc(["run", "--bg", "--rm", "--no-parent", "--name", name, "--cwd", home(), "--",
      "/bin/zsh", "-lc", `exec "$HOME/.bun/bin/bun" "$HOME/.local/bin/herdr-request-watch" ${r.id}`]);
    if (started.code !== 0) throw new Error(started.stderr.trim() || `hc run failed (${started.code})`);
  }
  openOverlay({
    kind: "dialog", modal: true, width: 0.96, height: 0.94,
    // Herdr's own dialog frame and a solid colour behind the terminal: netrunner draws terminals see-through
    // (terminal_opacity 0), and a frameless overlay would show the panels beneath through it.
    layout: {
      id: "request-view", type: "row", gap: 8, padding: 8, background: "canvas", children: [
        { id: "request-detail", type: "block", size: { weight: 1 }, content: { mod: "requests", props: { detail: r.id, terminal: name } } },
        { id: "request-terminal", type: "block", size: { weight: 1.25 }, content: { terminal: name }, background: "#05050b", border: { width: 1, color: "border" } },
      ],
    },
  });
}

export default class Requests extends View {
  init(_props, cx) {
    const p = props() ?? {};
    this.headless = Boolean(p.headless);
    this.detail = p.detail ?? null;
    if (this.headless) {
      if (checking()) return;
      this.seen = null;
      this.changedSeen = shared("requests.changed") ?? 0;
      this.read(cx);
      cx.timer.every(POLL, (cx) => this.read(cx));
      cx.timer.every(500, (cx) => {
        const changed = shared("requests.changed") ?? 0;
        if (changed > this.changedSeen) { this.changedSeen = changed; this.read(cx, true); }
      });
      // requests.open shows the tab; requests.full-<id> (a toast's click) opens that request full screen.
      cx.spawn(async () => {
        for (;;) {
          const c = await nextCommand();
          if (c === "open") showTab();
          const id = Number(c.match(/^full-(\d+)$/)?.[1]);
          const r = id ? (shared("requests.data")?.requests ?? []).find((x) => x.id === id) : null;
          if (r) openFull(r).catch((e) => notify({ title: `Couldn't open the request \u00b7 ${stamp(Date.now())}`, body: message(e), level: "error" }));
        }
      });
      return;
    }
    this.handle = cx.focus_handle();
    this.working = new Map();
    this.status = new Map();
    this.copied = null;
    this.minutesFor = null;
    this.minutes = InputState.new({ placeholder: "Minutes, then Enter" });
    this.minutes.on("submit", (_e, cx) => this.allowTyped(cx));
    this.showEarlier = false;
    // Editors for the code blocks render asked for, by key: they can only be made outside render.
    this.editors = new Map();
    this.wanted = [];
    if (checking()) return;
    cx.timer.every(250, (cx) => this.makeEditors(cx));
    if (!this.detail) {
      // Herdr's tabs mod brings a space's panel back on return only for the panels listed here.
      const panels = shared("workspace.panels") ?? ["files", "changes"];
      if (!panels.includes("requests")) setShared("workspace.panels", [...panels, "requests"]);
    }
    // Countdowns tick each second while one shows.
    cx.timer.every(1000, (cx) => { if (this.ticking) cx.notify(); });
    cx.spawn(async (cx) => {
      for (;;) {
        const c = await nextCommand();
        if (c === "focus" || c === "open") { this.handle.focus(); cx.notify(); }
      }
    });
  }

  // The data copy: one read at a time of the open requests (small); the whole list, for the ones that ended today, only
  // when the open ones change, after an action here, or once a minute, since it carries every result's output.
  // A new pending request toasts, sounds and shows the tab.
  read(cx, everything = false) {
    if (this.reading) return;
    this.reading = true;
    cx.spawn(async () => {
      let next;
      try {
        const body = await curl([`${AGENT_STATE}/api/requests?state=open`]);
        const now = Date.now();
        const open = body.requests ?? [];
        const ids = open.map((r) => `${r.id}:${r.state}`).join(",");
        if (everything || ids !== this.openIds || !this.allAt || now - this.allAt > 60000) {
          const all = await curl([`${AGENT_STATE}/api/requests?state=all`]);
          this.earlier = (all.requests ?? []).filter((r) => FINAL.has(r.state) && now - (r.finished_at ?? r.settled_at ?? r.at) < RECENT_MS).slice(0, RECENT_MAX);
          this.allAt = now;
          this.openIds = ids;
        }
        // offline: this Mac's agent-state has lost the hub, so these are the requests as it last heard them.
        const problem = body.offline ? `the hub is out of reach, so these are the requests as of ${stamp(body.at)} (${body.offline})` : null;
        next = { loaded: true, requests: [...open, ...(this.earlier ?? [])], grants: body.grants ?? [], pending: open.filter((r) => r.state === "pending").length, problem };
        this.announce(open.filter((r) => r.state === "pending"));
      } catch (e) {
        const was = shared("requests.data");
        next = { ...(was ?? { requests: [], grants: [], pending: 0 }), loaded: Boolean(was?.loaded), problem: `Can't read requests from agent-state: ${message(e)}` };
      }
      if (JSON.stringify(shared("requests.data") ?? null) !== JSON.stringify(next)) setShared("requests.data", next);
      this.reading = false;
    });
  }

  announce(pending) {
    const ids = new Set(pending.map((r) => r.id));
    if (this.seen === null) { this.seen = ids; return; }
    const fresh = pending.filter((r) => !this.seen.has(r.id));
    this.seen = ids;
    if (!fresh.length) return;
    const r = fresh[0];
    notify({
      title: `${stamp(r.at)} \u00b7 ${fresh.length === 1 ? `${r.requester.machine} asks ${r.target}: ${titleOf(r)}` : `${fresh.length} new requests`}`,
      body: r.description || text(r).split("\n")[0],
      level: "warning",
      action: { name: fresh.length === 1 ? `requests.full-${r.id}` : "requests.open" },
    });
    playSound("blocked");
    if (!tabShown()) showTab();
  }

  act(key, doing, work, cx) {
    if (this.working.has(key)) return;
    this.working.set(key, doing);
    this.status.delete(key);
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        await work();
      } catch (e) {
        this.status.set(key, message(e));
        notify({ title: `${doing} failed \u00b7 ${stamp(Date.now())}`, body: message(e), level: "error" });
      }
      this.working.delete(key);
      cx.notify();
    });
  }

  settleRequest(r, action, minutes, cx) {
    const doing = { approve: "Approving", deny: "Denying", grant: "Allowing", cancel: "Cancelling" }[action];
    this.act(`r${r.id}`, doing, () => settle("requests", r.id, action, minutes), cx);
  }

  allowTyped(cx) {
    const r = (shared("requests.data")?.requests ?? []).find((x) => x.id === this.minutesFor);
    const minutes = Number(this.minutes.value().trim());
    if (!r) return;
    if (!(minutes > 0)) { this.status.set(`r${r.id}`, "Type the minutes as a number, then Enter"); cx.notify(); return; }
    this.minutes.set_value("");
    this.minutesFor = null;
    this.settleRequest(r, "grant", minutes, cx);
  }

  full(r, cx) {
    this.act(`r${r.id}`, "Opening", () => openFull(r), cx);
  }

  close(cx) {
    const name = props()?.terminal;
    if (name) hc(["kill", name]).catch(() => null);
    closeOverlay(props().overlay);
    cx.notify();
  }

  copy(r, cx) {
    cx.write_to_clipboard(text(r));
    this.copied = { id: r.id, at: Date.now() };
    cx.notify();
    cx.spawn(async (cx) => { await cx.sleep(1600); if (this.copied?.id === r.id) this.copied = null; cx.notify(); });
  }

  // Look: netrunner's HUD (cut corners, capitals in the display face) or Herdr's plain one.
  label(t, s, color, size = 11) {
    return this.hud ? caps(s, size + 1.5, 700).flex_none().text_color(color)
      : div().flex_none().font_family(mono()).text_size(size - 0.5).font_bold().text_color(color).child(s.toUpperCase());
  }

  chip(t, s, color, { solidFill = false } = {}) {
    if (this.hud) return div().relative().px(6).h(HEIGHT.chip).flex_none().flex().items_center()
      .children(frame(4, solidFill ? { bg: solid(color) } : { bg: tint(color, "14"), line: tint(color, "80") }))
      .child(caps(s, TEXT.small, 700).relative().text_color(solidFill ? solid(t.background) : color));
    return div().px(6).h(HEIGHT.chip).flex().flex_none().items_center().rounded(4).font_family(mono()).text_size(TEXT.caption).font_bold()
      .when(solidFill, (el) => el.bg(solid(color)).text_color(solid(t.background)))
      .when(!solidFill, (el) => el.border_1().border_color(tint(color, "80")).text_color(color))
      .child(s);
  }

  button(t, id, s, tip, onClick, { tone, on = false, icon = null } = {}) {
    const color = tone ?? t.working;
    const glyph = icon ? svg(`mods/workspace-chrome/${icon}.svg`).size(12).flex_none() : null;
    if (this.hud) return hudButton(t, id, s, { on, tone: color, icon: glyph?.relative() ?? null }).tooltip(tip)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation()).on_click((_e, cx) => onClick(cx));
    return h_flex().id(id).h(HEIGHT.control).px(10).gap(6).flex_none().items_center().rounded(5).cursor_pointer().tooltip(tip)
      .when(on, (el) => el.bg(solid(color)).text_color(solid(t.background)).hover((st) => st.opacity(0.85)))
      .when(!on, (el) => el.border_1().border_color(tint(color, "80")).text_color(color).hover((st) => st.bg(tint(color, "1f")).text_color(t.foreground)))
      .when(Boolean(glyph), (el) => el.child(glyph.text_color(on ? solid(t.background) : color)))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => onClick(cx))
      .child(div().text_size(TEXT.small).font_semibold().child(s));
  }

  // A bar burning down, as the queue's countdowns: cyan, yellow under half, red under a fifth, the clock pulsing in the
  // last minute. Pending: until it expires. Approved or running: time used against its limit.
  countdown(t, r, now) {
    let from, to, label, then, at;
    if (r.state === "pending") {
      from = r.at; to = expiresAt(r); label = to > now ? "Expires in" : "Expiring";
      then = "Unapproved, it expires and the asking session is told."; at = `at ${stamp(to)}`;
    } else {
      from = r.settled_at ?? r.at; to = from + (r.timeout ?? 120) * 1000; label = r.state === "approved" ? "Approved" : "Running";
      then = r.state === "approved" ? `Waiting for ${r.target}'s relay to take it.` : `Stops at its limit of ${clock((r.timeout ?? 120) * 1000)} if still running.`;
      at = `${clock(now - from)} of ${clock(to - from)}`;
    }
    const left = Math.max(0, to - now), f = Math.min(1, left / Math.max(1, to - from)), lit = Math.ceil(f * CELLS);
    const pending = r.state === "pending";
    const tone = solid(!pending ? t.working : f > 0.5 ? t.working : f > 0.2 ? t.blocked : t.ansi1);
    return v_flex().id(`fuse-${r.id}`).gap(6)
      .child(h_flex().gap(6).items_center()
        .child(pending ? svg("mods/workspace-chrome/clock.svg").size(12).flex_none().text_color(tone)
          : (this.hud || isGlass()) ? spinner(tone, 12) : svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().text_color(tone).spin(PERIOD.quick))
        .child(this.label(t, label, tone, 11.5))
        .when(pending, (el) => el.child(div().flex_none().font_family(mono()).text_size(TEXT.body).font_bold().text_color(tone)
          .when(left > 0 && left <= 60000, (e) => e.loop("opacity", { from: 0.35, to: 1, period: PERIOD.quick }))
          .child(clock(left))))
        .child(div().flex_1())
        .child(div().flex_none().font_family(mono()).text_size(TEXT.meta).text_color(t.dim).child(at)))
      .child(this.hud
        ? h_flex().h(6).gap(2).children(Array.from({ length: CELLS }, (_, i) => div().flex_1().h_full().bg(i < lit ? tone : tone + "1f")
          .when(i === lit - 1, (el) => el.loop("opacity", { from: 0.4, to: 1, period: PERIOD.quick }))))
        : div().h(4).w_full().bg(tone + "26")
          .child(div().h_full().w(`${(f * 100).toFixed(3)}%`).bg(tone).transition("width", { duration: 1000, easing: "linear" })))
      .child(div().text_size(TEXT.meta).text_color(t.muted).child(then));
  }

  // A block of code (the command, or a payload it carries), cut short in the tab, then what its checker found: an
  // unreadable one says why, a clean one says so, findings list with their line (a shellcheck one opens its wiki page).
  // The netrunner (or any) theme's colours as the editor's syntax palette: it takes concrete #rrggbb.
  syntax(t) {
    const c = (name, fallback) => solid(t[name] ?? fallback);
    return {
      keyword: c("accent"), function: c("working"), string: c("done"), "string.escape": c("ansi1"), variable: c("blocked"),
      number: c("ansi3", t.blocked), boolean: c("ansi5", t.accent), constant: c("ansi5", t.accent), type: c("ansi13", t.accent),
      operator: c("muted"), punctuation: c("muted"), comment: c("dim"),
    };
  }

  // Makes (or refills) the editor of each code block the last render drew, and lets go of the ones it no longer drew.
  makeEditors(cx) {
    let changed = false;
    for (const w of this.wanted) {
      const have = this.editors.get(w.key);
      if (have?.source === w.source) continue;
      if (have) have.state.set_value(w.source);
      else this.editors.set(w.key, { state: EditorState.new({ language: w.lang, value: w.source, readonly: true, line_numbers: w.numbers, folding: false, soft_wrap: false, font_family: codeFont(), font_size: codeSize(), syntax: this.syntax(theme()) }) });
      this.editors.get(w.key).source = w.source;
      changed = true;
    }
    if (this.editors.size > this.wanted.length + 24) {
      const keep = new Set(this.wanted.map((w) => w.key));
      for (const [key, e] of this.editors) if (!keep.has(key)) { e.state.release(); this.editors.delete(key); }
    }
    if (changed) cx.notify();
  }

  // A code block: Herdr's editor once made, plain mono lines until then (a quarter second).
  source(t, key, visible, lang, full) {
    if (lang === "md") return TextView.markdown(key, visible).selectable().w_full().text_size(TEXT.small);
    this.wanted.push({ key, source: visible, lang, numbers: full });
    const ed = this.editors.get(key);
    const lines = visible.split("\n");
    if (ed?.source === visible) return Editor.new(ed.state).w_full().h(lines.length * lineHeight() + 12);
    return v_flex().w_full().font_family(codeFont()).text_size(codeSize()).text_color(t.foreground).children(lines.map((l) => div().h(lineHeight()).child(l || " ")));
  }

  code(t, key, source, lang, check, full, checker) {
    const cut = clipped(source);
    const visible = full ? source : cut.body;
    const lint = check?.lint ?? [];
    const listed = full ? lint : lint.slice(0, 3);
    return v_flex().gap(6)
      .child(div().relative().min_w(0).px(6).py(4)
        .when(this.hud, (el) => el.children(frame(5, { bg: tint(t.working, "0a"), line: tint(t.working, "4d") })))
        .when(!this.hud, (el) => el.rounded(6).border_1().border_color(t.border).bg(t.surface))
        .child(div().relative().min_w(0).child(this.source(t, `${key}-${full}`, visible, lang, full))))
      .when(!full && cut.cut, (el) => el.child(div().text_size(TEXT.meta).text_color(t.dim)
        .child(`Cut short here (${cut.lines} line${cut.lines === 1 ? "" : "s"} in all): full screen shows all of it.`)))
      .when(Boolean(check), (el) => el.child(check.error
        ? h_flex().gap(6).items_center().child(this.chip(t, "UNREADABLE", t.ansi1)).child(div().min_w(0).flex_1().text_size(TEXT.small).text_color(t.ansi1).child(check.error))
        : lint.length === 0
          ? h_flex().gap(6).items_center().child(this.chip(t, "LINT OK", t.done)).child(div().text_size(TEXT.small).text_color(t.muted).child(`${checker} found nothing`))
          : v_flex().gap(4)
            .children(listed.map((l, i) => h_flex().id(`lint-${key}-${i}`).gap(6).items_start()
              .when(l.code > 0, (row) => row.cursor_pointer().tooltip(`Open SC${l.code} on the ShellCheck wiki`)
                .on_click(() => exec("open", [`https://www.shellcheck.net/wiki/SC${l.code}`]).catch(() => null)))
              .child(this.chip(t, l.level.toUpperCase(), t[LINT[l.level]] ?? t.muted))
              .child(div().flex_none().font_family(mono()).text_size(TEXT.meta).text_color(t.dim).child(`L${l.line}:${l.column}${l.code > 0 ? ` SC${l.code}` : ""}`))
              .child(div().min_w(0).flex_1().text_size(TEXT.small).text_color(t.foreground).child(l.message))))
            .when(lint.length > listed.length, (e) => e.child(div().text_size(TEXT.meta).text_color(t.dim).child(`+${lint.length - listed.length} more in full screen`)))));
  }

  // The command laid out, with a copy button and what shellcheck found, then each script it carries encoded, decoded
  // (base64, gunzipped when gzip) and checked the same way; a task's prompt as written.
  command(t, r, full, cx) {
    const raw = text(r), task = r.kind === "task";
    const check = task ? null : checkOf(raw, cx);
    const copied = this.copied?.id === r.id;
    const payloads = check?.payloads ?? [];
    const head = (label, sub, tone) => h_flex().gap(8).items_center()
      .child(this.label(t, label, tone))
      .child(div().min_w(0).truncate().font_family(mono()).text_size(TEXT.caption).text_color(t.dim).child(sub));
    return v_flex().gap(8)
      .child(head(task ? "Prompt" : "Command", task ? "" : `zsh -lc on ${r.target} \u00b7 linted as bash`, t.muted)
        .child(div().flex_1())
        .child(this.button(t, `copy-${r.id}`, copied ? "Copied" : "Copy", task ? "Copy the prompt" : "Copy the command exactly as sent, payloads and all",
          (cx) => this.copy(r, cx), { tone: copied ? t.done : t.muted, icon: copied ? "check" : "files" })))
      .child(task ? this.code(t, `p-${r.id}`, raw, "md", null, full, "")
        : !check ? div().font_family(mono()).text_size(TEXT.small).text_color(t.dim).child(clipped(raw).body)
        : this.code(t, `c-${r.id}`, check.shown ?? check.formatted, "bash", check, full, "shellcheck"))
      .children(payloads.map((p, i) => v_flex().gap(6)
        .child(head(`Payload ${i + 1}, decoded`, `${p.encoding} \u00b7 ${p.language} \u00b7 ${p.bytes} bytes`, t.blocked))
        .child(this.code(t, `pl-${r.id}-${i}`, p.formatted, p.language, p, full, p.language === "python" ? "Python's parser" : "shellcheck"))));
  }

  // How a final request went.
  outcome(t, r) {
    const res = r.result;
    let s, tone;
    if (r.state === "denied" || r.state === "expired" || r.state === "cancelled") {
      s = `${r.state[0].toUpperCase()}${r.state.slice(1)}${r.settled_by && r.settled_by !== "hub" ? ` by ${r.settled_by}` : ""}`; tone = t.dim;
    } else if (!res) { s = r.state; tone = t.dim; }
    else if (r.kind === "task") { s = `Task ${res.detail ?? r.state} after ${clock(res.ms)}`; tone = res.ok ? t.done : t.ansi1; }
    else if (!res.ok) { s = `Could not run: ${res.detail ?? ""}`; tone = t.ansi1; }
    else if (res.timedOut) { s = `Stopped at the time limit after ${clock(res.ms)}`; tone = t.ansi1; }
    else { s = `${res.exit !== null ? `Exit ${res.exit}` : `Ended by ${res.signal}`} after ${clock(res.ms)}`; tone = res.exit === 0 ? t.done : t.ansi1; }
    return div().font_family(mono()).text_size(TEXT.small).font_bold().text_color(tone).child(s);
  }

  actions(t, r, full) {
    const key = `r${r.id}`, busy = this.working.get(key), st = this.status.get(key);
    const allow = (s, minutes, tip) => this.button(t, `allow-${minutes ?? "open"}-${r.id}`, s, tip, (cx) => this.settleRequest(r, "grant", minutes, cx), { icon: "clock" });
    const pending = r.state === "pending";
    return v_flex().gap(6)
      .when(!busy && pending, (el) => el
        .child(h_flex().flex_wrap().gap(6).items_center()
          .child(this.button(t, `approve-${r.id}`, "Approve", "Run it this once", (cx) => this.settleRequest(r, "approve", null, cx), { tone: t.done, on: true, icon: "check" }))
          .child(this.button(t, `deny-${r.id}`, "Deny", "Refuse it; the asking session is told", (cx) => this.settleRequest(r, "deny", null, cx), { tone: t.ansi1, icon: "x" }))
          .when(!full, (e) => e.child(this.button(t, `full-${r.id}`, "Full screen", "Open it full screen beside a terminal that shows it run", (cx) => this.full(r, cx), { icon: "monitor" }))))
        .when(r.kind === "run", (el) => el.child(h_flex().flex_wrap().gap(6).items_center()
          .child(allow("Allow 30m", 30, "Run it, and let this session's run requests to this machine through for 30 minutes"))
          .child(allow("Allow 2h", 120, "Run it, and let this session's run requests to this machine through for 2 hours"))
          .child(this.button(t, `allow-set-${r.id}`, "Allow\u2026", "Type how many minutes, then Enter",
            (cx) => { this.minutesFor = this.minutesFor === r.id ? null : r.id; this.minutes.focus(); cx.notify(); }, { icon: "clock", on: this.minutesFor === r.id }))
          .child(allow("No limit", null, "Run it, and let this session's run requests to this machine through until the session ends"))))
        .when(this.minutesFor === r.id, (el) => el.child(h_flex().h(HEIGHT.tool).px(8).gap(6).items_center().relative()
          .when(this.hud, (e) => e.children(frame(5, { bg: tint(t.accent, "0d"), line: tint(t.accent, "b3") })))
          .when(!this.hud, (e) => e.rounded(6).border_1().border_color(tint(t.accent, "99")).bg(t.background))
          .child(Input.new(this.minutes).relative().flex_1().h_full().text_size(TEXT.body).text_color(t.foreground)))))
      .when(!busy && !pending, (el) => el.child(h_flex().flex_wrap().gap(6).items_center()
        .when(!full, (e) => e.child(this.button(t, `full-${r.id}`, FINAL.has(r.state) ? "Output" : "Watch",
          FINAL.has(r.state) ? "Open its output full screen" : "Watch it run, full screen", (cx) => this.full(r, cx), { icon: "monitor", on: !FINAL.has(r.state) })))
        .when(r.state === "approved", (e) => e.child(this.button(t, `cancel-${r.id}`, "Cancel", "Stop it before the relay takes it", (cx) => this.settleRequest(r, "cancel", null, cx), { tone: t.ansi1, icon: "x" })))))
      .when(Boolean(busy), (el) => el.child(h_flex().gap(6).items_center()
        .child((this.hud || isGlass()) ? spinner(t.working, 12) : svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().text_color(t.working).spin(PERIOD.quick))
        .child(this.label(t, `${busy}\u2026`, t.working))))
      .when(Boolean(st) && !busy, (el) => el.child(div().text_size(TEXT.small).text_color(t.ansi1).child(st)));
  }

  card(t, r, now, full, cx) {
    const [kindLabel, kindTone] = KIND[r.kind] ?? [r.kind, "muted"];
    const [stateLabel, stateTone] = STATE[r.state] ?? [r.state, "muted"];
    const tone = t[stateTone] ?? t.muted;
    const who = `${r.requester.machine}${r.requester.project ? ` \u00b7 ${r.requester.project}` : ""}`;
    const repo = r.repo ? `${repoName(r.repo.url)}${r.repo.branch ? ` ${r.repo.branch}` : ""} @ ${r.repo.commit.slice(0, 9)}${r.repo.path ? ` \u00b7 ${r.repo.path}` : ""}` : "No repository: runs in the home folder";
    const live = !FINAL.has(r.state);
    return v_flex().id(`req-${r.id}`).relative().min_w(0).px(12).py(10).gap(10)
      .when(this.hud, (el) => el.children(frame(8, { bg: tint(tone, live ? "0f" : "08"), line: tint(tone, live ? "99" : "40") })))
      .when(!this.hud, (el) => el.rounded(8).border_1().border_color(tint(tone, live ? "99" : "40")).bg(t.surface))
      .child(h_flex().relative().gap(6).items_center()
        .child(this.chip(t, stateLabel, tone, { solidFill: r.state === "pending" }))
        .child(this.chip(t, kindLabel, t[kindTone] ?? t.muted))
        .child(div().font_family(mono()).text_size(TEXT.meta).text_color(t.dim).child(`#${r.id}`))
        .child(div().flex_1())
        .child(div().font_family(mono()).text_size(TEXT.meta).text_color(t.dim).tooltip(new Date(r.at).toString()).child(`${stamp(r.at)} \u00b7 ${ago(now - r.at)}`)))
      .child(v_flex().relative().gap(2)
        .child(div().min_w(0).text_size(full ? 15 : 13).font_semibold().text_color(t.foreground).when(this.hud, (el) => el.font_family(display()).text_size(full ? 17.5 : 14.5)).child(titleOf(r)))
        .child(div().min_w(0).truncate().font_family(mono()).text_size(TEXT.meta).text_color(t.muted).child(`${who} \u2192 ${r.target}`))
        .child(div().min_w(0).truncate().font_family(mono()).text_size(TEXT.meta).text_color(t.dim).tooltip(r.repo?.url ?? "").child(repo)))
      .when(Boolean(r.description), (el) => el.child(div().relative().min_w(0).child(TextView.markdown(`d-${r.id}`, r.description).selectable().w_full().text_size(TEXT.small))))
      .when(live, (el) => el.child(div().relative().child(this.countdown(t, r, now))))
      .child(div().relative().child(this.command(t, r, full, cx)))
      .when(FINAL.has(r.state), (el) => el.child(div().relative().child(this.outcome(t, r))))
      .child(div().relative().child(this.actions(t, r, full)));
  }

  grantRow(t, g, now) {
    const until = g.until ? `until ${stamp(g.until)} (${clock(g.until - now)} left)` : "until its session ends";
    const key = `g${g.id}`, busy = this.working.get(key);
    return h_flex().id(`grant-${g.id}`).relative().px(12).py(8).gap(8).items_center()
      .when(this.hud, (el) => el.children(frame(6, { bg: tint(t.done, "0d"), line: tint(t.done, "66") })))
      .when(!this.hud, (el) => el.rounded(8).border_1().border_color(tint(t.done, "66")).bg(t.surface))
      .child(v_flex().relative().min_w(0).flex_1().gap(2)
        .child(div().truncate().text_size(TEXT.body).text_color(t.foreground).child(`${g.machine} \u2192 ${g.target}: run requests go through ${until}`))
        .child(div().truncate().font_family(mono()).text_size(TEXT.meta).text_color(t.dim).child(`session ${g.sid.slice(0, 8)} \u00b7 allowed ${stamp(g.at)}`)))
      .child(busy ? this.label(t, `${busy}\u2026`, t.working)
        : this.button(t, `revoke-${g.id}`, "Revoke", "End it: this session's run requests wait for you again",
          (cx) => this.act(key, "Revoking", () => settle("grants", g.id, "revoke", null), cx), { tone: t.ansi1, icon: "x" }));
  }

  section(t, s, n, tone) {
    return h_flex().gap(8).items_center().pt(4)
      .child(this.label(t, `${s} \u00b7 ${n}`, tone))
      .child(div().flex_1().h(1).bg(tint(tone, "4d")));
  }

  // above: drawn over the earlier requests' fold, so it keeps its own height instead of filling the panel.
  empty(t, data, above = false) {
    const problem = data?.problem;
    const [title, body, tone] = problem ? ["Can't read requests", problem, t.ansi1]
      : !data?.loaded ? ["Connecting", "Reading requests from agent-state\u2026", t.working]
      : ["Nothing asked", "Sessions on other machines ask here when they need this Mac to run something.", t.muted];
    return v_flex().when(!above, (el) => el.flex_1()).when(above, (el) => el.py(24)).items_center().justify_center().gap(8).px(24)
      .child(this.hud ? caps(title, TEXT.title, 700).text_color(tone) : div().font_semibold().text_color(tone).child(title))
      .child(div().text_size(TEXT.small).text_color(t.muted).text_center().child(body));
  }

  // The full-screen copy: one request, every finding, and Close (Esc goes to the terminal beside it).
  renderDetail(t, data, now, cx) {
    const r = (data?.requests ?? []).find((x) => x.id === this.detail);
    this.ticking = Boolean(r && !FINAL.has(r.state));
    return v_flex().id("request-detail").track_focus(this.handle).size_full().min_h(0).relative().bg(solid(t.background)).text_color(t.foreground)
      .when(this.hud, (el) => el.children(frame(12, { line: tint(t.accent, "99") })))
      .when(!this.hud, (el) => el.rounded(10).border_1().border_color(t.border))
      .child(h_flex().relative().h(HEIGHT.bar).flex_none().px(16).gap(8).items_center().border_b(1).border_color(this.hud ? tint(t.accent, "33") : t.border)
        .child(this.hud ? hudTitle(t, `Request ${this.detail}`, TEXT.display) : div().font_semibold().child(`Request ${this.detail}`))
        .child(div().flex_1())
        .child(this.button(t, "close", "Close", "Close the full-screen view (the request carries on)", (cx) => this.close(cx), { tone: t.muted, icon: "x" })))
      .child(v_flex().id("request-detail-body").relative().flex_1().min_h(0).p(12).gap(10).overflow_y_scrollbar()
        .child(r ? this.card(t, r, now, true, cx) : this.empty(t, { ...data, problem: data?.problem ?? `Request ${this.detail} isn't among the open or recent requests.` }))
        .when(Boolean(r), (el) => el.child(div().text_size(TEXT.meta).text_color(t.dim)
          .child("The terminal shows the request until you approve it, then the run itself. An attended command or agent task opens there as its tmux window: type in it as in any pane. q, Esc or Enter closes the terminal once it ends."))));
  }

  render(cx) {
    if (this.headless) return div();
    const t = theme(), now = Date.now(), data = shared("requests.data");
    this.hud = isHud();
    this.wanted = [];
    if (this.detail) return this.renderDetail(t, data, now, cx);
    const all = data?.requests ?? [], grants = data?.grants ?? [];
    const pending = all.filter((r) => r.state === "pending").sort((a, b) => expiresAt(a) - expiresAt(b));
    const active = all.filter((r) => r.state === "approved" || r.state === "running");
    const earlier = all.filter((r) => FINAL.has(r.state));
    this.ticking = pending.length + active.length + grants.length > 0;
    const anything = pending.length + active.length + grants.length + earlier.length > 0;
    const status = data?.problem ? ["Offline", t.ansi1] : data?.loaded ? ["Live", t.done] : ["Connecting", t.muted];
    return v_flex().id("requests").track_focus(this.handle).size_full().min_h(0).rounded(this.hud ? 0 : isGlass() ? 6 : 10).overflow_hidden()
      .bg(t.background).border_1().border_color(pending.length ? tint(t.blocked, "99") : this.hud ? tint(t.accent, "4d") : isGlass() ? "#00000000" : t.border).text_color(t.foreground).text_size(TEXT.body)
      .child(h_flex().h(HEIGHT.bar).flex_none().px(12).gap(8).items_center().border_b(1).border_color(this.hud ? tint(t.accent, "33") : t.border)
        .child(this.hud ? hudTitle(t, "Requests", TEXT.display) : div().font_semibold().child("Requests"))
        .when(pending.length > 0, (el) => el.child(h_flex().id("pending").tooltip(`${pending.length} waiting for you`)
          .child(this.hud ? readout(t, pending.length, { status: t.blocked, pulse: true }) : this.chip(t, `${pending.length} waiting`, t.blocked, { solidFill: true }))))
        .child(div().flex_1())
        .child(h_flex().id("live").gap(6).items_center().tooltip(data?.problem ?? "Read from agent-state every 3 seconds")
          .child(div().size(7).flex_none().rounded(this.hud ? 0 : 4).bg(status[1]))
          .child(this.label(t, status[0], status[1]))))
      .when(Boolean(data?.problem) && anything, (el) => el.child(div().mx(8).mt(6).px(10).py(6).rounded(6).border_1().border_color(tint(t.ansi1, "80"))
        .text_size(TEXT.small).text_color(t.ansi1).child(`Showing what was read before: ${data.problem}`)))
      .child(!anything ? this.empty(t, data) : v_flex().id("requests-list").flex_1().min_h(0).px(8).py(8).gap(8).overflow_y_scrollbar()
        .when(pending.length + active.length + grants.length === 0, (el) => el.child(this.empty(t, data, true)))
        .when(pending.length > 0, (el) => el.child(this.section(t, "Waiting for you", pending.length, t.blocked)).children(pending.map((r) => this.card(t, r, now, false, cx))))
        .when(active.length > 0, (el) => el.child(this.section(t, "Running", active.length, t.working)).children(active.map((r) => this.card(t, r, now, false, cx))))
        .when(grants.length > 0, (el) => el.child(this.section(t, "Allowed", grants.length, t.done)).children(grants.map((g) => this.grantRow(t, g, now))))
        .when(earlier.length > 0, (el) => el
          .child(h_flex().id("earlier").gap(8).items_center().pt(4).cursor_pointer().on_click((_e, cx) => { this.showEarlier = !this.showEarlier; cx.notify(); })
            .child(this.label(t, `${this.showEarlier ? "\u25be" : "\u25b8"} Earlier today \u00b7 ${earlier.length}`, t.muted))
            .child(div().flex_1().h(1).bg(tint(t.muted, "4d"))))
          .when(this.showEarlier, (e) => e.children(earlier.map((r) => this.card(t, r, now, false, cx))))));
  }
}
