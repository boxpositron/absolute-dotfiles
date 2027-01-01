// hud.js: the netrunner layout's Cyberpunk 2077 HUD look, drawn by the mods that import it while that layout shows
// (shared "layout"). Not a block prop: Herdr keeps a block's localStorage by its props, so a prop would part each mod
// from the state it saved. This file is the source; each other mod that draws the HUD keeps an identical copy, since
// Herdr loads no import from outside a mod's folder (sync them as the Herdr README says).
import { div, svg, PathBuilder, Background } from "gpui-kit";
import { h_flex } from "gpui-base";
import { shared, fonts, settings, layoutOptions } from "herdr";

// Dark ink for text on yellow and on filled frames, and the near-black plate under bars.
export const INK = "#05050b", PLATE = "#07060de6";

// The design scale every mod draws from (the Herdr README's "Design scale"): text sizes by role, one duration for a
// state change, and three periods for things that loop (spinners and working, attention pulses, background).
export const TEXT = { micro: 9, caption: 10, meta: 11, small: 12, body: 13, name: 14, title: 15, display: 18 };
export const MOTION = { state: 150 };
// Fixed heights by the job of the control: a count beside text, a state chip or tag, a compact button, a button,
// a list or menu row, a section head, a field, toolbar or card head, a panel header, a two-line row, a dialog header.
export const HEIGHT = { badge: 16, chip: 18, small: 20, control: 24, row: 28, head: 30, tool: 32, bar: 40, double: 44, dialog: 56 };
export const PERIOD = { quick: 900, pulse: 1600, slow: 2400 };
// The netrunner layout's HUD, unless its Look option is liquid glass: then the mods draw Herdr's plain look on the
// layout's glass panels.
export const isHud = () => shared("layout") === "netrunner" && layoutOptions().look !== "glass";
// That liquid glass look, where the few things that would shout over the glass (solid state colours, the red focus
// frame, strong space washes) are drawn as tints instead.
export const isGlass = () => shared("layout") === "netrunner" && layoutOptions().look === "glass";
export const mono = () => settings().font_family ?? "JetBrains Mono";

// The condensed face, close to the game's (Brewfile's font-rajdhani), else the terminal font.
let face = null;
export function display() {
  if (face === null) face = fonts().includes("Rajdhani") ? "Rajdhani" : "";
  return face || mono();
}

// Shapes painted behind an element's content, which must be relative: points in px from its top left, or "n%" of it.
export const layer = (builder, color) => window.paint_path(builder.build(), color).absolute().top(0).left(0).size_full();
export const fill = (polygons, color) => layer(polygons.reduce((b, p) => b.add_polygon(p, true), PathBuilder.fill()), color);
export const outline = (polygon, color) => layer(PathBuilder.stroke(1).add_polygon(polygon, true), color);
// A w x h frame with its top right and bottom left corners cut by c, inset so a 1 px stroke stays inside.
export const cut = (w, h, c, i = 0) => [[i, i], [w - c, i], [w - i, c], [w - i, h - i], [c, h - i], [i, h - c]];

// netrunner's liquid glass, which these helpers draw while the Look is glass, for the mods that have only the HUD look
// (the menus and toasts the layout's root names): a plate under a hairline white rim, with rounded corners and a line of
// light along its top edge. The plate is solid: overlays get no blur, so text behind a translucent one shows through.
export const GLASS = { plate: "#121933", rim: "#ffffff29", line: "#ffffff1f", hover: "#ffffff14" };
// How far content sits in from the edge of a glass card (radius 18) or bar (radius 14): past the curve, so nothing
// crowds a corner. The layout's terminal_padding under glass matches the card's.
export const INSET = { card: 20, bar: 18 };
const rect = () => PathBuilder.fill().move_to("0%", "0%").line_to("100%", "0%").line_to("100%", "100%").line_to("0%", "100%").close();
const gradient = (angle, from, to) => layer(rect(), Background.linear_gradient(angle, from, to));

// The top edge's light, as pieces to add to a relative element after its background: a faint band of reflection, and a
// 1 px line brightest in the middle that fades out before the corners (r, the element's radius).
export function sheen(r = 16) {
  return [
    div().absolute().top(1).left(r / 2).right(r / 2).h(36).child(gradient(180, "#ffffff07", "#ffffff00")),
    h_flex().absolute().top(0).left(r).right(r).h(1)
      .child(div().relative().flex_1().h_full().child(gradient(90, "#ffffff00", "#ffffff5c")))
      .child(div().relative().flex_1().h_full().child(gradient(90, "#ffffff5c", "#ffffff00"))),
  ];
}

// A glass plate behind an element's content, as pieces to add as its first children (it must be relative), its rim in
// <rim>.
export const glassPlate = (r = 16, rim = GLASS.rim) => [
  div().absolute().top(0).left(0).size_full().rounded(r).bg(GLASS.plate).border_1().border_color(rim).shadow_lg(),
  ...sheen(r),
];

