// diagram: the pictures agents draw to explain things, from herdr-diagram (~/.local/bin; the design is
// docs/specs/2026-11-28-herdr-diagram-design.md in the dotfiles), shown in a popup over the window.
//
// A hidden copy beside the status bar (props {headless: true}) watches ~/.config/herdr-app/diagrams/, where
// herdr-diagram renames each diagram's folder into place once its renders and meta.json are written. A new one with
// show set opens the popup when the window is active and the pane Herdr shows (shared "tmux.where") drew it, on the
// same machine; otherwise it posts a toast whose Open runs diagram.open-<id>. diagram.open (keys.json: cmd-alt-d) opens
// the newest, diagram.open-<id> one by its id (`herdr-diagram open <id>`, the toast). Only the hidden copy takes them.
//
// The popup (props {id}): the kind, the title, who drew it (tmux session and window, another machine's name in yellow)
// and when; the picture fitted, never past actual size (an explainer, which is read, at its width from the top), zoomed
// with - + 0 F and panned by scrolling, or its source,
// read-only (S); the note under it; the same session's diagrams along the bottom, oldest first (left and right step
// through them). Copy image (C) puts the PNG on the clipboard, Light (L) shows the light look, drawn the first time by
// `herdr-diagram export <id> --light`; Reveal and Open hand the PNG to Finder and its default app. Esc closes it.

import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex, TextView, Editor, EditorState } from "gpui-base";
import { exec, home, appHome, theme, props, settings, fonts, shared, readTextFile, notify, openOverlay, closeOverlay, nextCommand, watchFolder, window } from "herdr";
import { INK, PLATE, isHud, display, frame, modalFrame, caps, button as hudButton, TEXT, HEIGHT } from "./hud.js";

// Another machine's things, as the Agents tree marks them.
const REMOTE = "#fcee0a";
const POPUP = { width: 0.94, height: 0.92 };
const ID = /^\d{8}-\d{6}-[0-9a-f]{4}$/;
const EXT = { mermaid: "mmd", ascii: "txt", markdown: "md", "vega-lite": "vl.json", dot: "dot", svg: "svg" };
const LANG = { mermaid: "text", ascii: "text", markdown: "markdown", "vega-lite": "json", dot: "text", svg: "html" };
const LABEL = { mermaid: "Mermaid", ascii: "ASCII", markdown: "Explainer", "vega-lite": "Chart", dot: "Graphviz", svg: "SVG" };
const ZOOM_STEPS = [0.1, 0.25, 0.33, 0.5, 0.67, 0.75, 1, 1.25, 1.5, 2, 3, 4];
// The margin around the picture, and the room its floating zoom bar takes at the bottom.
const PAD = 20;
const ZOOM_BAR = 44;
const HISTORY = 12;
const THUMB = { w: 112, h: 64 };

