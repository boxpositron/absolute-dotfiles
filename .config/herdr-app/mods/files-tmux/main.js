// A lazy file browser for the focused pane's folder, with bounded read-only previews.
// files-tmux: Herdr's `files` (base/files.js; herdr-tmux-update merges Herdr's later changes in)
// for tmux clients. A client's own folder is only where `tmux attach` started, so this shows the
// folder of the tmux pane the client shows, which tmux-context publishes as shared "tmux.where".
// A file opens in the preview mod beside the tree (the layout's files-preview block, through shared
// "files.open", with `on` naming the machine of a file on another one), where Edit runs nvim in the
// panel for this Mac's files.
import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, Editor, EditorState } from "gpui-base";
import { spaces, panes, focused, exec, readTextFile, watchFolder, theme, settings, window, shared, setShared, terminals, layout, run } from "herdr";
import { fileIcon } from "./file-icons.js";
import { isGlass, INK, isHud, mono, display, frame, caps, title as hudTitle, TEXT, HEIGHT } from "./hud.js";

function location() {
  const space = spaces().find(s => s.active), f = focused();
  const pane = f?.pane ? panes().find(p => p.pane === f.pane) : null;
  const on = f?.pane === null ? (f.terminal?.includes("/") ? f.terminal.split("/")[0] : null) : space?.machine ?? null;
  // A mod pane (a preview opened beside a tmux client), or the panel's own nvim, keeps the folder
  // its tab's client showed.
  const where = shared("tmux.where");
  // The layout's block names its terminal "files-nvim", and focus reports it by that name.
  const editor = f?.terminal === "files-nvim" || (Boolean(f?.terminal) && terminals().some((x) => x.address === f.terminal && x.name === "files-nvim"));
  const mine = f?.terminal && !editor ? where?.terminal === f.terminal : Boolean(f?.tab) && where?.tab === f.tab;
  // Until tmux-context has looked at this terminal, nothing: not the client's folder for a moment.
  if (f?.terminal && !editor && !mine) return { cwd: null, on, space: space?.id, pending: true };
  if (mine && where.tmux) {
    // A folder ctrl-clicked in this terminal (tmux-open-path, through tmux-context) shows instead,
    // until its pane moves to another folder or the header's button goes back.
    const pick = shared("files.root");
    if (pick?.terminal === f.terminal && !where.on && (pick.base == null || pick.base === where.cwd)) return { cwd: pick.dir, on: null, space: space?.id, picked: where.cwd };
    return { cwd: where.cwd, on: where.on ?? on, space: space?.id };
  }
  return { cwd: pane?.cwd || f?.cwd || space?.folder, on, space: space?.id };
}
const key = () => JSON.stringify(location());

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}
const LANG = { ts: "js", tsx: "js", mts: "js", cts: "js", jsx: "js", mjs: "js", toml: "yaml", jsonc: "json", svelte: "html", vue: "html" };
const PER_FOLDER = 500, TOTAL = 5000;