// The same frame for an element of any size, as pieces to add as its first children (it must be relative): a fill
// and a 1 px line, each optional. Nothing else in the element may paint into its two cut corners. On glass it is a
// rounded box: a pill for a small one, softer corners for a large one.
export function frame(c, { bg = null, line = null } = {}) {
  if (isGlass()) {
    return [div().absolute().top(0).left(0).size_full().rounded(c <= 5 ? 6 : c + 4)
      .when(Boolean(bg), (el) => el.bg(bg)).when(Boolean(line), (el) => el.border_1().border_color(line))];
  }
  const at = () => div().absolute();
  const diagonal = (color) => layer(PathBuilder.stroke(1).move_to("0%", "0%").line_to("100%", "100%"), color);
  return [
    ...(bg ? [
      at().top(c).bottom(c).left(0).right(0).bg(bg),
      at().top(0).h(c).left(0).right(c).bg(bg),
      at().bottom(0).h(c).left(c).right(0).bg(bg),
      at().top(0).right(0).size(c).child(fill([[["0%", "0%"], ["0%", "100%"], ["100%", "100%"]]], bg)),
      at().bottom(0).left(0).size(c).child(fill([[["0%", "0%"], ["100%", "0%"], ["100%", "100%"]]], bg)),
    ] : []),
    ...(line ? [
      at().top(0).left(0).right(c).h(1).bg(line),
      at().top(c).bottom(0).right(0).w(1).bg(line),
      at().bottom(0).left(c).right(0).h(1).bg(line),
      at().top(0).bottom(c).left(0).w(1).bg(line),
      at().top(0).right(0).size(c).child(diagonal(line)),
      at().bottom(0).left(0).size(c).child(diagonal(line)),
    ] : []),
  ];
}

// A modal's own frame, for an overlay opened with frame: "none" (Herdr then draws no border, corners or shadow): the
// plate made solid, since modals stay opaque over the glass, and a pink line, its corners cut by c.
export const modalFrame = (t, c = 14) => (isGlass() ? glassPlate(16) : frame(c, { bg: PLATE.slice(0, 7), line: t.accent + "99" }));

// The HUD's own words, in capitals in the display face. Names people gave (tabs, sessions, files) keep their case. On
// glass, in their own case in the interface's face.
export const caps = (text, size = TEXT.body, weight = 600) => (isGlass()
  ? div().font_weight(weight).text_size(size).child(String(text))
  : div().font_family(display()).font_weight(weight).text_size(size).child(String(text).toUpperCase()));

// The HUD's spinner, in place of Herdr's round one: three alternate edges of a hexagon turning, in the state's colour.
// Only an svg element spins, and Herdr loads no image through the dotfiles link, so setup-mac.sh copies hud/spinner.svg
// into Herdr's folder as a real file.
export const spinner = (color, size = 12, period = PERIOD.quick) => svg("hud/spinner.svg").size(size).flex_none().text_color(color).spin(period);

export const slash = (color, h = 14) => (isGlass()
  ? div().w(1).h(h - 4).mx(4).flex_none().bg(color.slice(0, 7) + "4d")
  : div().relative().w(10).h(h).flex_none().child(layer(PathBuilder.stroke(1).move_to("100%", "0%").line_to("0%", "100%"), color)));

// A number in a cut-corner frame: cyan and outlined, or filled in its state colour with dark ink, pulsing when it
// needs you.
export function readout(t, n, { status = null, pulse = false, h = HEIGHT.chip } = {}) {
  const text = String(n), w = 12 + text.length * 8;
  // On glass, a squared block, steady: tinted cyan, or filled in the state colour with dark ink.
  if (isGlass()) {
    return div().h(h).min_w(h).px(5).flex_none().flex().items_center().justify_center().rounded(2).bg(status ?? t.working.slice(0, 7) + "1f")
      .child(div().font_family(mono()).font_weight(700).text_size(TEXT.body).text_color(status ? INK : t.working).child(text));
  }
  return div().relative().w(w).h(h).flex_none().flex().items_center().justify_center()
    .when(!status, (el) => el.child(fill([cut(w, h, 5)], t.working + "14")).child(outline(cut(w, h, 5, 0.5), t.working + "b3")))
    .when(Boolean(status), (el) => el.child(fill([cut(w, h, 5)], status).when(pulse, (s) => s.loop("opacity", { from: 0.45, to: 1, period: PERIOD.pulse }))))
    .child(div().relative().font_family(mono()).font_weight(700).text_size(TEXT.body).text_color(status ? INK : t.working).child(text));
}

// A button in a cut-corner frame: outlined in its tone (cyan by default), or yellow with dark ink when it is on or
// the main action. The caller adds its id's handlers.
export function button(t, id, text, { on = false, tone = null, icon = null, h = HEIGHT.control } = {}) {
  const line = tone ?? t.working;
  // On glass, a rounded button: a tinted fill of its tone when it is on or the main action, else a faint one.
  if (isGlass()) {
    const c = line.slice(0, 7);
    return h_flex().id(id).h(h).px(10).gap(6).flex_none().items_center().cursor_pointer().rounded(8)
      .bg(on ? c + "33" : "#ffffff0f").border_1().border_color(on ? c + "8c" : GLASS.line).text_color(on ? t.foreground : c)
      .hover((s) => s.bg(on ? c + "4d" : GLASS.hover).text_color(t.foreground))
      .when(Boolean(icon), (el) => el.child(icon))
      .child(div().text_size(TEXT.body).font_weight(600).child(String(text)));
  }
  return h_flex().id(id).relative().h(h).px(10).gap(6).flex_none().items_center().cursor_pointer()
    .children(frame(5, on ? { bg: t.blocked } : { bg: line + "14", line: line + "b3" }))
    .text_color(on ? INK : line)
    .hover((s) => (on ? s.opacity(0.85) : s.text_color(t.foreground)))
    .when(Boolean(icon), (el) => el.child(icon))
    .child(caps(text, TEXT.body, 700).relative());
}

export const title = (t, text, size = TEXT.title) => (isGlass()
  ? h_flex().items_center().flex_none().child(caps(text, size, 700).text_color(t.foreground))
  : h_flex().gap(8).items_center().flex_none()
    .child(div().w(4).h(size - 1).bg(t.blocked))
    .child(caps(text, size, 700).text_color(t.accent)));
