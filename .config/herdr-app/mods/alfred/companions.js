// companions.js: the Alfred tab's Companions view, from the hub's /v1/companions (contract version 1) with the tab's own
// pairing. It lists only the session companions Alfred can reach, each with its turns, its evidence and the controls
// the hub offers for it now, and opens the session with the hub's existing open route. It never starts a companion or
// shows another kind. The hub serves companions only while they are on: a 404, or another version, hides the view.
// Each companion keeps its own draft in the view's box, apart from the chat's.
import { div } from "gpui-kit";
import { v_flex, h_flex, Input, InputState } from "gpui-base";
import { TEXT, HEIGHT, frame, mono } from "./hud.js";

const VERSION = 1, TEXT_LIMIT = 4000, CHECKPOINT_LIMIT = 500;
const LIST_EVERY = 15000, IDLE_EVERY = 15000, BUSY_EVERY = 3000;
const CONTROLS = [["join", "Join"], ["claim", "Claim"], ["takeover", "Take over"], ["handback", "Hand back"], ["acknowledge", "Acknowledge"], ["pause", "Pause"], ["resume", "Resume"]];
const MODES = { autonomous: "On his own", together: "Together", manual: "By hand" };
const PENDING = { takeover: "Takeover in progress", handback: "Handed back, waiting to be acknowledged" };
const OPEN = new Set(["queued", "running", "paused"]);

