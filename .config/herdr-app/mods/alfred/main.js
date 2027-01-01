// alfred: Alfred, the omo assistant, as a tab of the right column: the same conversation as the Alfred app on the
// iPhone and the Mac, to read and answer from the desk. The board hub keeps
// the conversation (one row per message, changed in place when the bridge edits, settles, reacts to or deletes it)
// and serves it to paired devices on its app API (/v1). Text sent from here goes to Alfred as from any device, a
// reply to a session's message reaches that session, and a button pressed here does what the same press in the app
// would. What the bridge answers to a press shows above the box.
//
// The tab is a paired device: ALFRED_URL and ALFRED_TOKEN in ~/.config/alfred/herdr.env, written by
// `bun omo-board.ts pair herdr --redeem ~/.config/alfred/herdr.env` in omo-assistant. The hub answers only over the
// tailnet. Each copy long-polls the hub on its own: the tab for the messages, and a hidden copy beside the status
// bar (props {headless: true}) that publishes shared "alfred.chat" ({loaded, unread, waiting, typing, problem}) for
// the chips and posts a toast for a new message from Alfred while the tab isn't showing. Shared "alfred.read" is the
// newest message read (its pos): read in the tab here, or on another device through the hub's read marker.
// alfred.open (keys.json) shows the tab and puts the keyboard in its box.
import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, Input, InputState, TextView, ScrollHandle } from "gpui-base";
import { exec, home, theme, props, shared, setShared, settings, checking, readTextFile, nextCommand, notify, layout, run } from "herdr";
import { isGlass, INK, isHud, display, mono, frame, caps, readout, spinner, button as hudButton, title as hudTitle, TEXT, PERIOD, HEIGHT } from "./hud.js";
import { Companions } from "./companions.js";

// Messages read at the start, and kept.
const PAGE = 200, KEEP = 400;
// The chat builds only the rows within OVERSCAN px of the screen; GAP is the space under each row.
const OVERSCAN = 900, GAP = 8;
// Seconds one read waits on the hub for news; a read not back by STALL is left behind.
const WAIT = 25, STALL = 60000;
const NOTICE_MS = 8000, DAY = 86400000;
// How often the sessions' avatars are read for the Agents panel.
const MARKS_MS = 30000;

const message = (e) => (e instanceof Error ? e.message : String(e));
const solid = (c) => (typeof c === "string" && c.length === 9 ? c.slice(0, 7) : c);
const tint = (c, a) => solid(c) + a;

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
  return Boolean(panel && !panel.hidden && find(root, "panel-body")?.active === "alfred");
}
function showTab() {
  run("layout.select", { stack: "panel-body", child: "alfred" });
  run("layout.show", { id: "panel" });
}

