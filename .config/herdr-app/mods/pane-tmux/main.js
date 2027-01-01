// A pane's header, for layouts that frame their panes:
//   { "tab": "active", "pane": { "header": { "content": { "mod": "pane" } } } }
// Shows the program's icon (the app's program table), the agent's name or
// the terminal's title, the folder, and the agent's status; buttons split, zoom and close
// this pane. Props from the app: { pane, terminal }. Click: focus the pane.
// pane-tmux: Herdr's `pane` (base/pane.js; herdr-tmux-update merges Herdr's later changes in). A
// tmux client's own folder is only where `tmux attach` started, so the folder is the one of the tmux
// pane it shows, which tmux-context publishes in shared "tmux.panes". A tmux client's header names its
// tmux session instead of the program and folder (tmux's own bar shows nothing in Herdr).

import { View, div, svg, image } from "gpui-kit";
import { h_flex } from "gpui-base";
import { panes, props, run, theme, home, layout, shared } from "herdr";
import { isHud, isGlass, spinner, TEXT, PERIOD, HEIGHT, INSET } from "./hud.js";

// Match the first visible tab frame, including the active child of a stack.
function paneFrame(node) {
  if (!node || node.hidden) return null;
  if (node.content?.tab && node.content.pane) return node.content.pane;
  let children = node.children ?? [];
  if (node.type === "stack") {
    const visible = children.filter(child => !child.hidden);
    children = [visible.find(child => child.id === node.active) ?? visible[0]];
  }
  for (const child of children) {
    const frame = paneFrame(child);
    if (frame) return frame;
  }
  return null;
}

function icon(p, size, color) {
  if (!p?.icon) return null;
  return p.tint ? svg(p.icon).size(size).flex_none().text_color(color) : image(p.icon).w(size).h(size).flex_none();
}

function folder(cwd) {
  if (!cwd) return "";
  const h = home();
  return cwd === h ? "~" : cwd.startsWith(h + "/") ? "~" + cwd.slice(h.length) : cwd;
}

export default class Pane extends View {
  init() { this.hovered = false; }

  me() {
    return panes().find((p) => p.pane === props()?.pane);
  }

  button(t, id, icon, command, args) {
    return div()
      .id(id)
      .p(4)
      .rounded(4)
      .text_color(t.dim)
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .on_click((_e, cx) => {
        cx.stop_propagation();
        run(command, args);
      })
      .child(svg(`mods/pane/${icon}.svg`).size(14));
  }

  render(cx) {
    const t = theme();
    const p = this.me();
    if (!p) return div();
    const tmux = p.terminal ? shared("tmux.panes")?.[p.terminal] : null;
    const name = tmux?.session || ((p.program?.agent || p.program?.shell) && p.program.name) || p.title || p.program?.name || "shell";
    const pic = icon(p.program, 14, t.dim);
    const st = p.status;
    const pane = p.pane;
    const bottom = paneFrame(layout())?.header?.position === "bottom";
    // On netrunner's glass the header sits on the terminal's flat pane, square and unframed as on the HUD: no fill and a
    // hairline under it.
    const glass = isGlass();
    return h_flex()
      .id(`pane-head-${pane}`)
      .relative()
      .size_full()
      .px(glass ? INSET.card : 10)
      .gap(8)
      .items_center()
      .when(!glass, el => el.bg(t.background))
      .when(bottom, el => el.border_t(1))
      .when(!bottom, el => el.border_b(1))
      .border_color(glass ? "#ffffff14" : t.border)
      .text_size(TEXT.small)
      .on_hover((hovered, cx) => { this.hovered = hovered; cx.notify(); })
      .on_click(() => run("pane.focus", { pane }))
      .when(Boolean(pic), (el) => el.child(pic))
      .child(div().flex_none().truncate().max_w(260).font_medium().text_color(t.foreground).child(name))
      .child(div().flex_1().truncate().text_color(t.dim).child(tmux?.session ? "" : folder(tmux?.cwd || p.cwd)))
      .when(st === "working", el => el.child((isHud() || isGlass()) ? spinner(t.working, 12, PERIOD.quick) : svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().text_color(t.working).spin(PERIOD.quick)))
      .when(st === "blocked", el => el.child(div().flex_none().px(6).h(HEIGHT.chip).flex().items_center().rounded(5).bg(t.blocked + "26").text_size(TEXT.meta).font_semibold().text_color(t.blocked).child("Needs you")))
      .when(st === "done", el => el.child(div().size(7).flex_none().rounded(4).bg(t.done)))
      .when(this.hovered, el => el
        .child(this.button(t, `ph-r-${pane}`, "split-right", "pane.split", { direction: "right", pane }))
        .child(this.button(t, `ph-d-${pane}`, "split-down", "pane.split", { direction: "down", pane }))
        .child(this.button(t, `ph-z-${pane}`, p.zoomed ? "unzoom" : "zoom", "pane.zoom", { pane }))
        .child(this.button(t, `ph-x-${pane}`, "close", "pane.close", { pane })));
  }
}