const tint = (c, a) => (typeof c === "string" && c.length === 9 ? c.slice(0, 7) : c) + a;
const why = (e) => (e instanceof Error ? e.message : String(e));
const shown = (c) => c?.kind === "session" && c.reachable === true;
const word = (s) => (s ? s[0].toUpperCase() + s.slice(1) : "");
const uuid = () => globalThis.crypto?.randomUUID?.() ?? "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
  const r = Math.floor(Math.random() * 16);
  return (c === "x" ? r : (r & 3) | 8).toString(16);
});
const runningTurn = (turns) => [...(turns ?? [])].reverse().find((turn) => turn.state === "running");
// A session's running turn may already be executing on its machine, so only its waiting turns can be cancelled.
const cancellable = (item, turn) => OPEN.has(turn.state) && !(item.kind === "session" && turn.state === "running");
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
// When something happened, as its date and time of day on this Mac's clock: "18 Dec 14:32". The date is always there,
// so a companion that runs for days says which day.
const stamp = (at) => {
  const d = new Date(at);
  return `${d.getDate()} ${MONTHS[d.getMonth()]} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
};

function pendingNote(item) {
  const actions = item.actions ?? [];
  if (item.pending === "takeover") {
    if (actions.includes("acknowledge")) return "Takeover: acknowledge to take the work over.";
    if (actions.includes("checkpoint")) return "Takeover: write a checkpoint of where the work stands in the box.";
    return "Takeover: waiting for the running turn to settle.";
  }
  if (item.pending === "handback") return "Handed back: acknowledge it, then resume when ready.";
  return item.pending ? word(item.pending) : null;
}

function stateTone(t, state) {
  switch (state) {
    case "running": return t.working;
    case "blocked": case "failed": return t.blocked;
    case "done": return t.done;
    case "queued": case "paused": case "uncertain": return t.muted;
    default: return t.dim;
  }
}

export class Companions {
  // request(method, path, body) calls the hub with the tab's pairing; say(text, tone) shows a notice in the tab.
  constructor(request, say) {
    this.request = request;
    this.say = say;
    this.on = null;
    this.items = [];
    this.selected = null;
    this.detail = null;
    this.problem = null;
    this.loading = false;
    this.busy = new Set();
    this.unconfirmed = new Map();
    this.drafts = new Map();
    this.steer = false;
    this.listAt = 0;
    this.detailAt = 0;
    this.input = InputState.new({ placeholder: "Message the session \u00b7 Enter sends" });
  }

  tick(cx, { tabShown, open }) {
    if (this.loading) return;
    const now = Date.now();
    const turnOpen = this.detail?.turns?.some((turn) => OPEN.has(turn.state));
    if (this.on === null || (tabShown && now - this.listAt >= LIST_EVERY)) this.spawn(cx, () => this.refresh());
    else if (open && this.selected && now - this.detailAt >= (turnOpen ? BUSY_EVERY : IDLE_EVERY)) this.spawn(cx, () => this.load(this.selected));
  }

  spawn(cx, work) {
    this.loading = true;
    cx.spawn(async (cx) => {
      await work();
      this.loading = false;
      cx.notify();
    });
  }

  off() {
    this.on = false;
    this.items = [];
    this.selected = null;
    this.detail = null;
    this.unconfirmed.clear();
    this.drafts.clear();
    this.input.set_value("");
  }

  async refresh() {
    try {
      const data = await this.request("GET", "/v1/companions");
      if (data?.version !== VERSION || !Array.isArray(data.items)) this.off();
      else {
        this.on = true;
        this.items = data.items.filter(shown).sort((a, b) => b.updated_at - a.updated_at);
        this.problem = null;
        if (this.selected && !this.items.some((c) => c.id === this.selected)) this.close();
      }
    } catch (e) {
      if (e.status === 404) this.off();
      else this.problem = why(e);
    }
    this.listAt = Date.now();
  }

  async load(id) {
    try {
      const data = await this.request("GET", `/v1/companions/${encodeURIComponent(id)}`);
      if (data?.version !== VERSION) this.off();
      else if (!shown(data.item)) { if (this.selected === id) this.close(); }
      else this.apply(data);
    } catch (e) {
      if (e.status === 404) { if (this.selected === id) this.close(); }
      else this.problem = why(e);
    }
    this.detailAt = Date.now();
  }

  apply(data) {
    this.items = this.items.map((c) => (c.id === data.item.id ? data.item : c));
    if (this.selected === data.item.id) this.detail = data;
  }

  select(cx, id) {
    if (this.selected) this.drafts.set(this.selected, this.input.value());
    this.selected = id;
    this.detail = null;
    this.steer = false;
    this.input.set_value(this.drafts.get(id) ?? "");
    this.spawn(cx, () => this.load(id));
  }

  close() {
    if (this.selected) this.drafts.set(this.selected, this.input.value());
    this.selected = null;
    this.detail = null;
    this.input.set_value("");
  }

  act(cx, action, { text, turn, draft } = {}) {
    const item = this.detail?.item;
    if (!item || this.busy.has(item.id) || this.unconfirmed.has(item.id) || !item.actions?.includes(action)) return;
    this.send(cx, item.id, { version: VERSION, request_id: uuid(), revision: item.revision, action, ...(text ? { text } : {}), ...(turn ? { turn_id: turn } : {}) }, draft);
  }

  // After a lost answer the hub may or may not have the change, so only the same body (same request_id) goes again.
  // An answer clears the companion's draft only if it is still what was sent, wherever the view is by then.
  send(cx, id, body, draft) {
    this.busy.add(id);
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const data = await this.request("POST", `/v1/companions/${encodeURIComponent(id)}`, body);
        if (data?.version !== VERSION) {
          this.unconfirmed.set(id, { body, draft });
          this.say("Not confirmed: the hub's answer was unreadable, so it may have the change. Retry sends the same change again.", "blocked");
        } else {
          this.unconfirmed.delete(id);
          this.apply(data);
          if (draft !== undefined) this.clearDraft(id, draft);
        }
      } catch (e) {
        if (e.status === undefined) {
          this.unconfirmed.set(id, { body, draft });
          this.say("Not confirmed: the hub didn't answer. Retry sends the same change again.", "blocked");
        } else {
          this.unconfirmed.delete(id);
          this.say(e.data?.code === "revision_conflict" ? "It changed elsewhere. Check it and try again." : why(e), "blocked");
          await this.load(id);
        }
      }
      this.busy.delete(id);
      cx.notify();
    });
  }

  clearDraft(id, draft) {
    if (this.selected === id) {
      if (this.input.value() === draft) {
        this.input.set_value("");
        this.steer = false;
      }
    } else if (this.drafts.get(id) === draft) this.drafts.delete(id);
  }

  retry(cx, id) {
    const pending = this.unconfirmed.get(id);
    if (pending && !this.busy.has(id)) this.send(cx, id, pending.body, pending.draft);
  }

  // Forgets an unconfirmed change only once a read of the companion succeeds, and never sends it again. What the
  // companion shows can't prove the change was applied (the same text may be there from before), so the draft always
  // stays; only Retry, with the same request_id, confirms it. A failed read keeps the change unconfirmed, so nothing
  // else can be sent meanwhile.
  drop(cx, id) {
    const pending = this.unconfirmed.get(id);
    if (!pending || this.busy.has(id)) return;
    this.busy.add(id);
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const data = await this.request("GET", `/v1/companions/${encodeURIComponent(id)}`);
        if (data?.version !== VERSION) throw new Error("the hub's answer was unreadable");
        this.apply(data);
        this.unconfirmed.delete(id);
        this.say("Forgotten. Whether the hub applied it is unknown; your text is still in the box, and sending it again makes a new request.", "muted");
      } catch (e) {
        if (e.status === 404) {
          this.unconfirmed.delete(id);
          if (this.selected === id) this.close();
        } else this.say(`Couldn't check with the hub (${why(e)}), so the change stays unconfirmed. Retry is safe: the hub applies it at most once.`, "blocked");
      }
      this.busy.delete(id);
      cx.notify();
    });
  }

  submit(cx) {
    const item = this.detail?.item;
    if (!item) return;
    const actions = item.actions ?? [];
    const running = runningTurn(this.detail.turns);
    const canSteer = Boolean(running) && actions.includes("steer");
    if (!actions.includes("message") && !canSteer) {
      if (actions.includes("checkpoint")) this.checkpoint(cx);
      return;
    }
    const draft = this.input.value(), text = draft.trim();
    if (!text) return;
    if (text.length > TEXT_LIMIT) {
      this.say(`Keep it to ${TEXT_LIMIT} characters (${text.length} now); it's still in the box.`, "blocked");
      return;
    }
    const steering = canSteer && (this.steer || !actions.includes("message"));
    this.act(cx, steering ? "steer" : "message", { text, turn: steering ? running.id : undefined, draft });
  }

  checkpoint(cx) {
    const draft = this.input.value(), text = draft.trim();
    if (!text) this.say("Write where the work stands in the box, then Checkpoint.", "muted");
    else if (text.length > CHECKPOINT_LIMIT) this.say(`Keep the checkpoint note to ${CHECKPOINT_LIMIT} characters (${text.length} now); it's still in the box.`, "blocked");
    else this.act(cx, "checkpoint", { text, draft });
    cx.notify();
  }

  openSession(cx, item) {
    cx.spawn(async (cx) => {
      try {
        const result = await this.request("POST", `/v1/sessions/${encodeURIComponent(item.machine)}/${encodeURIComponent(item.sid)}/open`);
        this.say(result?.online === false ? "The Mac is offline; it opens when the Mac is back." : "Opening the session.", "done");
      } catch (e) {
        this.say(`Couldn't open it: ${why(e)}`, "blocked");
      }
      cx.notify();
    });
  }

  render(t, host, cx) {
    if (!this.selected) return this.list(t, host);
    const item = this.items.find((c) => c.id === this.selected) ?? this.detail?.item;
    return item ? this.view(t, host, item) : this.list(t, host);
  }

  box(t, host, tone, el) {
    return el.when(host.hud, (el) => el.relative().children(frame(6, { bg: tint(tone, "0d"), line: tint(tone, "66") })))
      .when(!host.hud, (el) => el.rounded(8).border_1().border_color(tint(tone, "59")).bg(t.surface));
  }

  list(t, host) {
    if (this.items.length === 0) {
      return v_flex().id("companions-empty").flex_1().items_center().justify_center().gap(8).px(24)
        .child(div().font_semibold().text_color(t.muted).child(this.problem ? "Can't read companions" : "No session companions"))
        .child(div().text_size(TEXT.small).text_color(t.muted).text_center()
          .child(this.problem ?? "The companions Alfred keeps for the sessions he can reach show here."));
    }
    return v_flex().id("companions-list").flex_1().min_h(0).px(8).py(8).gap(8).overflow_y_scrollbar()
      .children(this.items.map((c) => {
        const tone = stateTone(t, c.state);
        return this.box(t, host, c.pending ? t.blocked : tone, v_flex().id(`companion-${c.id}`).gap(4).px(10).py(8).cursor_pointer()
          .hover((s) => s.bg(tint(tone, "14")))
          .tooltip("Open this companion")
          .on_click((_e, cx) => this.select(cx, c.id)))
          .child(h_flex().relative().gap(6).items_center()
            .child(div().min_w(0).flex_1().truncate().font_semibold().child(c.title))
            .child(host.chip(t, word(c.state), tone)))
          .child(h_flex().relative().gap(6).items_center().text_size(TEXT.small).text_color(t.muted)
            .child(host.chip(t, c.machine ?? "session", t.accent))
            .child(div().child(MODES[c.mode] ?? word(c.mode)))
            .child(div().flex_1())
            .child(div().font_family(mono()).text_size(TEXT.meta).text_color(t.dim).child(stamp(c.updated_at))))
          .when(Boolean(c.pending), (el) => el.child(div().relative().text_size(TEXT.small).text_color(t.blocked).child(PENDING[c.pending] ?? word(c.pending))))
          .when(this.unconfirmed.has(c.id), (el) => el.child(div().relative().text_size(TEXT.small).text_color(t.blocked).child("Not confirmed: open it to retry")));
      }));
  }

  view(t, host, item) {
    const detail = this.detail?.item?.id === item.id ? this.detail : null;
    const actions = item.actions ?? [];
    const tone = stateTone(t, item.state);
    const turns = (detail?.turns ?? []).slice(-20);
    const controls = CONTROLS.filter(([action]) => actions.includes(action));
    const running = runningTurn(turns);
    const canWrite = actions.includes("message") || (actions.includes("steer") && Boolean(running));
    const canCheckpoint = actions.includes("checkpoint");
    const busy = this.busy.has(item.id);
    const unconfirmed = this.unconfirmed.get(item.id);
    const blocked = busy || Boolean(unconfirmed);
    const note = pendingNote(item);
    return v_flex().id("companion-view").flex_1().min_h(0)
      .child(v_flex().id("companion-body").flex_1().min_h(0).px(8).py(8).gap(8).overflow_y_scrollbar()
        .child(h_flex().gap(6).items_center()
          .child(host.button(t, "companion-back", "\u2039 All", { tone: t.muted }).on_click((_e, cx) => { this.close(); cx.notify(); }))
          .child(div().min_w(0).flex_1().truncate().font_semibold().child(item.title))
          .child(host.chip(t, word(item.state), tone)))
        .child(h_flex().gap(6).flex_wrap().items_center().text_size(TEXT.small).text_color(t.muted)
          .child(host.chip(t, item.machine ?? "session", t.accent))
          .child(div().child(MODES[item.mode] ?? word(item.mode)))
          .child(div().child(item.owner === "david" ? "You're driving" : "Alfred is driving"))
          .child(div().flex_1())
          .when(Boolean(item.machine && item.sid), (el) => el.child(host.button(t, "companion-open", "Open session", { tone: t.accent })
            .on_click((_e, cx) => this.openSession(cx, item)))))
        .when(Boolean(note), (el) => el.child(div().id("companion-pending").text_size(TEXT.small).text_color(t.blocked).child(note)))
        .when(actions.length === 0 && !item.pending, (el) => el.child(div().text_size(TEXT.small).text_color(t.muted)
          .child("Observing only: Alfred watches this session and can't act on it from here.")))
        .when(Boolean(unconfirmed), (el) => el.child(this.box(t, host, t.blocked, h_flex().gap(6).px(10).py(6).items_center())
          .child(div().relative().min_w(0).flex_1().text_size(TEXT.small).text_color(t.blocked)
            .child("Not confirmed: the hub may or may not have your last change. Retry is safe (applied at most once) and confirms it; Forget keeps your text and can't undo a change already applied."))
          .child(host.button(t, "companion-retry", "Retry", { tone: t.accent, on: true, busy }).relative()
            .when(!busy, (el) => el.on_click((_e, cx) => this.retry(cx, item.id))))
          .child(host.button(t, "companion-drop", "Forget", { tone: t.blocked }).relative()
            .when(!busy, (el) => el.on_click((_e, cx) => this.drop(cx, item.id))))))
        .when(controls.length > 0, (el) => el.child(h_flex().gap(4).flex_wrap().children(controls.map(([action, label]) =>
          host.button(t, `companion-${action}`, label, { tone, busy })
            .when(!blocked, (el) => el.on_click((_e, cx) => this.act(cx, action)))))))
        .child(host.label(t, "Turns", t.dim))
        .when(turns.length === 0, (el) => el.child(div().text_size(TEXT.small).text_color(t.muted).child(detail ? "No turns yet" : "Loading\u2026")))
        .children(turns.map((turn) => this.box(t, host, stateTone(t, turn.state), v_flex().id(`turn-${turn.id}`).gap(4).px(10).py(8))
          .child(h_flex().relative().gap(6).items_center()
            .child(host.chip(t, turn.state === "uncertain" ? "Not sure it ran" : word(turn.state), stateTone(t, turn.state)))
            .child(div().flex_1())
            .child(div().font_family(mono()).text_size(TEXT.meta).text_color(t.dim).child(stamp(turn.at))))
          .child(div().relative().text_size(TEXT.body).text_color(t.foreground).child(turn.text))
          .when(Boolean(turn.reply), (el) => el.child(div().relative().pl(8).border_l(2).border_color(tint(t.accent, "80"))
            .text_size(TEXT.body).text_color(t.muted).child(turn.reply)))
          .when(actions.includes("cancel") && cancellable(item, turn), (el) => el.child(h_flex().relative()
            .child(host.button(t, `turn-cancel-${turn.id}`, "Cancel turn", { tone: t.blocked })
              .when(!blocked, (el) => el.on_click((_e, cx) => this.act(cx, "cancel", { turn: turn.id }))))))))
        .when((detail?.evidence?.length ?? 0) > 0, (el) => el.child(host.label(t, "Evidence", t.dim))
          .children(detail.evidence.map((line, i) => div().id(`evidence-${i}`).font_family(mono()).text_size(TEXT.small).text_color(t.muted).child(line)))))
      .when(canWrite || canCheckpoint, (el) => el.child(v_flex().flex_none().px(8).pt(6).pb(8).gap(6).border_t(1).border_color(host.hud ? tint(t.accent, "33") : t.border)
        .when(Boolean(host.notice), (el) => el.child(host.noticeBar(t)))
        .when(!canWrite, (el) => el.child(host.label(t, `Checkpoint note, up to ${CHECKPOINT_LIMIT} characters \u00b7 Enter saves`, t.dim)))
        .when(Boolean(running) && actions.includes("steer") && actions.includes("message"), (el) => el.child(h_flex().gap(6).items_center()
          .child(host.button(t, "companion-steer", this.steer ? "Steering the running turn" : "Steer the running turn", { tone: t.working, on: this.steer })
            .on_click((_e, cx) => { this.steer = !this.steer; cx.notify(); }))))
        .child(h_flex().h(HEIGHT.tool).pl(10).pr(6).gap(6).items_center()
          .when(host.hud, (el) => el.relative().children(frame(6, { bg: tint(t.accent, "0d"), line: tint(t.accent, "b3") })))
          .when(!host.hud, (el) => el.rounded(8).border_1().border_color(tint(t.accent, "99")).bg(t.background))
          .child(Input.new(this.input).relative().flex_1().h_full().text_size(TEXT.body).text_color(t.foreground))
          .when(canWrite && canCheckpoint, (el) => el.child(host.button(t, "companion-checkpoint", "Checkpoint", { tone: t.muted }).relative()
            .when(!blocked, (el) => el.on_click((_e, cx) => this.checkpoint(cx)))))
          .child(host.button(t, "companion-send", busy ? "Sending" : !canWrite ? "Checkpoint" : running && this.steer ? "Steer" : "Send", { on: true, busy }).relative()
            .when(!blocked, (el) => el.on_click((_e, cx) => this.submit(cx)))))))
      .when(!canWrite && !canCheckpoint && Boolean(host.notice), (el) => el.child(div().flex_none().px(8).pb(8).child(host.noticeBar(t))));
  }
}