const envValue = (text, key) => text?.match(new RegExp(`^(?:export\\s+)?${key}=(.*)$`, "m"))?.[1]?.trim().replace(/^(["'])(.*)\1$/, "$2") || null;

const PAIR = "bun omo-board.ts pair herdr --redeem ~/.config/alfred/herdr.env (in omo-assistant)";

async function connect() {
  const file = await readTextFile(`${home()}/.config/alfred/herdr.env`).catch(() => null);
  const url = envValue(file, "ALFRED_URL"), token = envValue(file, "ALFRED_TOKEN");
  if (!url || !token) throw new Error(`This tab isn't paired with Alfred yet. Pair it with: ${PAIR}`);
  return { url: url.replace(/\/+$/, ""), token };
}

async function call(conn, method, path, body) {
  let res;
  try {
    res = await fetch(`${conn.url}${path}`, {
      method,
      headers: { authorization: `Bearer ${conn.token}`, "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  } catch (e) {
    throw new Error(`Can't reach Alfred at ${conn.url}. Is Tailscale on? ${message(e)}`);
  }
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {}
  if (res.ok) return data;
  const why = res.status === 401 ? `The hub no longer knows this tab (revoked or never paired). Pair it again with: ${PAIR}`
    : res.status === 403 ? "The hub only answers your own tailnet login. Check that Tailscale on this Mac is signed in as you."
    : data?.error ?? `HTTP ${res.status}`;
  throw Object.assign(new Error(why), { status: res.status, data });
}

const ENTITIES = { "&lt;": "<", "&gt;": ">", "&quot;": '"', "&#39;": "'", "&amp;": "&" };
const decode = (text) => text.replace(/&(lt|gt|quot|#39|amp);/g, (e) => ENTITIES[e]);

// The messages' HTML as Markdown for TextView, whose HTML view drops <br> and gaps every <p>: bold, italic, struck
// text, code, links and quotes carry over, and each line break stays a single one (a hard break). Text is escaped so
// a stray * or _ in a message stays as written; tags outside that subset (spoilers, underline) drop away.
function markdownOf(html) {
  const buffers = [""], links = [];
  let pre = false, code = false;
  const put = (s) => { buffers[buffers.length - 1] += s; };
  for (const [, close, tag, attrs, text] of html.matchAll(/<(\/?)([a-z-]+)([^>]*)>|([^<]+)/gi)) {
    if (text !== undefined) {
      const raw = decode(text);
      put(pre || code ? raw : raw.replace(/[\\`*_[\]<>~|]/g, "\\$&").replace(/(^|\n)([#+-])/g, "$1\\$2"));
      continue;
    }
    const end = close === "/";
    switch (tag.toLowerCase()) {
      case "b": case "strong": put("**"); break;
      case "i": case "em": put("*"); break;
      case "s": case "strike": case "del": put("~~"); break;
      case "code": if (!pre) { put("`"); code = !end; } break;
      case "pre": pre = !end; put("\n```\n"); break;
      case "a":
        if (end) put(`](${links.pop() ?? ""})`);
        else { links.push(decode(attrs.match(/href="([^"]*)"/)?.[1] ?? "")); put("["); }
        break;
      case "blockquote":
        if (!end) buffers.push("");
        else if (buffers.length > 1) put(`\n${buffers.pop().trim().split("\n").map((line) => `> ${line}`).join("\n")}\n\n`);
        break;
    }
  }
  return buffers.join("").split(/(```[\s\S]*?```)/).map((part, i) => (i % 2 ? part : part.replace(/\n/g, "  \n"))).join("").trim();
}
const plain = (html) => decode((html ?? "").replace(/<[^>]+>/g, ""));
const oneLine = (text, max) => {
  const s = text.replace(/\s+/g, " ").trim();
  return s.length > max ? `${s.slice(0, max - 1)}\u2026` : s;
};
const MEDIA = { photo: "Photo", video: "Video", voice: "Voice note", audio: "Audio", file: "File" };
function mediaLabel(attachment) {
  if (!attachment) return "";
  const seconds = Math.round(attachment.seconds ?? 0);
  const length = seconds ? ` \u00b7 ${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}` : "";
  return `${MEDIA[attachment.kind] ?? "File"}${attachment.name ? `: ${attachment.name}` : ""}${length}`;
}
const snippet = (m) => oneLine(plain(m.html) || mediaLabel(m.attachments?.[0]), 160);
// A card that waits on you: the bridge marks it needs_you, and settling it anywhere clears it.
const live = (m) => Boolean(m.needs_you) && !m.settled && !m.deleted;
const mine = (m) => m.author === "david";
// Alfred's own messages, sessions' and the system's; progress notes count as neither unread nor news.
const fromAlfred = (m) => !mine(m) && m.kind !== "progress";
const ORIGINS = { herdr: "Herdr", telegram: "Telegram" };
const originLabel = (m) => ORIGINS[m.origin] ?? (String(m.origin ?? "").startsWith("app:") ? "App" : "Alfred");
// The bridge's reactions drawn as words: 👍 on a session's question answered there, 👌 on your reply once it reached the session.
const REACTIONS = { "👍": "Seen", "👌": "Sent" };
// Answered: a reaction on it (👍, answered in its session), a button used on it (the bridge leaves one saying what was
// done), or your reply to it. An answered message counts neither as unread nor as waiting.
const repliedTo = (msgs) => new Set(msgs.filter(mine).map((m) => m.reply_to).filter(Boolean));
// What a message still asks to be answered with ({kind: "text" | "secret", placeholder}), until it is settled.
const openInput = (m) => (m?.input && !m.settled && !m.deleted ? m.input : null);
const answered = (m, replied) => Boolean(m.reaction) || Boolean(m.settled) || replied.has(m.id);

// What one of Alfred's messages is, from the mark the bridge starts it with.
function kindOf(t, m) {
  const text = plain(m.html).trimStart();
  if (text.startsWith("\u25c6")) return { label: / asks\b/.test(text.split("\n")[0]) ? "Question" : "Post", tone: t.blocked };
  if (text.startsWith("\u2715")) return { label: "Error", tone: t.ansi1 };
  if (text.startsWith("\u25cc")) return { label: "Progress", tone: t.working };
  if (text.startsWith("\u25b7") || text.startsWith("\u25c7")) return { label: "Task", tone: t.done };
  if (text.startsWith("\ud83d\udd11")) return { label: "Sign-in", tone: t.blocked };
  return { label: "Alfred", tone: t.working };
}

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"], MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
// When something happened, as its date and time of day on this Mac's clock: "18 Dec 14:32". The date is always there,
// so a time from a session that runs for days says which day it was.
const stamp = (at) => {
  const d = new Date(at);
  return `${d.getDate()} ${MONTHS[d.getMonth()]} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
};
function dayLabel(at) {
  const d = new Date(at), today = new Date();
  today.setHours(0, 0, 0, 0);
  const day = new Date(d);
  day.setHours(0, 0, 0, 0);
  const days = Math.round((today.getTime() - day.getTime()) / DAY);
  if (days === 0) return "Today";
  if (days === 1) return "Yesterday";
  return `${DAYS[d.getDay()]} ${d.getDate()} ${MONTHS[d.getMonth()]}`;
}

// The conversation as the hub has it, kept current by long polls. Each copy has its own.
class Feed {
  constructor() {
    this.conn = null;
    this.loaded = false;
    this.seq = 0;
    this.byId = new Map();
    this.mine = [];
    this.readPos = 0;
    this.typingUntil = 0;
    this.problem = null;
    this.failures = 0;
    this.run = 0;
    this.started = 0;
  }

  messages() {
    return (this.sorted ??= [...this.byId.values()].sort((a, b) => a.pos - b.pos));
  }

  // Each live session's pinned avatar by session id ({ sigil, color }), shared as "alfred.marks" for the Agents panel to
  // draw beside its panes. A failed read keeps the last ones.
  refreshMarks(cx) {
    cx.spawn(async () => {
      try {
        this.conn ??= await connect();
        const { sessions } = await call(this.conn, "GET", "/v1/sessions");
        const marks = Object.fromEntries((sessions ?? []).filter((s) => s.mark).map((s) => [s.sid, s.mark]));
        if (JSON.stringify(shared("alfred.marks") ?? {}) !== JSON.stringify(marks)) setShared("alfred.marks", marks);
      } catch { /* keeps the last marks */ }
    });
  }

  // Starts a read unless one is out (and not stalled), then the next as soon as it is back; after a failure the next
  // waits, longer each time. done(cx) follows every read.
  poll(cx, done) {
    if (this.started && Date.now() - this.started < STALL) return;
    const run = ++this.run;
    this.started = Date.now();
    cx.spawn(async (cx) => {
      try {
        this.conn ??= await connect();
        const data = await call(this.conn, "GET", this.loaded ? `/v1/changes?since=${this.seq}&wait=${WAIT}` : `/v1/changes?since=0&limit=${PAGE}`);
        if (run !== this.run) return;
        this.apply(data);
        this.problem = null;
        this.failures = 0;
        this.started = 0;
        done(cx);
        this.poll(cx, done);
      } catch (e) {
        if (run !== this.run) return;
        this.problem = message(e);
        this.failures++;
        this.started = 0;
        // A refused token is read again: it may have changed.
        if (e.status === 401 || e.status === 403) this.conn = null;
        done(cx);
        await cx.sleep(Math.min(60000, 2000 * this.failures));
        this.poll(cx, done);
      }
    });
  }

  apply(data) {
    this.sorted = null;
    // The hub's conversation started over (what was read is ahead of it): read it afresh.
    if (data.reset) {
      this.loaded = false;
      this.seq = 0;
      this.byId.clear();
      return;
    }
    // Each changed message comes once, at its latest change.
    for (const m of data.messages ?? []) {
      const known = this.byId.get(m.id);
      if (!known || known.seq <= m.seq) this.byId.set(m.id, m);
    }
    if (this.byId.size > KEEP) for (const m of this.messages().slice(0, this.byId.size - KEEP)) this.byId.delete(m.id);
    this.sorted = null;
    this.seq = data.seq ?? this.seq;
    this.mine = data.mine ?? [];
    this.readPos = Math.max(this.readPos, data.read_pos ?? 0);
    this.typingUntil = data.typing_ms > 0 ? Date.now() + data.typing_ms : 0;
    this.loaded = true;
  }

  async request(method, path, body) {
    this.conn ??= await connect();
    return call(this.conn, method, path, body);
  }

  post(path, body) {
    return this.request("POST", path, body);
  }
}

export default class Alfred extends View {
  init(_props, cx) {
    this.headless = Boolean(props()?.headless);
    this.feed = new Feed();
    if (this.headless) {
      if (checking()) return;
      this.typing = false;
      const done = () => this.publish();
      this.feed.poll(cx, done);
      cx.timer.every(STALL, (cx) => this.feed.poll(cx, done));
      this.feed.refreshMarks(cx);
      cx.timer.every(MARKS_MS, (cx) => this.feed.refreshMarks(cx));
      cx.timer.every(2000, () => {
        if (this.typing && Date.now() > this.feed.typingUntil) this.publish();
      });
      cx.spawn(async () => {
        for (;;) {
          if ((await nextCommand()) !== "open") continue;
          showTab();
          setShared("alfred.focus", Date.now());
        }
      });
      return;
    }
    this.handle = cx.focus_handle();
    this.scroll = ScrollHandle.new();
    this.input = InputState.new({ placeholder: "Message Alfred \u00b7 Enter sends" });
    this.input.on("submit", (_e, cx) => this.send(cx));
    // Each row's last measured height, by key, for the spacers that stand in for rows off screen; and each message's
    // Markdown, converted once.
    this.heights = new Map();
    this.md = new Map();
    this.drawnAt = 0;
    this.pinned = true;
    this.replyTo = null;
    // Sent from here and not yet in the conversation: {id, inbound, text, replyTo}, until the change feed brings it.
    this.outbox = [];
    // Presses on their way, by inbound id: {id, action}.
    this.pressing = new Map();
    this.notice = null;
    this.lastPos = 0;
    this.focusSeen = shared("alfred.focus") ?? 0;
    // Chat or companions; the companions view shows only while the hub serves companions. Props {view: "companions"}
    // open the tab on the list and {companion: <id>} on one companion, as a layout or a tab.new can ask.
    const opening = props() ?? {};
    this.view = opening.view === "companions" || opening.companion ? "companions" : "chat";
    this.companions = new Companions((method, path, body) => this.feed.request(method, path, body), (text, tone) => this.say(text, tone));
    this.companions.input.on("submit", (_e, cx) => this.companions.submit(cx));
    if (checking()) return;
    // Herdr's tabs mod brings a space's panel back on return only for the panels listed here.
    const panels = shared("workspace.panels") ?? ["files", "changes"];
    if (!panels.includes("alfred")) setShared("workspace.panels", [...panels, "alfred"]);
    const done = (cx) => this.changed(cx);
    this.feed.poll(cx, done);
    cx.timer.every(STALL, (cx) => this.feed.poll(cx, done));
    const companions = (cx) => this.companions.tick(cx, { tabShown: tabShown(), open: this.view === "companions" });
    companions(cx);
    if (opening.companion) this.companions.select(cx, opening.companion);
    cx.timer.every(3000, companions);
    // Typing and a notice end on their own.
    cx.timer.every(1000, (cx) => {
      const typing = Date.now() < this.feed.typingUntil, notice = Boolean(this.notice && Date.now() - this.notice.at < NOTICE_MS);
      if (typing !== this.wasTyping || notice !== Boolean(this.notice)) {
        this.wasTyping = typing;
        if (!notice) this.notice = null;
        cx.notify();
      }
    });
    cx.spawn(async (cx) => {
      for (;;) {
        const command = await nextCommand();
        if (command === "focus" || command === "open") {
          this.input.focus();
          cx.notify();
        }
      }
    });
  }

  // The chips' summary, and a toast for what Alfred sent while the tab wasn't showing, titled with when the newest was sent.
  publish() {
    const msgs = this.feed.messages();
    const newest = msgs.filter(fromAlfred).at(-1)?.pos ?? 0;
    let read = shared("alfred.read");
    if (typeof read !== "number" && this.feed.loaded) {
      read = newest;
      setShared("alfred.read", newest);
    }
    // Read on another device: the hub's read marker moved past what this Mac had read.
    if (this.feed.readPos > (read ?? 0)) {
      read = this.feed.readPos;
      setShared("alfred.read", read);
    }
    this.typing = Date.now() < this.feed.typingUntil;
    const replied = repliedTo(msgs);
    const next = {
      loaded: this.feed.loaded,
      unread: msgs.filter((m) => fromAlfred(m) && !m.deleted && m.pos > (read ?? Infinity) && !answered(m, replied)).length,
      waiting: msgs.filter((m) => live(m) && !answered(m, replied)).length,
      typing: this.typing,
      problem: this.feed.problem,
    };
    if (JSON.stringify(shared("alfred.chat") ?? null) !== JSON.stringify(next)) setShared("alfred.chat", next);
    if (!this.feed.loaded) return;
    // What was there at the start is no news.
    if (this.toasted === undefined) {
      this.toasted = newest;
      return;
    }
    const fresh = msgs.filter((m) => fromAlfred(m) && !m.deleted && m.pos > this.toasted && m.pos > (read ?? 0));
    if (fresh.length === 0) return;
    this.toasted = fresh.at(-1).pos;
    if (tabShown()) return;
    notify({
      title: `${fresh.length === 1 ? "Alfred" : `Alfred \u00b7 ${fresh.length} new`} \u00b7 ${stamp(fresh.at(-1).at)}`,
      body: snippet(fresh.at(-1)),
      level: fresh.some(live) ? "warning" : "info",
      action: { name: "alfred.open" },
    });
  }

  changed(cx) {
    const msgs = this.feed.messages();
    const last = msgs.at(-1)?.pos ?? 0;
    if (last > this.lastPos) {
      this.lastPos = last;
      this.stick = true;
    }
    // What the bridge made of this device's sends and presses, by inbound id.
    for (const d of this.feed.mine) {
      if (d.state !== "done") continue;
      if (this.pressing.has(d.id)) {
        this.pressing.delete(d.id);
        if (d.result?.text) this.say(d.result.text, d.result.ok === false ? "blocked" : "done");
      }
      const sent = this.outbox.find((o) => o.inbound === d.id);
      if (sent && d.result?.ok === false) {
        this.outbox = this.outbox.filter((o) => o !== sent);
        this.say(`Not sent: ${d.result?.text ?? "the bridge refused it"}`, "blocked");
        if (!sent.secret && !this.input.value().trim()) this.input.set_value(sent.text);
      }
    }
    // A sent message leaves the outbox once the conversation has it.
    this.outbox = this.outbox.filter((o) => !this.feed.byId.has(o.id));
    cx.notify();
  }

  say(text, tone) {
    this.notice = { text, tone, at: Date.now() };
  }

  send(cx) {
    const text = this.input.value().trim();
    if (!text || this.sending) return;
    this.sending = true;
    const replyTo = this.replyTo;
    // A secret answer (a sign-in code) is marked so the hub keeps only a stand-in, and this tab keeps none of it.
    const secret = openInput(this.feed.byId.get(replyTo))?.kind === "secret";
    cx.spawn(async (cx) => {
      try {
        const posted = await this.feed.post("/v1/messages", { text, ...(replyTo ? { reply_to: replyTo } : {}), ...(secret ? { secret: true } : {}) });
        this.outbox.push({ id: posted.id, inbound: posted.inbound, text: secret ? "\u{1f512} Sent securely" : text, replyTo, secret });
        this.input.set_value("");
        this.input.set_masked(false);
        this.replyTo = null;
        this.stick = true;
      } catch (e) {
        this.say(`Not sent: ${message(e)}`, "blocked");
      }
      this.sending = false;
      cx.notify();
    });
    cx.notify();
  }

  press(cx, m, a) {
    if (a.url) {
      exec("open", [a.url]).catch((e) => this.say(message(e), "blocked"));
      return;
    }
    if (m.deleted) return;
    cx.spawn(async (cx) => {
      try {
        const { inbound } = await this.feed.post("/v1/actions", { message: m.id, action: a.id });
        this.pressing.set(inbound, { id: m.id, action: a.id });
      } catch (e) {
        this.say(e.status === 409 ? "That was answered already." : message(e), "blocked");
      }
      cx.notify();
    });
  }

  reply(cx, m) {
    this.replyTo = m.id;
    this.input.set_masked(openInput(m)?.kind === "secret");
    this.input.focus();
    cx.notify();
  }

  label(t, text, color, size = 11) {
    return this.hud ? caps(text, size + 0.5, 700).flex_none().text_color(color)
      : div().flex_none().text_size(size - 0.5).font_semibold().text_color(color).child(text);
  }

  chip(t, text, color) {
    if (this.hud) return div().relative().px(6).h(HEIGHT.badge).flex_none().flex().items_center()
      .children(frame(4, { bg: tint(color, "14"), line: tint(color, "80") }))
      .child(caps(text, TEXT.meta, 700).relative().text_color(color));
    return div().px(6).h(HEIGHT.badge).flex().flex_none().items_center().rounded(4).border_1().border_color(tint(color, "66")).text_size(TEXT.caption).text_color(color).child(text);
  }

  button(t, id, text, { tone, on = false, busy = false, settled = false } = {}) {
    const color = tone ?? t.working;
    if (settled) return h_flex().id(id).h(HEIGHT.control).px(8).flex_none().items_center().text_color(t.dim)
      .when(this.hud, (el) => el.relative().children(frame(5, { line: tint(t.dim, "66") })))
      .when(!this.hud, (el) => el.rounded(5).border_1().border_color(t.border))
      .child((this.hud ? caps(text, TEXT.small, 700) : div().text_size(TEXT.small).child(text)).relative());
    const icon = busy ? ((this.hud || isGlass()) ? spinner(color, 11) : svg("mods/workspace-chrome/spinner.svg").size(11).flex_none().text_color(color).spin(PERIOD.quick)) : null;
    if (this.hud) return hudButton(t, id, text, { on, tone: color, icon });
    return h_flex().id(id).h(HEIGHT.control).px(8).gap(6).flex_none().items_center().rounded(5).cursor_pointer()
      .when(on, (el) => el.bg(t.accent).text_color(solid(t.background)).hover((s) => s.opacity(0.85)))
      .when(!on, (el) => el.border_1().border_color(tint(color, "80")).text_color(color).hover((s) => s.bg(tint(color, "1f")).text_color(t.foreground)))
      .when(Boolean(icon), (el) => el.child(icon))
      .child(div().text_size(TEXT.small).font_semibold().child(text));
  }

  // A message's actions, row by row as the bridge lays them out. A press on its way spins; a settled message says what
  // was done and keeps only the actions meant to outlive the answer (Open on Mac), which still press.
  buttons(t, m, tone) {
    const pressing = [...this.pressing.values()].filter((p) => p.id === m.id).map((p) => p.action);
    const rows = new Map();
    for (const a of m.actions ?? []) rows.set(a.row ?? 0, [...(rows.get(a.row ?? 0) ?? []), a]);
    return v_flex().gap(4)
      .when(Boolean(m.settled), (el) => el.child(h_flex().gap(4).child(this.button(t, `settled-${m.id}`, m.settled.label, { settled: true }))))
      .when(Boolean(openInput(m)), (el) => el.child(h_flex().gap(4).child(
        this.button(t, `answer-${m.id}`, openInput(m)?.kind === "secret" ? "Answer securely" : "Answer", { tone }).on_click((_e, cx) => this.reply(cx, m)))))
      .children([...rows.entries()].sort((x, y) => x[0] - y[0]).map(([r, row]) => h_flex().gap(4).flex_wrap().children(row.map((a, i) => {
        const id = `b-${m.id}-${r}-${i}`;
        if (a.url) return this.button(t, id, `${a.label} \u2197`, { tone: t.muted }).on_click((_e, cx) => this.press(cx, m, a));
        const busy = pressing.includes(a.id);
        return this.button(t, id, a.label, { tone: /^o:/.test(a.id) ? t.muted : tone, busy })
          .when(!busy, (el) => el.on_click((_e, cx) => this.press(cx, m, a)));
      }))));
  }

  bubble(t, m) {
    const own = mine(m);
    const kind = own ? null : kindOf(t, m);
    const tone = own ? t.accent : kind.tone;
    const quoted = m.reply_to ? this.feed.byId.get(m.reply_to) : null;
    const who = own ? `You \u00b7 ${originLabel(m)}` : kind.label;
    const where = m.thread ? `${m.thread.machine}${m.thread.project ? ` \u00b7 ${m.thread.project}` : ""}` : null;
    const replying = this.replyTo === m.id;
    const meta = h_flex().gap(6).items_center()
      .child(this.label(t, who, tone))
      .when(Boolean(where), (el) => el.child(this.chip(t, where, tone)))
      .child(div().flex_1())
      .when(Boolean(m.reaction), (el) => el.child(this.chip(t, REACTIONS[m.reaction] ?? m.reaction, t.done)))
      .child(div().flex_none().font_family(mono()).text_size(TEXT.meta).text_color(t.dim).child(stamp(m.at)))
      .when(!own && !m.deleted, (el) => el.child(div().id(`reply-${m.id}`).flex_none().px(4).text_size(TEXT.meta).cursor_pointer()
        .text_color(replying ? t.accent : m.thread ? t.muted : t.dim).hover((s) => s.text_color(t.accent))
        .tooltip(m.thread ? "Reply to this session" : "Reply to this message")
        .on_click((_e, cx) => this.reply(cx, m))
        .child(this.hud ? caps("Reply", TEXT.small, 700) : "Reply")));
    const body = v_flex().relative().gap(6).px(10).py(8).min_w(0)
      .when(this.hud, (el) => el.children(frame(6, own
        ? { bg: tint(t.accent, "14"), line: tint(t.accent, replying ? "e6" : "80") }
        : { bg: tint(tone, "0d"), line: tint(tone, replying ? "e6" : kind.label === "Alfred" ? "40" : "8c") })))
      .when(!this.hud, (el) => el.rounded(8).border_1()
        .border_color(replying ? t.accent : own ? tint(t.accent, "59") : kind.label === "Alfred" ? t.border : tint(tone, "73"))
        .bg(own ? tint(t.accent, "14") : t.surface))
      .child(meta.relative())
      .when(Boolean(quoted), (el) => el.child(h_flex().relative().gap(6).pl(8).border_l(2).border_color(tint(t.muted, "80"))
        .child(div().min_w(0).flex_1().truncate().text_size(TEXT.small).text_color(t.dim).child(snippet(quoted)))))
      .when(Boolean(m.deleted), (el) => el.child(div().relative().italic().text_size(TEXT.small).text_color(t.dim).child("Deleted")))
      .when(!m.deleted && (m.attachments?.length ?? 0) > 0, (el) => el.child(h_flex().relative().gap(6).flex_wrap().items_center()
        .children(m.attachments.map((a) => this.chip(t, mediaLabel(a), t.muted)))))
      .when(!m.deleted && Boolean(m.html), (el) => el.child(div().relative().min_w(0).text_size(TEXT.body).line_height(1.45).text_color(t.foreground)
        .child(TextView.markdown(`m-${m.id}`, this.markdown(m)).selectable(true))))
      .when(!m.deleted && ((m.actions?.length ?? 0) > 0 || Boolean(m.settled) || Boolean(openInput(m))), (el) => el.child(div().relative().child(this.buttons(t, m, tone))));
    return h_flex().id(`msg-${m.id}`).w_full().when(own, (el) => el.pl(28).justify_end()).when(!own, (el) => el.pr(12))
      .child(body.when(own, (el) => el.max_w_full()).when(!own, (el) => el.flex_1()));
  }

  pending(t, o) {
    return h_flex().id(`out-${o.id}`).w_full().pl(28).justify_end()
      .child(v_flex().relative().gap(4).px(10).py(8).min_w(0)
        .when(this.hud, (el) => el.children(frame(6, { bg: tint(t.accent, "0a"), line: tint(t.accent, "4d") })))
        .when(!this.hud, (el) => el.rounded(8).border_1().border_color(tint(t.accent, "40")))
        .child(h_flex().relative().gap(6).items_center()
          .child(this.label(t, "Sending", t.muted))
          .child((this.hud || isGlass()) ? spinner(t.muted, 11) : svg("mods/workspace-chrome/spinner.svg").size(11).flex_none().text_color(t.muted).spin(PERIOD.quick)))
        .child(div().relative().text_size(TEXT.body).text_color(t.muted).child(o.text)));
  }

  typingRow(t) {
    return h_flex().id("typing").gap(8).px(4).py(2).items_center()
      .child((this.hud || isGlass()) ? spinner(t.working, 12) : svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().text_color(t.working).spin(PERIOD.quick))
      .child(this.label(t, "Alfred is working", t.working, 11.5));
  }

  // The middle when there is nothing to list yet: connecting, offline, or an empty chat.
  emptyState(t) {
    const problem = this.feed.problem;
    const [title, body, tone] = problem ? ["Can't reach Alfred", problem, t.blocked]
      : !this.feed.loaded ? ["Connecting", "Reading the chat from the omo board\u2026", t.working]
      : ["No messages yet", "Write to Alfred below. Messages from the Alfred app show here too.", t.muted];
    return v_flex().flex_1().items_center().justify_center().gap(8).px(24)
      .child(div().size(36).flex().items_center().justify_center()
        .when(this.hud, (el) => el.relative().children(frame(8, { bg: tint(tone, "14"), line: tint(tone, "99") })))
        .when(!this.hud, (el) => el.rounded(18).border_1().border_color(tint(tone, "99")).bg(tint(tone, "14")))
        .child(!problem && !this.feed.loaded ? ((this.hud || isGlass()) ? spinner(tone, 16) : svg("mods/workspace-chrome/spinner.svg").size(16).text_color(tone).spin(PERIOD.quick))
          : div().relative().text_size(TEXT.title).text_color(tone).child(problem ? "!" : "\u2026")))
      .child(this.hud ? caps(title, TEXT.title, 700).text_color(tone) : div().font_semibold().text_color(tone).child(title))
      .child(div().text_size(TEXT.small).text_color(t.muted).text_center().child(body))
      .when(Boolean(problem), (el) => el.child(this.button(t, "retry", "Try again", { tone })
        .on_click((_e, cx) => {
          this.feed.failures = 0;
          this.feed.started = 0;
          this.feed.poll(cx, (cx) => this.changed(cx));
        })));
  }

  // A message's Markdown, converted from its HTML once rather than on every render.
  markdown(m) {
    const done = this.md.get(m.id);
    if (done?.html === m.html) return done.md;
    const md = markdownOf(m.html);
    this.md.set(m.id, { html: m.html, md });
    return md;
  }

  // The chat's rows, each a key and how to draw it: a line before each day's first message, the messages, what is on
  // its way, and Alfred working.
  rows(t, msgs) {
    const rows = [];
    let day = null;
    for (const m of msgs) {
      const label = dayLabel(m.at);
      if (label !== day) {
        day = label;
        rows.push({ key: `day-${m.id}`, draw: () => h_flex().gap(8).items_center().pt(6)
          .child(div().flex_1().h(1).bg(this.hud ? tint(t.accent, "33") : t.border))
          .child(this.label(t, label, t.dim))
          .child(div().flex_1().h(1).bg(this.hud ? tint(t.accent, "33") : t.border)) });
      }
      rows.push({ key: `msg-${m.id}`, draw: () => this.bubble(t, m) });
    }
    for (const o of this.outbox) rows.push({ key: `out-${o.id}`, draw: () => this.pending(t, o) });
    if (Date.now() < this.feed.typingUntil) rows.push({ key: "typing", draw: () => this.typingRow(t) });
    return rows;
  }

  // Herdr renders this tab again whenever its live data changes, so a long chat built whole on every render stalled
  // it. Only the rows within OVERSCAN of the screen are built; the rest are spacers of the height they last measured
  // (a message not drawn yet counts as the average). A scroll that nears the edge of what is built draws again.
  // The chat is pinned to its end until a scroll or a press in it, and again once back at the end or when a message
  // arrives. Pinned, it reveals a mark after the last row, and does again when a drawn row grows (a message's
  // Markdown is laid out after it first shows), so a tall message shows to its bottom.
  list(t, msgs) {
    const rows = this.rows(t, msgs), z = Number(settings().zoom);
    let sum = 0, n = 0;
    for (const [key, h] of this.heights) if (key.startsWith("msg-")) { sum += h; n++; }
    const height = (key) => this.heights.get(key) ?? (key.startsWith("day-") ? 30 : n ? sum / n : 90);
    const tops = [];
    let total = 0;
    for (const r of rows) {
      tops.push(total);
      total += height(r.key);
    }
    const at = this.scroll.offset().y, view = this.scroll.viewport_size().height || 600;
    if (this.stick || at + view >= this.scroll.content_size().height - 1) this.pinned = true;
    const [lo, hi] = this.pinned ? [total - view - OVERSCAN, total] : [at - OVERSCAN, at + view + OVERSCAN];
    let from = 0, to = rows.length;
    while (from < rows.length - 1 && tops[from + 1] <= lo) from++;
    while (to > from + 1 && tops[to - 1] >= hi) to--;
    const after = to < rows.length ? total - tops[to] : 0;
    const children = [];
    if (tops[from] > 0) children.push(div().flex_none().h(tops[from]));
    for (let i = from; i < to; i++) {
      const { key, draw } = rows[i];
      children.push(div().id(`row-${key}`).flex_none().pb(GAP)
        .on_size_change((size, cx) => {
          const h = size.height / z;
          if (Math.abs((this.heights.get(key) ?? 0) - h) < 0.5) return;
          this.heights.set(key, h);
          if (this.pinned) cx.notify();
        })
        .child(draw()));
    }
    if (after > 0) children.push(div().flex_none().h(after));
    children.push(div().id("end").flex_none().h(1));
    this.drawnAt = at;
    this.stick = false;
    if (this.pinned) this.scroll.scroll_to_item(children.length - 1);
    // Rows and messages that left the chat.
    if (this.heights.size > rows.length + 50) {
      const keys = new Set(rows.map((r) => r.key));
      for (const key of this.heights.keys()) if (!keys.has(key)) this.heights.delete(key);
      for (const id of this.md.keys()) if (!this.feed.byId.has(id)) this.md.delete(id);
    }
    return v_flex().id("alfred-list").flex_1().min_h(0).px(8).py(8).overflow_y_scrollbar().track_scroll(this.scroll)
      .on_scroll_wheel((_e, cx) => {
        this.pinned = false;
        this.follow(cx);
      })
      .on_mouse_down("left", () => { this.pinned = false; })
      .on_mouse_move((_e, cx) => this.follow(cx))
      .children(children);
  }

  follow(cx) {
    if (Math.abs(this.scroll.offset().y - this.drawnAt) > OVERSCAN / 3) cx.notify();
  }

  noticeBar(t) {
    const tone = t[this.notice.tone] ?? t.muted;
    return h_flex().id("notice").relative().px(10).py(6).gap(8).items_center().cursor_pointer()
      .when(this.hud, (el) => el.children(frame(5, { bg: tint(tone, "14"), line: tint(tone, "80") })))
      .when(!this.hud, (el) => el.rounded(6).border_1().border_color(tint(tone, "80")).bg(tint(tone, "14")))
      .tooltip("Click to dismiss")
      .on_click((_e, cx) => { this.notice = null; cx.notify(); })
      .child(div().relative().min_w(0).flex_1().text_size(TEXT.small).text_color(tone).child(this.notice.text));
  }

  composer(t) {
    const quoted = this.replyTo ? this.feed.byId.get(this.replyTo) : null;
    const asks = openInput(quoted);
    const notice = this.notice && Date.now() - this.notice.at < NOTICE_MS ? this.notice : null;
    return v_flex().flex_none().px(8).pt(6).pb(8).gap(6).border_t(1).border_color(this.hud ? tint(t.accent, "33") : t.border)
      .when(Boolean(notice), (el) => el.child(this.noticeBar(t)))
      .when(Boolean(quoted), (el) => el.child(h_flex().relative().px(10).py(6).gap(8).items_center()
        .when(this.hud, (el) => el.children(frame(5, { bg: tint(t.accent, "0d"), line: tint(t.accent, "66") })))
        .when(!this.hud, (el) => el.rounded(6).border_1().border_color(tint(t.accent, "66")))
        .child(this.label(t, asks?.kind === "secret" ? "Secret answer" : quoted.thread ? `To ${quoted.thread.machine}${quoted.thread.project ? ` \u00b7 ${quoted.thread.project}` : ""}` : asks ? "Answering" : "Replying", t.accent).relative())
        .child(div().relative().min_w(0).flex_1().truncate().text_size(TEXT.small).text_color(t.muted).child(asks?.placeholder ?? snippet(quoted)))
        .child(div().id("reply-cancel").relative().flex_none().px(4).text_color(t.dim).cursor_pointer().hover((s) => s.text_color(t.foreground))
          .tooltip("Don't reply to it").on_click((_e, cx) => { this.replyTo = null; this.input.set_masked(false); cx.notify(); })
          .child("\u2715"))))
      .child(h_flex().h(HEIGHT.tool).pl(10).pr(6).gap(6).items_center()
        .when(this.hud, (el) => el.relative().children(frame(6, { bg: tint(t.accent, "0d"), line: tint(t.accent, "b3") })))
        .when(!this.hud, (el) => el.rounded(8).border_1().border_color(tint(t.accent, "99")).bg(t.background))
        .child(Input.new(this.input).relative().flex_1().h_full().text_size(TEXT.body).text_color(t.foreground))
        .child(this.button(t, "send", this.sending ? "Sending" : "Send", { on: true, busy: this.sending }).relative()
          .on_click((_e, cx) => this.send(cx))));
  }

  render(cx) {
    if (this.headless) return div();
    const t = theme();
    this.hud = isHud();
    const msgs = this.feed.messages();
    const focus = shared("alfred.focus") ?? 0;
    if (focus > this.focusSeen) {
      this.focusSeen = focus;
      this.stick = true;
      this.input.focus();
    }
    // Alfred's newest message counts as read once this tab shows it, here and, through the hub, on every device.
    const newest = msgs.filter(fromAlfred).at(-1)?.pos ?? 0;
    if (newest > (shared("alfred.read") ?? 0) && tabShown()) {
      setShared("alfred.read", newest);
      if (newest > this.feed.readPos) {
        this.feed.readPos = newest;
        cx.spawn(async () => { await this.feed.post("/v1/read", { pos: newest }).catch(() => {}); });
      }
    }
    const s = shared("alfred.chat");
    const replied = repliedTo(msgs);
    const waiting = msgs.filter((m) => live(m) && !answered(m, replied)).length;
    const problem = this.feed.problem;
    const status = problem ? ["Offline", t.blocked] : Date.now() < this.feed.typingUntil ? ["Working", t.working] : s?.loaded || this.feed.loaded ? ["Live", t.done] : ["Connecting", t.muted];
    const companions = this.view === "companions" && this.companions.on === true;
    return v_flex().id("alfred").track_focus(this.handle).size_full().min_h(0).rounded(this.hud ? 0 : 10).overflow_hidden()
      .bg(t.background).border_1().border_color(this.hud ? tint(t.accent, "4d") : t.border).text_color(t.foreground).text_size(TEXT.body)
      .child(h_flex().h(HEIGHT.bar).flex_none().px(12).gap(8).items_center().border_b(1).border_color(this.hud ? tint(t.accent, "33") : t.border)
        .child(this.hud ? hudTitle(t, "Alfred", TEXT.display) : div().font_semibold().child("Alfred"))
        .when(waiting > 0, (el) => el.child(h_flex().id("waiting").gap(6).items_center().tooltip(`${waiting} message${waiting === 1 ? "" : "s"} with buttons waiting on you`)
          .child(this.hud ? readout(t, waiting, { status: t.blocked, pulse: true }) : this.chip(t, `${waiting} waiting`, t.blocked))))
        .child(div().flex_1())
        .when(this.companions.on === true, (el) => el.child(this.button(t, "companions-toggle", `Companions ${this.companions.items.length}`, { tone: t.accent, on: companions })
          .tooltip(companions ? "Back to the chat" : "The companions Alfred keeps for your sessions")
          .on_click((_e, cx) => {
            this.view = companions ? "chat" : "companions";
            if (!companions) this.companions.tick(cx, { tabShown: true, open: true });
            cx.notify();
          })))
        .child(h_flex().id("status").gap(6).items_center().tooltip(problem ?? "Messages here and in the Alfred app are the same conversation")
          .child(div().size(7).flex_none().rounded(this.hud ? 0 : 4).bg(status[1])
            .when(status[0] === "Working", (el) => el.loop("opacity", { from: 0.35, to: 1, period: PERIOD.quick })))
          .child(this.label(t, status[0], status[1]))))
      .when(Boolean(problem) && msgs.length > 0, (el) => el.child(div().id("problem").mx(8).mt(6).px(10).py(6).text_size(TEXT.small).text_color(t.blocked)
        .when(this.hud, (el) => el.relative().children(frame(5, { bg: tint(t.blocked, "0f"), line: tint(t.blocked, "80") })))
        .when(!this.hud, (el) => el.rounded(6).border_1().border_color(tint(t.blocked, "80")))
        .child(div().relative().child(`Offline, showing what was read before: ${problem}`))))
      .when(companions, (el) => el.child(this.companions.render(t, this, cx)))
      .when(!companions, (el) => el.child(msgs.length > 0 || this.outbox.length > 0 ? this.list(t, msgs) : this.emptyState(t))
        .child(this.composer(t)));
  }
}