async function directory(path, on) {
  const windowsDirectory = async () => {
    // Windows PowerShell otherwise uses the console code page; exec decodes UTF-8.
    // Links keep directory attributes even when dangling; check their target.
    // Other reparse points (OneDrive's folders) have no LinkType and are folders.
    // PowerShell reads curly single quotes as quotes too, so they're doubled like '.
    const r = await exec("powershell", ["-NoProfile", "-Command", "[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); & { param($p) @(Get-ChildItem -LiteralPath $p -Force -ErrorAction Stop | Where-Object Name -ne '.git' | Select-Object -First 501 | ForEach-Object { @{ name=$_.Name; dir=($_.PSIsContainer -and (-not ($_.Attributes -band [IO.FileAttributes]::ReparsePoint) -or -not $_.LinkType -or ($_.Target -and [IO.Directory]::Exists(([IO.Path]::Combine([IO.Path]::GetDirectoryName($_.FullName), $_.Target[0])))))) } }) | ConvertTo-Json -Compress } '" + path.replace(/['‘’‚‛]/g, "$&$&") + "'"], { on });
    if (r.code !== 0) throw new Error(r.stderr || "Cannot list this folder");
    const result = JSON.parse(r.stdout || "[]");
    return Array.isArray(result) ? result : [result];
  };
  if (!on && window()?.platform === "windows") return windowsDirectory();
  const script = 'n=0; for p in "$1"/* "$1"/.[!.]* "$1"/..?*; do [ -e "$p" ] || [ -L "$p" ] || continue; name=${p##*/}; [ "$name" = .git ] && continue; if [ -d "$p" ]; then kind=d; else kind=f; fi; printf "%s\\0%s\\0" "$kind" "$name"; n=$((n+1)); [ "$n" -gt 500 ] && break; done; test -d "$1"';
  let r;
  try { r = await exec("sh", ["-c", script, "files", path], { on }); }
  catch (e) {
    if (on && String(e).includes("cannot start sh: program not found")) return windowsDirectory();
    throw e;
  }
  if (r.code !== 0) throw new Error(r.stderr || "Cannot list this folder");
  const fields = r.stdout.split("\0"), out = [];
  for (let i = 0; i + 1 < fields.length; i += 2) out.push({ name: fields[i + 1], dir: fields[i] === "d" });
  return out;
}

export default class Files extends View {
  init(_props, cx) {
    this.saved = new Map();
    this.entries = new Map(); this.folders = new Set(); this.pending = new Set(); this.marks = {};
    this.refresh(cx);
    cx.timer.every(10000, cx => this.refresh(cx));
  }

  watch(root, cx) {
    if (this.on || this.watched === root) return;
    this.watched = root;
    const context = this.context;
    cx.spawn(async cx => {
      try { while (this.context === context) { await watchFolder(root); if (this.current(context)) this.refresh(cx); } }
      catch { if (this.context === context) this.watched = null; }
    });
  }

  current(context) {
    return this.context === context && key() === context.key;
  }

  async loadFolder(path, context) {
    const { on, cwd: root } = context;
    const entries = await directory(path ? `${root}/${path}` : root, on);
    if (!this.current(context) || (path && !this.folders.has(path))) return;
    const used = [...this.entries.entries()].filter(([p]) => p !== path).reduce((n, [, e]) => n + e.length, 0);
    this.entries.set(path, entries.slice(0, Math.max(0, Math.min(PER_FOLDER, TOTAL - used))).sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name)));
    if (entries.length > PER_FOLDER || used + entries.length > TOTAL) this.limited = true;
  }

  refresh(cx) {
    const { cwd, on } = location(), next = key();
    if (next !== this.context?.key) {
      // Somewhere else now: the tree again, not the last folder's preview (an open nvim keeps running).
      // A file just ctrl-clicked keeps its preview: the click moved the focus here too.
      const opened = Date.now() - (shared("files.open")?.at ?? 0) < 3000;
      if (this.context && !opened && find(layout(), "files")?.active !== "files-tree") run("layout.select", { stack: "files", child: "files-tree" });
      if (this.context) this.saved.set(this.context.key, { folders: this.folders, file: this.file });
      const saved = this.saved.get(next);
      this.context = { key: next, cwd, on }; this.root = cwd; this.on = on; this.entries = new Map(); this.folders = new Set(saved?.folders);
      this.pending = new Set(); this.marks = {}; this.show(null); this.watched = null; this.error = null; this.limited = false;
      this.loading = false;
      if (saved?.file) this.show(saved.file, cx);
    }
    if (!cwd || this.loading) return;
    const context = this.context;
    this.loading = true;
    this.limited = false;
    cx.spawn(async cx => {
      try {
        for (const path of ["", ...this.folders]) {
          if (!this.current(context)) return;
          await this.loadFolder(path, context);
        }
        const top = await exec("git", ["rev-parse", "--show-toplevel"], { cwd, on }).catch(() => null);
        const marks = {};
        if (top?.code === 0) {
          // Writes nothing under .git (index lock, fsmonitor cookie): the folder watch would refresh again.
          const status = await exec("git", ["--no-optional-locks", "-c", "core.fsmonitor=false", "status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all"], { cwd, on }).catch(() => null);
          if (status?.code === 0) for (const entry of status.stdout.split("\0").filter(Boolean).slice(0, TOTAL)) {
            const xy = entry.slice(0, 2);
            marks[`${top.stdout.trim()}/${entry.slice(3)}`] = xy === "??" || xy.includes("A") ? "A" : xy.includes("U") ? "U" : xy.includes("D") ? "D" : "M";
          }
        }
        if (!this.current(context)) return;
        this.marks = marks; this.error = null; this.watch(cwd, cx);
      } catch (e) { if (this.current(context)) this.error = String(e); }
      finally { if (this.context === context) this.loading = false; cx.notify(); }
    });
  }

  toggle(path, cx) {
    if (this.folders.has(path)) {
      for (const folder of [...this.folders]) if (folder === path || folder.startsWith(path + "/")) {
        this.folders.delete(folder);
        this.entries.delete(folder);
      }
    } else {
      this.folders.add(path);
      if (!this.entries.has(path) && !this.pending.has(path)) {
        const context = this.context;
        this.pending.add(path);
        cx.spawn(async cx => {
          try { await this.loadFolder(path, context); }
          catch (e) { if (this.current(context)) this.error = String(e); }
          finally { if (this.context === context) this.pending.delete(path); cx.notify(); }
        });
      }
    }
    cx.notify();
  }

  open(path, cx) {
    setShared("files.open", { file: `${this.root}/${path}`, on: this.on ?? null, at: Date.now() });
    run("layout.select", { stack: "files", child: "files-preview" });
  }

  show(path, cx) {
    this.code?.release(); this.code = null; this.file = path; this.fileError = null;
    if (!path || !cx) return;
    const context = this.context, root = this.root, on = this.on;
    cx.spawn(async cx => {
      try {
        const text = await readTextFile(`${root}/${path}`, { on });
        if (this.file !== path || !this.current(context)) return;
        if (text === null) { this.fileError = "This file is no longer available"; return; }
        if (text.includes("\0")) { this.fileError = "Binary file · no text preview"; return; }
        const t = theme(), ext = path.includes(".") ? path.split(".").pop() : "txt";
        this.code = EditorState.new({ language: LANG[ext] ?? ext, readonly: true,
          value: text.length > 400000 ? text.slice(0, 400000) + "\n… (file truncated)" : text,
          font_family: settings().font_family, font_size: 12,
          syntax: { keyword: t.ansi5, string: t.ansi2, comment: t.dim, function: t.ansi4, type: t.ansi3, number: t.ansi1, constant: t.ansi6 } });
      } catch { if (this.file === path && this.current(context)) this.fileError = "Cannot preview this file (binary, too large, or unreadable)"; }
      finally { cx.notify(); }
    });
  }

  rows(prefix, depth, out, t) {
    if (out.length >= TOTAL || depth > 40) return out;
    for (const entry of this.entries.get(prefix) ?? []) {
      if (out.length >= TOTAL) break;
      const path = prefix ? `${prefix}/${entry.name}` : entry.name, open = this.folders.has(path), mark = this.marks[`${this.root}/${path}`];
      const tone = mark === "A" ? t.ansi2 : mark === "D" || mark === "U" ? t.ansi1 : t.blocked;
      out.push(h_flex().id(`file-${path}`).h(HEIGHT.row).flex_none().pl(8 + depth * 18).pr(8).gap(8).items_center().cursor_pointer()
        .when(!this.hud, el => el.rounded(7).hover(s => s.bg(t.hover)))
        .when(this.hud, el => el.hover(s => s.bg(t.accent + "14")))
        .on_click((_e, cx) => entry.dir ? this.toggle(path, cx) : this.open(path, cx))
        .child(entry.dir ? svg(`mods/files/chevron-${open ? "down" : "right"}.svg`).size(12).flex_none().text_color(this.hud ? t.accent : t.dim) : div().w(12).flex_none())
        .child(fileIcon(entry.name, { dir: entry.dir, open, color: entry.dir ? t.ansi4 : t.muted }))
        .child(div().flex_1().min_w(0).truncate().when(this.hud, el => el.font_family(display()).text_size(TEXT.name)).child(entry.name))
        .when(Boolean(mark), el => el.child(this.hud
          ? div().size(14).flex_none().flex().items_center().justify_center().bg(tone).text_color(INK).font_family(mono()).text_size(TEXT.caption).font_weight(700).child(mark)
          : div().text_size(TEXT.meta).text_color(tone).child(mark))));
      if (entry.dir && open) this.rows(path, depth + 1, out, t);
    }
    return out;
  }

  render(cx) {
    if (key() !== this.context?.key) this.refresh(cx);
    const t = theme(), picked = location().picked, hud = isHud();
    this.hud = hud;
    const button = (id, icon, tip, onClick) => hud
      ? div().id(id).relative().size(24).flex_none().flex().items_center().justify_center().cursor_pointer()
        .children(frame(5, { bg: t.working + "14", line: t.working + "80" })).text_color(t.working).hover((s) => s.text_color(t.foreground))
        .tooltip(tip).on_click(onClick).child(svg(icon).size(14).relative())
      : div().id(id).size(26).flex_none().flex().items_center().justify_center().rounded(6).cursor_pointer()
        .hover((s) => s.bg(t.hover)).tooltip(tip).on_click(onClick).child(svg(icon).size(14).text_color(t.muted));
    return v_flex().id("files").size_full().min_h(0).rounded(hud ? 0 : 10).overflow_hidden().bg(t.background).border_1().border_color(hud ? t.accent + "4d" : isGlass() ? "#00000000" : t.border).text_color(t.foreground).text_size(TEXT.body)
      .child(h_flex().h(HEIGHT.bar).flex_none().px(16).gap(8).items_center().border_b(1).border_color(hud ? t.accent + "59" : t.border)
        .when(Boolean(this.file), el => el.child(div().id("files-back").w(20).cursor_pointer().text_color(hud ? t.accent : t.muted).on_click((_e, cx) => { this.show(null); cx.notify(); }).child("←")))
        .child(hud ? hudTitle(t, "Files", TEXT.display) : div().font_semibold().child("Files"))
        .child(div().flex_1().min_w(0).truncate().text_right().text_size(TEXT.small).text_color(t.dim).when(hud, el => el.font_family(this.file ? mono() : display()).text_size(TEXT.body)).child(this.file ?? this.root?.split(/[\\/]/).pop() ?? ""))
        .when(Boolean(picked) && !this.file, el => el.child(button("files-pane-folder", "mods/workspace-chrome/chevron-left.svg",
          `Back to the pane's folder (${picked.split("/").pop()})`, () => setShared("files.root", null))))
        .when(!this.on && Boolean(this.root) && !this.file, el => el.child(button("files-finder", "mods/workspace-chrome/folder.svg",
          "Open in Finder", () => exec("open", [this.root]).catch(() => {})))))
      .when(!this.file, el => el.child(v_flex().id("files-tree").flex_1().min_h(0).overflow_y_scrollbar().p(6).children(this.rows("", 0, [], t))
        .when(Boolean(this.error) || !this.entries.get("")?.length, el => {
          const msg = this.error || (this.loading ? "Loading files…" : this.root ? "No files" : location().pending ? "Finding the tmux pane…" : "No folder");
          return el.child((hud && !this.error ? caps(msg, TEXT.body) : div().text_size(TEXT.small).child(msg)).p(8).text_color(t.dim));
        })
        .when(this.limited, el => el.child((hud ? caps("File list limited to 500 entries per folder and 5,000 total", TEXT.small) : div().text_size(TEXT.meta).child("File list limited to 500 entries per folder and 5,000 total")).p(8).text_color(t.dim)))))
      .when(Boolean(this.file), el => el.child(this.code ? Editor.new(this.code).flex_1().min_h(0) : div().p(12).text_color(t.dim).child(this.fileError || "Loading file…")));
  }
}