const root = () => `${appHome()}/diagrams`;
// A modal fills with the theme's background without its alpha: netrunner's frosted glass clears that colour.
const solid = (c) => (typeof c === "string" && c.length === 9 ? c.slice(0, 7) : c);
const pad2 = (n) => String(n).padStart(2, "0");
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
function when(ms) {
  const d = new Date(ms), time = `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  return d.toDateString() === new Date().toDateString() ? time : `${d.getDate()} ${MONTHS[d.getMonth()]} ${time}`;
}

let monoCache = null;
const monoFont = () => {
  const want = String(settings().font_family ?? "");
  if (monoCache?.want !== want) {
    const have = new Set(fonts());
    monoCache = { want, font: [want, "JetBrains Mono", "Menlo"].find((f) => f && have.has(f)) ?? "Menlo" };
  }
  return monoCache.font;
};

function codeState(lang, value) {
  const t = theme();
  const opts = { readonly: true, value, font_family: monoFont(), font_size: 13, line_numbers: true, folding: false, soft_wrap: false,
    syntax: { keyword: t.ansi5, string: t.ansi2, comment: t.dim, function: t.ansi4, type: t.ansi3, number: t.ansi1, constant: t.ansi6,
      ...(isHud() ? { line_number: t.dim } : {}) } };
  try { return EditorState.new({ ...opts, language: lang }); } catch { return EditorState.new({ ...opts, language: "text" }); }
}

// Where one side of the picture, `len` px long, sits in a viewport side of `area` px with the fraction `f` of it at the
// viewport's centre, between margins `start` and `end` (the preview's rule): one that fits is centred, a larger one is
// clamped so no gap opens inside the margins, and f is corrected to match.
function place(len, area, f, start, end) {
  const room = area - start - end;
  if (len <= room) return { pos: Math.round(start + (room - len) / 2), f: 0.5 };
  const pos = Math.min(start, Math.max(area - end - len, area / 2 - f * len));
  return { pos: Math.round(pos), f: (area / 2 - pos) / len };
}

// The open popup's overlay, shared by every copy (they share this module), so a new diagram replaces it.
let popup = null;
function openPopup(id) {
  if (popup) closeOverlay(popup);
  popup = openOverlay({ mod: "diagram", kind: "dialog", frame: "none", ...POPUP, props: { id } });
}

async function ids() {
  const r = await exec("ls", ["-1", root()]).catch(() => null);
  return (r?.stdout ?? "").split("\n").filter((n) => ID.test(n)).sort().reverse();
}

async function readMeta(id) {
  try { return JSON.parse(await readTextFile(`${root()}/${id}/meta.json`)); } catch { return null; }
}

export default class Diagram extends View {
  init(_props, cx) {
    const p = props() ?? {};
    this.headless = Boolean(p.headless);
    if (this.headless) return this.watch(cx);
    this.meta = null;
    this.look = "dark";
    this.mode = "picture";
    this.code = null;
    this.busy = null;
    this.history = [];
    // The picture's zoom ("fit", a scale, or null: fitted, never past actual size), the fraction of it at the view's
    // centre, and the view's size.
    this.zoom = null;
    this.focus = { x: 0.5, y: 0.5 };
    this.area = null;
    this.handle = cx.focus_handle();
    // A dialog doesn't take the keyboard by itself.
    cx.timer.after(60, () => this.handle.focus());
    this.show(p.id, cx);
  }

  async close() {
    this.closed = true;
    this.code?.release();
    this.code = null;
    if (popup && popup === props()?.overlay) popup = null;
  }

  // The hidden copy: what arrives in the store, and the commands.
  watch(cx) {
    cx.spawn(async () => {
      await exec("mkdir", ["-p", root()]).catch(() => null);
      const known = new Set(await ids());
      for (;;) {
        await watchFolder(root());
        for (const id of await ids()) {
          if (known.has(id)) continue;
          known.add(id);
          this.arrive(await readMeta(id));
        }
      }
    });
    cx.spawn(async () => {
      for (;;) {
        const c = await nextCommand();
        const id = c === "open" ? (await ids())[0] : c.startsWith("open-") ? c.slice(5) : null;
        if (id && ID.test(id)) openPopup(id);
      }
    });
  }

  arrive(meta) {
    if (!meta?.show || meta.error) return;
    const w = shared("tmux.where");
    if (window()?.active && w?.pane && meta.pane === w.pane && (w.on || "") === (meta.machine || "")) return openPopup(meta.id);
    notify({ title: `${meta.session ?? "An agent"} drew a diagram`, body: meta.title, level: "info", action: { name: `diagram.open-${meta.id}` } });
  }

  show(id, cx) {
    cx.spawn(async (cx) => {
      const meta = await readMeta(id);
      if (this.closed) return;
      this.id = id;
      this.meta = meta;
      if (!meta?.looks?.[this.look]) this.look = meta?.looks?.dark ? "dark" : "light";
      this.zoom = null;
      this.focus = { x: 0.5, y: meta?.kind === "markdown" ? 0 : 0.5 };
      if (meta && this.mode === "source") await this.loadSource();
      cx.notify();
      if (meta && !this.history.some((m) => m.id === id)) {
        this.history = await this.siblings(meta);
        cx.notify();
      }
    });
  }

  // The same session's diagrams on the same machine, newest first, this one among them.
  async siblings(meta) {
    const out = [];
    for (const id of (await ids()).slice(0, 80)) {
      const m = id === meta.id ? meta : await readMeta(id);
      if (m && !m.error && m.session === meta.session && (m.machine || "") === (meta.machine || "")) out.push(m);
      if (out.length >= HISTORY) break;
    }
    return out;
  }

  // Older (1) or newer (-1) among the session's diagrams.
  step(dir, cx) {
    const i = this.history.findIndex((m) => m.id === this.id), next = this.history[i + dir];
    if (i >= 0 && next) this.show(next.id, cx);
  }

  async loadSource() {
    const text = await readTextFile(`${root()}/${this.id}/source.${EXT[this.meta.kind] ?? "txt"}`).catch(() => "");
    this.code?.release();
    this.code = codeState(LANG[this.meta.kind] ?? "text", text);
  }

  toggleSource(cx) {
    if (!this.meta) return;
    cx.spawn(async (cx) => {
      if (this.mode === "picture") await this.loadSource();
      this.mode = this.mode === "picture" ? "source" : "picture";
      cx.notify();
    });
  }

  toggleLight(cx) {
    const next = this.look === "dark" ? "light" : "dark";
    if (!this.meta || this.busy) return;
    cx.spawn(async (cx) => {
      if (!this.meta.looks[next]) {
        this.busy = `Drawing the ${next} look\u2026`;
        cx.notify();
        const r = await exec(`${home()}/.bun/bin/bun`, [`${home()}/.local/bin/herdr-diagram`, "export", this.id, ...(next === "light" ? ["--light"] : [])], { timeout: 120000 })
          .catch((e) => ({ code: -1, stderr: String(e?.message ?? e) }));
        this.busy = null;
        if (r.code !== 0) {
          notify({ title: `Couldn't draw the ${next} look`, body: (r.stderr ?? "").trim().split("\n").pop(), level: "error" });
          return cx.notify();
        }
        this.meta = (await readMeta(this.id)) ?? this.meta;
      }
      this.look = next;
      this.zoom = null;
      this.focus = { x: 0.5, y: 0.5 };
      cx.notify();
    });
  }

  png() {
    const l = this.meta?.looks?.[this.look];
    return l ? `${root()}/${this.id}/${l.png}` : null;
  }

  copyImage() {
    const f = this.png();
    if (!f) return;
    exec("osascript", ["-e", `set the clipboard to (read (POSIX file ${JSON.stringify(f)}) as \u00abclass PNGf\u00bb)`])
      .then((r) => notify(r.code === 0 ? { title: "Copied the image", level: "success", timeout: 1500 } : { title: "Couldn't copy the image", body: r.stderr.trim(), level: "error" }))
      .catch(() => notify({ title: "Couldn't copy the image", level: "error" }));
  }

  copyPath(cx) {
    const f = this.png();
    if (!f) return;
    cx.write_to_clipboard(f);
    notify({ title: "Copied the path", level: "success", timeout: 1500 });
  }

  reveal() {
    const f = this.png();
    if (f) exec("open", ["-R", f]).catch(() => null);
  }

  openDefault() {
    const f = this.png();
    if (f) exec("open", [f]).catch(() => null);
  }

  dismiss() {
    const overlay = props()?.overlay;
    if (overlay) closeOverlay(overlay);
  }

  scale(look) {
    const a = this.area;
    if (!a) return null;
    const across = (a.width - 2 * PAD) / look.w, fit = Math.min(across, (a.height - 2 * PAD - ZOOM_BAR) / look.h), z = this.zoom;
    const s = typeof z === "number" ? z : z === "fit" ? fit : Math.min(1, this.meta?.kind === "markdown" ? across : fit);
    return { s: Math.max(0.01, s), fit };
  }

  // The focus set to what the view shows now, so the next zoom grows from the middle of the view.
  settle(look, now) {
    const a = this.area, w = Math.max(1, Math.round(look.w * now.s)), h = Math.max(1, Math.round(look.h * now.s));
    this.focus = { x: place(w, a.width, this.focus.x, PAD, PAD).f, y: place(h, a.height, this.focus.y, PAD, PAD + ZOOM_BAR).f };
  }

  zoomStep(dir, cx) {
    const look = this.meta?.looks?.[this.look], now = look && this.scale(look);
    if (!now || this.mode !== "picture") return;
    this.settle(look, now);
    const up = ZOOM_STEPS.find((z) => z > now.s * 1.001), down = ZOOM_STEPS.filter((z) => z < now.s * 0.999).pop();
    this.zoom = dir > 0 ? (up ?? ZOOM_STEPS[ZOOM_STEPS.length - 1]) : (down ?? ZOOM_STEPS[0]);
    cx.notify();
  }

  setZoom(zoom, cx) {
    const look = this.meta?.looks?.[this.look], now = look && this.scale(look);
    if (!now || this.mode !== "picture") return;
    this.settle(look, now);
    this.zoom = zoom;
    cx.notify();
  }

  key(e, cx) {
    const k = e.keystroke, ch = e.key_char ?? e.key;
    const plain = !e.modifiers.platform && !e.modifiers.control && !e.modifiers.alt;
    if (k === "escape") this.dismiss();
    else if (k === "left" || k === "right") this.step(k === "left" ? 1 : -1, cx);
    else if (plain && (ch === "+" || ch === "=")) this.zoomStep(1, cx);
    else if (plain && (ch === "-" || ch === "_")) this.zoomStep(-1, cx);
    else if (plain && ch === "0") this.setZoom(1, cx);
    else if (plain && ch === "f") this.setZoom("fit", cx);
    else if (plain && ch === "s") this.toggleSource(cx);
    else if (plain && ch === "l") this.toggleLight(cx);
    else if (plain && ch === "c" && this.mode === "picture") this.copyImage();
    else return;
    cx.stop_propagation();
  }

  // ---- drawing ------------------------------------------------------------

  button(t, id, label, tip, act, on = false) {
    if (this.hud) return hudButton(t, id, label, { on, h: HEIGHT.control }).tooltip(tip).on_click((_e, cx) => act(cx));
    return div().id(id).h(HEIGHT.control).px(10).flex().flex_none().items_center().rounded(6).cursor_pointer().text_size(TEXT.small)
      .text_color(on ? t.foreground : t.muted).when(on, (el) => el.bg(t.selected))
      .hover((s) => s.bg(on ? t.selected : t.hover).text_color(t.foreground))
      .tooltip(tip).on_click((_e, cx) => act(cx)).child(label);
  }

  header(t, m) {
    const look = m?.looks?.[this.look], kind = LABEL[m?.kind] ?? "Diagram";
    const chip = this.hud
      ? h_flex().relative().h(HEIGHT.chip).px(8).flex_none().items_center().text_color(INK).children(frame(4, { bg: t.working })).child(caps(kind, TEXT.small, 700).relative())
      : div().h(HEIGHT.chip).px(8).flex().flex_none().items_center().rounded(5).bg(t.working + "26").text_color(t.working)
        .font_family(monoFont()).text_size(TEXT.meta).font_bold().child(kind.toUpperCase());
    const who = [m?.session, m?.window && m.window !== m.session ? m.window : null].filter(Boolean).join(" \u00b7 ");
    return h_flex().flex_none().px(this.hud ? 24 : 16).pt(this.hud ? 16 : 12).pb(10).gap(12).items_center()
      .border_b(1).border_color(this.hud ? t.accent + "40" : t.border)
      .child(v_flex().flex_1().min_w(0).gap(4)
        .child(h_flex().gap(10).items_center().min_w(0)
          .child(chip)
          .child(div().flex_1().min_w(0).truncate().text_color(t.foreground)
            .when(this.hud, (el) => el.font_family(display()).font_weight(600).text_size(TEXT.display))
            .when(!this.hud, (el) => el.font_semibold().text_size(TEXT.title))
            .child(m?.title ?? "Diagram")))
        .child(h_flex().gap(8).items_center().font_family(monoFont()).text_size(TEXT.meta).text_color(t.dim)
          .when(Boolean(who), (el) => el.child(div().text_color(t.muted).child(who)))
          .when(Boolean(m?.machine), (el) => el.child(div().text_color(REMOTE).child(m.machine)))
          .when(Boolean(m), (el) => el.child(div().child(when(m.createdAt))))
          .when(Boolean(look), (el) => el.child(div().child(`${look.w}\u00d7${look.h}`)))))
      .child(h_flex().flex_none().gap(6).items_center()
        .child(this.button(t, "dg-copy", "Copy image", "Put the PNG on the clipboard (C)", () => this.copyImage()))
        .child(this.button(t, "dg-path", "Copy path", "Copy the PNG's path", (cx) => this.copyPath(cx)))
        .child(this.button(t, "dg-light", "Light", this.look === "light" ? "Back to the dark look (L)" : "The light look, for sharing (L)", (cx) => this.toggleLight(cx), this.look === "light"))
        .child(this.button(t, "dg-source", "Source", this.mode === "source" ? "Back to the picture (S)" : "The source it was drawn from (S)", (cx) => this.toggleSource(cx), this.mode === "source"))
        .child(this.button(t, "dg-reveal", "Reveal", "Show the PNG in Finder", () => this.reveal()))
        .child(this.button(t, "dg-open", "Open", "Open the PNG in its default app", () => this.openDefault()))
        .child(div().id("dg-close").size(26).flex().flex_none().items_center().justify_center().rounded(this.hud ? 0 : 6).cursor_pointer()
          .hover((s) => s.bg(t.hover)).tooltip("Close (Esc)").on_click(() => this.dismiss())
          .child(svg("mods/workspace-chrome/x.svg").size(14).text_color(t.dim))));
  }

  // The picture at its zoom in a viewport of its own, panned by the scroll wheel (GPUI's scroll areas can't be moved
  // from code). The viewport measures itself, so Fit leaves the header, note and zoom bar clear.
  picture(t, look) {
    const a = this.area, z = a ? this.scale(look) : null;
    const w = z ? Math.max(1, Math.round(look.w * z.s)) : 0, h = z ? Math.max(1, Math.round(look.h * z.s)) : 0;
    const x = z && place(w, a.width, this.focus.x, PAD, PAD), y = z && place(h, a.height, this.focus.y, PAD, PAD + ZOOM_BAR);
    return div().id("dg-picture").relative().flex_1().min_h(0).overflow_hidden()
      .on_size_change((s, cx) => {
        if (this.area && Math.abs(this.area.width - s.width) < 1 && Math.abs(this.area.height - s.height) < 1) return;
        this.area = s;
        cx.notify();
      })
      .on_scroll_wheel((e, cx) => {
        if (!z) return;
        const fx = place(w, a.width, this.focus.x - e.delta.x / w, PAD, PAD).f, fy = place(h, a.height, this.focus.y - e.delta.y / h, PAD, PAD + ZOOM_BAR).f;
        if (fx === this.focus.x && fy === this.focus.y) return;
        this.focus = { x: fx, y: fy };
        cx.notify();
      })
      .when(Boolean(z), (el) => el
        .child(div().absolute().left(x.pos).top(y.pos).w(w).h(h).when(!this.hud, (d) => d.rounded(6)).overflow_hidden()
          .child(image(`diagrams/${this.id}/${look.png}`).w(w).h(h)))
        .child(this.zoomBar(t, z)))
      .when(Boolean(this.busy), (el) => el.child(h_flex().absolute().top(12).left(0).right(0).justify_center()
        .child(div().px(12).py(6).bg(solid(t.background)).border_1().border_color(t.working + "80").text_size(TEXT.small).text_color(t.working).child(this.busy))));
  }

  zoomBar(t, z) {
    const zoom = this.zoom;
    const button = (id, label, tip, on, act) => (this.hud
      ? hudButton(t, id, label, { on, h: HEIGHT.control }).min_w(26).justify_center()
      : div().id(id).h(HEIGHT.control).min_w(26).px(8).flex_none().flex().items_center().justify_center()
        .rounded(6).cursor_pointer().text_size(TEXT.small).text_color(on ? t.foreground : t.muted).when(on, (el) => el.bg(t.selected))
        .hover((s) => s.bg(on ? t.selected : t.hover)).child(label))
      .tooltip(tip).on_click((_e, cx) => act(cx));
    return h_flex().absolute().left(0).right(0).bottom(12).justify_center()
      .child(h_flex().id("dg-zoom").flex_none().items_center().gap(this.hud ? 4 : 2)
        .when(!this.hud, (el) => el.p(4).rounded(9).bg(t.surface).border_1().border_color(t.border).shadow_lg())
        .when(this.hud, (el) => el.relative().p(6).children(frame(8, { bg: PLATE, line: t.working + "80" })))
        .child(button("dg-zoom-out", "\u2212", "Zoom out (-)", false, (cx) => this.zoomStep(-1, cx)))
        .child(button("dg-zoom-actual", `${Math.round(z.s * 100)}%`, "Actual size (0)", Math.abs(z.s - 1) < 0.001, (cx) => this.setZoom(1, cx)).min_w(52))
        .child(button("dg-zoom-in", "+", "Zoom in (+)", false, (cx) => this.zoomStep(1, cx)))
        .child(div().w(1).h(14).mx(4).bg(this.hud ? t.accent + "59" : t.border))
        .child(button("dg-zoom-fit", "Fit", "Zoom to fit: the whole picture (F)", zoom === "fit" || (z.fit < 1 && Math.abs(z.s - z.fit) < 0.001), (cx) => this.setZoom("fit", cx))));
  }

  note(t, text) {
    return div().id("dg-note").flex_none().max_h(150).overflow_hidden().px(this.hud ? 24 : 16).py(10)
      .border_t(1).border_color(this.hud ? t.accent + "33" : t.border)
      .child(TextView.markdown("dg-note-text", text).selectable().w_full().text_size(TEXT.body));
  }

  // The session's diagrams, oldest first, this one outlined. The scrolling row sits in a box of fixed height: a scroll
  // area left to size itself takes all the room the picture should have.
  strip(t) {
    return div().flex_none().h(THUMB.h + 54).border_t(1).border_color(this.hud ? t.accent + "33" : t.border)
      .child(h_flex().id("dg-strip").size_full().px(this.hud ? 24 : 16).py(10).gap(10).items_start().overflow_x_scrollbar()
      .children([...this.history].reverse().map((m) => {
        const l = m.looks.dark ?? m.looks.light, on = m.id === this.id;
        const s = Math.min(THUMB.w / l.w, THUMB.h / l.h), w = Math.max(1, Math.round(l.w * s)), h = Math.max(1, Math.round(l.h * s));
        return v_flex().id(`dg-h-${m.id}`).flex_none().w(THUMB.w + 10).gap(4).cursor_pointer()
          .tooltip(`${m.title} \u00b7 ${when(m.createdAt)}`).on_click((_e, cx) => this.show(m.id, cx))
          .child(div().w(THUMB.w + 10).h(THUMB.h + 10).flex().items_center().justify_center().bg(solid(t.background))
            .border_1().border_color(on ? t.accent : this.hud ? t.accent + "33" : t.border).when(!this.hud, (d) => d.rounded(6))
            .hover((st) => st.border_color(on ? t.accent : t.working))
            .child(image(`diagrams/${m.id}/${l.png}`).w(w).h(h)))
          .child(div().w_full().truncate().text_size(TEXT.meta).text_color(on ? t.foreground : t.dim).child(m.title));
      })));
  }

  render(cx) {
    if (this.headless) return div();
    const t = theme(), m = this.meta, look = m?.looks?.[this.look];
    this.hud = isHud();
    const body = !m
      ? v_flex().flex_1().items_center().justify_center().text_color(t.muted).child(this.id ? `There's no diagram ${this.id}.` : "")
      : this.mode === "source"
        ? div().flex_1().min_h(0).px(8).py(8).child(this.code ? Editor.new(this.code).size_full() : div())
        : look ? this.picture(t, look) : div().flex_1();
    return v_flex().id("diagram").track_focus(this.handle).size_full().min_h(0).overflow_hidden().text_color(t.foreground).text_size(TEXT.body)
      .when(this.hud, (el) => el.relative().p(1).children(modalFrame(t, 16)))
      .when(!this.hud, (el) => el.rounded(12).bg(solid(t.background)).border_1().border_color(t.accent + "99").shadow_2xl())
      .on_mouse_down("left", () => this.handle.focus())
      .on_key_down((e, cx) => this.key(e, cx))
      .child(this.header(t, m))
      .child(body)
      .when(Boolean(m?.note) && this.mode === "picture", (el) => el.child(this.note(t, m.note)))
      .when(this.history.length > 1, (el) => el.child(this.strip(t)));
  }
}
