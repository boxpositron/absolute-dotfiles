// tmux-context: the strip above Herdr's Files and Changes panels in the netrunner layout, and the
// folder those panels show.
//
// Herdr knows a terminal's folder only from its process, and a tmux client's is wherever
// `tmux attach` started. So this asks `omo-status where <terminal>` which tmux pane the focused
// client shows and publishes that pane's folder as shared "tmux.where" ({terminal, tmux, cwd, on,
// pane, pinned, branch}; tmux: false for any other terminal), which files-tmux and changes-tmux show
// in place of Herdr's and workspace-status-tmux takes its branch from. Every tmux client in the shown
// tab gets its folder and session in shared "tmux.panes" ({<terminal>: {cwd, session}}), for pane-tmux's headers. Herdr
// keeps this running while the panel is hidden, so the headers and the status bar don't need it open. It asks again when Herdr's focus moves, when tmux changes pane, window or
// session (.tmux.conf's hooks touch ~/.local/state/omo-status/where/tick, which this watches), and
// every 3 seconds, for a `cd` and for another machine's tmux, whose hooks can't reach that file.
//
// The strip shows the owt workspace and its title (`owt title` keeps it in <git dir>/owt-title),
// the repo, the branch with its upstream and its default branch's counts, the uncommitted files,
// the Linear issue the branch names, the branch's PR and its checks (`gh pr view`, kept a
// minute), and the omo agents of the session working in this folder (a click shows the pane).
// Linear links come from ~/.config/herdr-app/linear.json ({"<workspace>": ["<team key>", ...]}),
// kept out of the dotfiles repo; an issue of any other team copies its id instead.
// The folder's name opens a list of the session's other folders: picking one pins the panels to
// that pane (shared "tmux.pins", per terminal), and "Follow the active pane" lets go.

import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { exec, home, appHome, focused, panes, spaces, terminals, readTextFile, watchFolder, shared, setShared, theme, props, openOverlay, closeOverlay, notify, nextCommand, run } from "herdr";
import { INK, isHud, isGlass, sheen, spinner, display, mono, frame, caps, readout, modalFrame, TEXT, PERIOD, HEIGHT, INSET } from "./hud.js";

const SEP = "|^|";
const RANK = { error: 6, input: 5, done: 4, partial: 4, working: 3, background: 2, idle: 1 };
// Window names tmux picks by itself say nothing about the work.
const GENERIC = new Set(["bun", "node", "omo", "zsh", "bash", "fish", "sh", "mosh-client", "ssh"]);
// A safety net: tmux's hooks and omo's state changes (the two tick folders) and Herdr's focus
// already start a read the moment something changes.
const POLL = 15000;
const GIT_EVERY = 10000;
const PR_FOR = 60000;
const ICON = (name) => `mods/workspace-chrome/${name}.svg`;
// The netrunner theme's Cyberpunk yellow, which marks the server's tmux and agents.
const REMOTE = "#fcee0a";

const tickDir = () => `${home()}/.local/state/omo-status/where`;
const listTick = () => `${home()}/.local/state/omo-status/list`;
const openDir = () => `${home()}/.local/state/omo-status/open`;
const machineOf = (terminal) => (terminal?.includes("/") ? terminal.split("/")[0] : null);
const base = (path) => (path ?? "").split("/").filter(Boolean).pop() ?? "";
const tilde = (path) => (path ?? "").replace(/^\/(Users|home)\/[^/]+(?=\/|$)/, "~");
const inside = (path, root) => Boolean(path && root) && (path === root || path.startsWith(root + "/"));
const short = (ref) => (ref ?? "").replace(/^origin\//, "");

// One `sh -c` for everything git knows, so a folder on another machine costs one round trip.
// Reads write nothing under .git (no index refresh or lock, no fsmonitor cookie), as in Herdr's
// own panels: the Changes panel's folder watch would see it.
const CONTEXT = `cd "$1" 2>/dev/null || exit 3
g() { git --no-optional-locks -c core.fsmonitor=false -c diff.autoRefreshIndex=false "$@" 2>/dev/null; }
top=$(g rev-parse --show-toplevel) || exit 0
gitdir=$(g rev-parse --absolute-git-dir)
common=$(cd "$(g rev-parse --git-common-dir)" 2>/dev/null && pwd -P)
printf 'top\\t%s\\ngitdir\\t%s\\ncommon\\t%s\\n' "$top" "$gitdir" "$common"
printf 'branch\\t%s\\n' "$(g symbolic-ref --quiet --short HEAD)"
printf 'head\\t%s\\n' "$(g rev-parse --short HEAD)"
[ -r "$gitdir/owt-title" ] && printf 'title\\t%s\\n' "$(head -n 1 "$gitdir/owt-title")"
up=$(g rev-parse --abbrev-ref '@{upstream}') && printf 'upstream\\t%s\\t%s\\n' "$up" "$(g rev-list --left-right --count '@{upstream}...HEAD')"
main=$(g symbolic-ref --quiet --short refs/remotes/origin/HEAD)
if [ -z "$main" ]; then for b in origin/main origin/master main master; do g rev-parse --verify --quiet "$b^{commit}" >/dev/null && { main=$b; break; }; done; fi
[ -n "$main" ] && printf 'base\\t%s\\t%s\\n' "$main" "$(g rev-list --left-right --count "$main...HEAD")"
printf 'changed\\t%s\\n' "$(g status --porcelain=v1 --untracked-files=all | wc -l | tr -d ' ')"
`;

function parseWhere(stdout) {
  let client = null, session = null;
  const list = [];
  for (const line of stdout.split("\n")) {
    const f = line.split(SEP);
    if (f[0] === "client") { client = f[1]; session = f[2] ?? null; }
    if (f[0] !== "pane") continue;
    const [, omo, pane, windowIndex, windowName, windowActive, paneActive, program, path, state, name, ...msg] = f;
    list.push({ pane, window: Number(windowIndex), windowName, active: windowActive === "1" && paneActive === "1", program, path, state, name, msg: msg.join(SEP), omo: omo === "omo" || Boolean(state) });
  }
  return client ? { client, session, panes: list } : null;
}

function parseContext(stdout) {
  const git = {};
  for (const line of stdout.split("\n")) {
    const [key, ...rest] = line.split("\t");
    if (!key) continue;
    if (key === "upstream" || key === "base") git[key] = { ref: rest[0], behind: Number(rest[1]) || 0, ahead: Number(rest[2]) || 0 };
    else if (key === "changed") git.changed = Number(rest[0]) || 0;
    else git[key] = rest.join("\t");
  }
  if (!git.top) return null;
  git.repo = git.common?.endsWith("/.git") ? base(git.common.slice(0, -5)) : base(git.common).replace(/\.git$/, "") || base(git.top);
  git.worktree = Boolean(git.gitdir && git.common && git.gitdir !== git.common);
  return git;
}

function summarizePr(j) {
  let pass = 0, fail = 0, pending = 0;
  for (const c of j.statusCheckRollup ?? []) {
    const s = String(c.conclusion || c.state || c.status || "").toUpperCase();
    if (/FAILURE|ERROR|TIMED_OUT|CANCELLED|ACTION_REQUIRED|STARTUP_FAILURE/.test(s)) fail++;
    else if ((c.status && c.status !== "COMPLETED") || /PENDING|EXPECTED|QUEUED|IN_PROGRESS|WAITING|REQUESTED/.test(s)) pending++;
    else pass++;
  }
  return { number: j.number, state: j.isDraft && j.state === "OPEN" ? "DRAFT" : j.state, url: j.url, review: j.reviewDecision || null, pass, fail, pending };
}

// A Linear issue id at the start of a branch's last part: "someone/abc-27-fix-the-login".
function issueOf(branch) {
  const m = /(?:^|\/)([a-z][a-z0-9]{1,6})-(\d+)(?=-|$)/i.exec(branch ?? "");
  return m ? `${m[1].toUpperCase()}-${m[2]}` : null;
}

// The session's folders, each with the pane the panels pin to: omo's first, the most urgent first.
function foldersOf(list) {
  const byPath = new Map();
  for (const p of list) {
    if (!p.path) continue;
    const f = byPath.get(p.path) ?? { path: p.path, panes: [] };
    f.panes.push(p);
    byPath.set(p.path, f);
  }
  return [...byPath.values()].map((f) => {
    const ranked = [...f.panes].sort((a, b) => Number(b.omo) - Number(a.omo) || (RANK[b.state] ?? 0) - (RANK[a.state] ?? 0));
    const agents = ranked.filter((p) => p.omo);
    return { path: f.path, pane: ranked[0].pane, agents, active: f.panes.some((p) => p.active) };
  });
}

// The Files panel's own nvim (preview mod), shown in the panel: not a terminal of the tab.
// Focus reports the layout block's terminal by the name the block gives, "files-nvim".
const isEditor = (terminal) => terminal === "files-nvim" || terminals().some((x) => x.address === terminal && x.name === "files-nvim");

const label = (p) => p.name || (GENERIC.has(p.windowName) ? base(p.path) || "~" : p.windowName);
// The HUD's chips are capitals.
const word = (text) => (isHud() ? String(text).toUpperCase() : text);

export default class TmuxContext extends View {
  init(_props, cx) {
    if (props()?.picker) return;
    // Herdr starts a block only once it shows, and the side panel is often closed: then nothing would
    // publish tmux.where for the pane headers, the status bar and the panels. A hidden copy beside the
    // status bar (props {headless: true}) follows tmux and publishes it, takes the keys (they reach
    // shown copies only, and one picker is enough), and skips what only the strip draws (PRs, Linear).
    // The strip draws what that copy shares in "tmux.context" and loads only PRs and Linear itself.
    this.headless = Boolean(props()?.headless);
    this.terminal = undefined;
    this.where = null;
    this.ctx = null;
    this.prs = new Map();
    this.linear = {};
    if (!this.headless) {
      this.loadLinear(cx);
      cx.timer.every(300000, (cx) => this.loadLinear(cx));
      return;
    }
    this.resolve(cx);
    cx.timer.every(POLL, (cx) => this.resolve(cx));
    // After a logout or reboot herdr-core brings the tabs back with fresh shells: this puts them back on tmux.
    exec(`${home()}/.local/bin/omo-status`, ["reattach"], { timeout: 180000 }).catch(() => null);
    // `tmux-context.pick` (a key in keys.json, or `herdr-app do tmux-context.pick`) opens the folder list.
    cx.spawn(async () => {
      for (;;) if ((await nextCommand()) === "pick") this.openPicker();
    });
    // tmux's hooks touch the where tick when a client changes pane, window or session; omo-status set
    // touches the list tick when a pane's omo state changes (the strip shows each pane's).
    for (const dir of [tickDir(), listTick()]) cx.spawn(async (cx) => {
      await exec("mkdir", ["-p", dir]).catch(() => null);
      for (;;) {
        try { await watchFolder(dir); } catch { return; }
        this.resolve(cx);
      }
    });
    // tmux-open-path (Ctrl+click in tmux) leaves a file or folder to show here.
    cx.spawn(async () => {
      await exec("mkdir", ["-p", openDir()]).catch(() => null);
      for (;;) {
        try { await watchFolder(openDir()); } catch { return; }
        await this.takeRequest();
      }
    });
  }

  // A ctrl-clicked file shows in the Files panel's preview, a folder in its list (files-tmux reads
  // "files.root" for the terminal clicked in, while its pane stays in the folder it was in). A request
  // more than a few seconds old was left from before Herdr started.
  async takeRequest() {
    const r = await readTextFile(`${openDir()}/request.json`).then(JSON.parse).catch(() => null);
    if (!r?.at || r.at === this.requested || Date.now() - r.at > 5000) return;
    this.requested = r.at;
    if (r.kind === "dir") {
      const base = this.where?.terminal === r.terminal ? this.where.cwd ?? null : null;
      setShared("files.root", { dir: r.path, terminal: r.terminal, base, at: r.at });
      run("layout.select", { stack: "files", child: "files-tree" });
    } else {
      setShared("files.open", { file: r.path, at: r.at });
      run("layout.select", { stack: "files", child: "files-preview" });
    }
    run("layout.select", { stack: "panel-body", child: "files" });
    run("layout.show", { id: "panel" });
  }

  loadLinear(cx) {
    cx.spawn(async (cx) => {
      const text = await readTextFile(`${appHome()}/linear.json`).catch(() => null);
      const teams = {};
      try {
        for (const [workspace, keys] of Object.entries(text ? JSON.parse(text) : {})) for (const k of keys ?? []) teams[String(k).toUpperCase()] = workspace;
      } catch { /* a broken file links nothing */ }
      this.linear = teams;
      cx.notify();
    });
  }

  herdrFolder() {
    const f = focused(), space = spaces().find((s) => s.active);
    const pane = f?.pane ? panes().find((p) => p.pane === f.pane) : null;
    return pane?.cwd || f?.cwd || space?.folder || null;
  }

  // The resolved tmux pane that applies to what has focus: the focused terminal's or, for a mod pane
  // (a preview opened beside a tmux client) or the Files panel's nvim, the one its tab showed last.
  current() {
    const f = focused(), w = this.where;
    if (!w) return null;
    return f?.terminal && !isEditor(f.terminal) ? (w.terminal === f.terminal ? w : null) : f?.tab && w.tab === f.tab ? w : null;
  }

  folder() {
    const terminal = focused()?.terminal ?? null, w = this.current();
    if (terminal && !w) return null;
    return w?.tmux ? w.cwd : this.herdrFolder();
  }

  ctxKey() {
    return JSON.stringify([this.current()?.on ?? machineOf(focused()?.terminal), this.folder()]);
  }

  resolve(cx) {
    if (this.resolving) { this.again = true; return; }
    const terminal = focused()?.terminal ?? null;
    this.terminal = terminal;
    if (!terminal || isEditor(terminal)) {
      if (this.where?.tab !== focused()?.tab) this.where = null;
      this.loadContext(cx);
      this.publish();
      cx.notify();
      return;
    }
    const tab = focused()?.tab ?? null;
    this.resolving = true;
    cx.spawn(async (cx) => {
      let found = null;
      try {
        const r = await exec(`${home()}/.local/bin/omo-status`, ["where", terminal], { timeout: 10000 });
        if (r.code === 0) found = parseWhere(r.stdout);
      } catch { found = null; }
      this.resolving = false;
      if ((focused()?.terminal ?? null) !== terminal || this.again) { this.again = false; this.resolve(cx); return; }
      const on = machineOf(terminal), pins = shared("tmux.pins") ?? {};
      this.pinSeen = pins[terminal] ?? null;
      if (!found) this.where = { terminal, tab, tmux: false, on };
      else {
        const pinned = found.panes.find((p) => p.pane === pins[terminal]);
        const shown = pinned ?? found.panes.find((p) => p.pane === found.client) ?? found.panes.find((p) => p.active);
        this.where = { terminal, tab, tmux: true, on, cwd: shown?.path ?? null, pane: shown?.pane ?? null, pinned: Boolean(pinned), session: found.session, panes: found.panes };
      }
      this.publish();
      this.resolveOthers(cx, terminal);
      this.loadContext(cx);
      cx.notify();
    });
  }

  publish() {
    const w = this.where;
    const ctx = this.ctx && { key: this.ctx.key, folder: this.ctx.folder, on: this.ctx.on, git: this.ctx.git };
    const context = { where: w, ctx };
    if (JSON.stringify(shared("tmux.context") ?? null) !== JSON.stringify(context)) setShared("tmux.context", context);
    if (!w) return;
    const g = this.ctx?.key === this.ctxKey() ? this.ctx.git : null;
    const published = { terminal: w.terminal, tab: w.tab ?? null, tmux: w.tmux, on: w.on, cwd: w.cwd ?? null, pane: w.pane ?? null, pinned: w.pinned ?? false, branch: g ? g.branch || g.head || null : null };
    if (JSON.stringify(shared("tmux.where")) !== JSON.stringify(published)) setShared("tmux.where", published);
  }

  // The other tmux clients in the shown tab, for their pane headers. A terminal that is no tmux
  // client is left out, and its header keeps Herdr's folder.
  resolveOthers(cx, terminal) {
    const f = focused(), pins = shared("tmux.pins") ?? {};
    const others = panes().filter((p) => p.tab === f?.tab && p.terminal && p.terminal !== terminal).map((p) => p.terminal);
    cx.spawn(async () => {
      const map = {};
      if (this.where?.tmux && this.where.terminal === terminal) map[terminal] = { cwd: this.where.cwd, session: this.where.session ?? null };
      // All at once; kept in the tab's order, so an unchanged map compares equal.
      const shown = await Promise.all(others.map(async (other) => {
        const r = await exec(`${home()}/.local/bin/omo-status`, ["where", other], { timeout: 10000 }).catch(() => null);
        const found = r?.code === 0 ? parseWhere(r.stdout) : null;
        const pane = found && (found.panes.find((p) => p.pane === pins[other]) ?? found.panes.find((p) => p.pane === found.client));
        return pane && { cwd: pane.path, session: found.session };
      }));
      others.forEach((other, i) => { if (shown[i]) map[other] = shown[i]; });
      if (JSON.stringify(shared("tmux.panes")) !== JSON.stringify(map)) setShared("tmux.panes", map);
    });
  }

  loadContext(cx) {
    const key = this.ctxKey(), folder = this.folder(), on = this.current()?.on ?? machineOf(focused()?.terminal);
    if (!folder) return;
    if (this.ctx?.key === key && Date.now() - this.ctx.at < GIT_EVERY) return this.headless ? undefined : this.loadPr(cx);
    if (this.ctxLoading === key) return;
    this.ctxLoading = key;
    cx.spawn(async (cx) => {
      let git = null;
      try {
        const r = await exec("sh", ["-c", CONTEXT, "tmux-context", folder], { on, timeout: 10000 });
        if (r.code === 0) git = parseContext(r.stdout);
      } catch { git = null; }
      this.ctxLoading = null;
      if (this.ctxKey() !== key) return;
      this.ctx = { key, at: Date.now(), folder, on, git };
      this.publish();
      if (!this.headless) this.loadPr(cx);
      cx.notify();
    });
  }

  loadPr(cx) {
    const g = this.ctx?.git, on = this.ctx?.on;
    if (!g?.branch || g.branch === short(g.base?.ref)) return;
    const key = JSON.stringify([on, g.top, g.branch]), hit = this.prs.get(key);
    if (hit && (hit.loading || Date.now() - hit.at < PR_FOR)) return;
    this.prs.set(key, { ...hit, loading: true });
    cx.spawn(async (cx) => {
      let data = null;
      try {
        const r = await exec("gh", ["pr", "view", "--json", "number,state,isDraft,url,reviewDecision,statusCheckRollup"], { cwd: g.top, on, timeout: 20000 });
        if (r.code === 0) data = summarizePr(JSON.parse(r.stdout));
      } catch { data = null; }
      this.prs.set(key, { at: Date.now(), data, loading: false });
      cx.notify();
    });
  }

  pr() {
    const g = this.ctx?.git;
    return g?.branch ? this.prs.get(JSON.stringify([this.ctx.on, g.top, g.branch])) ?? null : null;
  }

  show(p) {
    const machine = this.where?.on;
    exec(`${home()}/.local/bin/omo-status`, ["show", machine ? `${machine}/${p.pane}` : p.pane]).catch(() => null);
  }

  openIssue(id) {
    const workspace = this.linear[id.split("-")[0]];
    if (workspace) { exec("open", [`https://linear.app/${workspace}/issue/${id}`]).catch(() => null); return; }
    exec("sh", ["-c", 'printf %s "$1" | /usr/bin/pbcopy', "tmux-context", id])
      .then(() => notify({ title: `Copied ${id}`, body: "Add its team to ~/.config/herdr-app/linear.json to open it in Linear.", timeout: 4000 }))
      .catch(() => null);
  }

  openPicker() {
    const w = this.where;
    if (!w?.tmux) return;
    const folders = foldersOf(w.panes);
    openOverlay({
      mod: "tmux-context",
      kind: "popup",
      ...(isHud() ? { frame: "none" } : {}),
      width: 420,
      height: Math.min(64 + (folders.length + 1) * 46, 460),
      props: { picker: { terminal: w.terminal, session: w.session, pinned: w.pinned ? w.pane : null, shown: w.cwd, folders } },
    });
  }

  status(t, state, size = 12) {
    const hud = isHud();
    if (state === "working") return hud ? spinner(t.working, size, 900) : svg(ICON("spinner")).size(size).flex_none().text_color(t.working).spin(PERIOD.quick);
    if (state === "background") return hud ? spinner(t.ansi5, size, 2400) : svg(ICON("spinner")).size(size).flex_none().text_color(t.ansi5).spin(PERIOD.slow);
    if (state === "input" || state === "error") {
      const color = state === "error" ? t.ansi1 : t.blocked;
      if (hud) return div().flex_none().px(6).h(HEIGHT.chip).bg(color).text_color(INK).flex().items_center()
        .loop("opacity", { from: 0.55, to: 1, period: PERIOD.pulse }).child(caps(state === "error" ? "Failed" : "Needs you", TEXT.meta, 700));
      return div().flex_none().px(6).h(HEIGHT.chip).rounded(5).bg(color + "26").text_size(TEXT.meta).font_semibold().text_color(color)
        .flex().items_center().loop("opacity", { from: 0.55, to: 1, period: PERIOD.pulse }).child(state === "error" ? "Failed" : "Needs you");
    }
    if (state === "done") return div().size(7).mx(2).flex_none().rounded(hud ? 0 : 4).bg(t.done);
    // A step done with tasks still open (omo-status's partial): a ring around a dot.
    if (state === "partial") return div().size(8).mx(2).flex_none().rounded(hud ? 0 : 4).border(1.5).border_color(t.done).flex().items_center().justify_center()
      .child(div().size(3).rounded(hud ? 0 : 2).bg(t.done));
    return div().size(7).mx(2).flex_none().rounded(hud ? 0 : 4).border(1.5).border_color(t.idle ?? t.dim);
  }

  chip(t, id, color, children, onClick, tip) {
    const hud = isHud();
    return h_flex().id(id).h(HEIGHT.small).px(8).gap(6).flex_none().items_center().text_color(color)
      .text_size(TEXT.meta).font_medium()
      .when(!hud, (el) => el.rounded(5).bg(color + "1f"))
      .when(hud, (el) => el.relative().children(frame(4, { bg: color + "1f", line: color + "66" })).font_family(display()).font_weight(600).text_size(TEXT.small))
      .when(Boolean(onClick), (el) => el.cursor_pointer().hover((s) => (hud ? s.opacity(0.8) : s.bg(color + "38"))).on_click(() => onClick()))
      .when(Boolean(tip), (el) => el.tooltip(tip))
      .children(hud ? children.map((c) => c.relative()) : children);
  }

  titleRow(t, g, w, folder) {
    const name = folder === home() || !folder ? "~" : g?.worktree ? base(g.top) : g ? g.repo : base(folder);
    const many = w?.tmux && foldersOf(w.panes ?? []).length > 1;
    const subtitle = g?.title ?? (g?.worktree ? null : g && g.top !== folder ? tilde(folder).replace(tilde(g.top), "").replace(/^\//, "") : null);
    const machine = w?.on ?? null, hud = isHud();
    return h_flex().h(HEIGHT.control).gap(8).items_center().min_w(0)
      .child(h_flex().id("tmux-context-folder").h(HEIGHT.control).px(6).ml(-6).gap(6).flex_none().max_w(260).items_center().rounded(hud ? 0 : 6)
        .when(Boolean(w?.tmux), (el) => el.cursor_pointer().hover((s) => s.bg(t.hover)).on_click(() => this.openPicker()))
        .tooltip(w?.pinned ? `Pinned to this pane: ${tilde(folder)}. Pick "Follow the active pane" to let go.` : tilde(folder) || "No folder")
        .child(svg(ICON(w?.pinned ? "pin" : "folder")).size(14).flex_none().text_color(w?.pinned ? t.accent : t.muted))
        .child(div().min_w(0).truncate().font_semibold().when(hud, (el) => el.font_family(display()).font_weight(600).text_size(TEXT.title)).child(name))
        .when(many || Boolean(w?.pinned), (el) => el.child(svg(ICON("chevron-down")).size(12).flex_none().text_color(t.dim))))
      .child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(subtitle ?? ""))
      .when(Boolean(g?.worktree), (el) => el.child(div().flex_none().max_w(200).truncate().text_size(TEXT.small).text_color(t.dim).child(g.repo)))
      .when(Boolean(machine) && !hud, (el) => el.child(h_flex().h(HEIGHT.chip).px(6).gap(4).flex_none().items_center().rounded(4).bg(REMOTE + "1f")
        .text_size(TEXT.meta).font_medium().text_color(REMOTE).child(svg(ICON("server")).size(11)).child(machine)))
      .when(Boolean(machine) && hud, (el) => el.child(h_flex().relative().h(HEIGHT.chip).px(6).gap(4).flex_none().items_center().text_size(TEXT.small).font_family(display()).font_weight(600).text_color(REMOTE)
        .children(frame(4, { bg: REMOTE + "1f", line: REMOTE + "66" })).child(svg(ICON("server")).size(11).relative()).child(div().relative().child(machine))));
  }

  branchRow(t, g, folder) {
    const row = h_flex().h(HEIGHT.small).gap(10).items_center().min_w(0).text_size(TEXT.small).text_color(t.dim), hud = isHud();
    if (!folder) return row.child(div().child(""));
    if (!g) return row.child(div().child(this.ctx ? "Not a git repository" : "Reading git…"));
    const parts = [];
    const up = g.upstream, main = g.base, onMain = g.branch && g.branch === short(main?.ref);
    if (!g.branch) parts.push(div().flex_none().text_color(t.blocked).child(`detached at ${g.head}`));
    if (g.branch && !up) parts.push(div().flex_none().child("not pushed"));
    if (up) {
      if (!up.ahead && !up.behind) parts.push(div().flex_none().tooltip(`In step with ${up.ref}`).child(`synced with ${up.ref.split("/")[0]}`));
      else parts.push(h_flex().flex_none().gap(4).tooltip(`${up.ahead} to push, ${up.behind} to pull (${up.ref})`)
        .when(up.ahead > 0, (el) => el.child(div().text_color(t.ansi2).child(`↑${up.ahead}`)))
        .when(up.behind > 0, (el) => el.child(div().text_color(t.blocked).child(`↓${up.behind}`))));
    }
    if (main && !onMain) {
      const name = short(main.ref);
      const text = main.ahead && main.behind ? `${main.ahead} ahead of ${name} · ${main.behind} behind`
        : main.ahead ? `${main.ahead} ahead of ${name}` : main.behind ? `${main.behind} behind ${name}` : `even with ${name}`;
      parts.push(div().flex_none().tooltip(`${main.ahead} commits not on ${main.ref}, ${main.behind} of its commits not here`).child(text));
    }
    if (!hud) parts.push(div().flex_none().text_color(g.changed ? t.blocked : t.dim).child(g.changed ? `${g.changed} uncommitted` : "clean"));
    else if (g.changed) parts.push(h_flex().flex_none().gap(6).items_center().child(readout(t, g.changed, { status: t.blocked, h: HEIGHT.badge })).child(caps("uncommitted", TEXT.small).text_color(t.blocked)));
    else parts.push(caps("clean", TEXT.small).flex_none().text_color(t.dim));
    return row
      .child(h_flex().flex_1().min_w(60).gap(6).items_center()
        .child(svg(ICON("git-branch")).size(12).flex_none().text_color(t.muted))
        .child(div().min_w(0).truncate().text_color(t.foreground).when(hud, (el) => el.font_family(mono())).child(g.branch || g.head)))
      .children(parts);
  }

  linksRow(t, g) {
    const row = h_flex().h(HEIGHT.small).gap(6).items_center().min_w(0).text_size(TEXT.small).text_color(t.dim);
    if (!g) return null;
    const issue = issueOf(g.branch), pr = this.pr(), onMain = g.branch && g.branch === short(g.base?.ref);
    if (issue) {
      const linked = Boolean(this.linear[issue.split("-")[0]]);
      row.child(this.chip(t, "tmux-context-issue", t.ansi4, [div().child(issue)], () => this.openIssue(issue), linked ? `Open ${issue} in Linear` : `Copy ${issue}`));
    }
    if (!g.branch || onMain) return row.when(!issue, (el) => el.child(div().child(onMain ? `On ${g.branch}` : "")));
    if (!pr || (pr.loading && !pr.data)) return row.child(div().child("Looking for a PR…"));
    if (!pr.data) return row.child(div().child("No PR"));
    const p = pr.data;
    const color = { OPEN: t.ansi2, DRAFT: t.muted, MERGED: t.ansi5, CLOSED: t.ansi1 }[p.state] ?? t.muted;
    row.child(this.chip(t, "tmux-context-pr", color, [div().child(`PR #${p.number}`), div().opacity(0.8).child(word(p.state.toLowerCase()))], () => exec("open", [p.url]).catch(() => null), `Open ${p.url}`));
    if (p.review === "APPROVED") row.child(this.chip(t, "tmux-context-review", t.ansi2, [svg(ICON("check")).size(11), div().child(word("approved"))]));
    if (p.review === "CHANGES_REQUESTED") row.child(this.chip(t, "tmux-context-review", t.ansi1, [div().child(word("changes requested"))]));
    if (p.fail) row.child(this.chip(t, "tmux-context-checks", t.ansi1, [svg(ICON("x")).size(11), div().child(word(`${p.fail} failing`))]));
    else if (p.pending) row.child(this.chip(t, "tmux-context-checks", t.working, [isHud() ? spinner(t.working, 11, PERIOD.quick) : svg(ICON("spinner")).size(11).spin(PERIOD.quick), div().child(word(`${p.pending} running`))]));
    else if (p.pass) row.child(this.chip(t, "tmux-context-checks", t.ansi2, [svg(ICON("check")).size(11), div().child(word(`${p.pass} passed`))]));
    return row;
  }

  agentRow(t, w, g, folder) {
    const row = h_flex().h(HEIGHT.control).gap(8).items_center().min_w(0).text_size(TEXT.small);
    if (!w?.tmux) return row.child(div().text_size(TEXT.small).text_color(t.dim).child(w ? "Not a tmux client: Herdr's own folder" : ""));
    // In a repo, every agent anywhere in it; elsewhere (~), only the ones in this very folder.
    const here = w.panes.filter((p) => p.omo && (g ? inside(p.path, g.top) : p.path === folder))
      .sort((a, b) => (RANK[b.state] ?? 0) - (RANK[a.state] ?? 0) || Number(b.pane === w.pane) - Number(a.pane === w.pane));
    if (!here.length) return row.child(div().text_size(TEXT.small).text_color(t.dim).child(`No omo here in tmux session ${w.session ?? ""}`));
    const p = here[0];
    return row
      .child(h_flex().id("tmux-context-agent").flex_1().min_w(0).h(HEIGHT.control).px(6).ml(-6).gap(8).items_center().rounded(isHud() ? 0 : 6).cursor_pointer()
        .hover((s) => s.bg(t.hover)).tooltip(`Show this pane (${w.session}: ${p.windowName})`).on_click(() => this.show(p))
        .child(this.status(t, p.state || "idle"))
        .child(div().flex_none().max_w(240).truncate().text_color(p.state === "idle" || !p.state ? t.muted : t.foreground)
          .when(isHud(), (el) => el.font_family(display()).font_weight(600).text_size(TEXT.name)).child(label(p)))
        .when(Boolean(p.msg), (el) => el.child(div().flex_1().min_w(0).truncate().text_size(TEXT.small).text_color(t.dim).child(p.msg))))
      .when(here.length > 1, (el) => el.child(div().flex_none().text_size(TEXT.meta).text_color(t.dim).tooltip(here.slice(1).map(label).join(", ")).child(`+${here.length - 1} more`)));
  }

  picker(t) {
    const { terminal, session, pinned, shown, folders } = props().picker;
    const choose = (pane) => {
      const pins = { ...(shared("tmux.pins") ?? {}) };
      if (pane) pins[terminal] = pane;
      else delete pins[terminal];
      setShared("tmux.pins", pins);
      closeOverlay(props().overlay);
    };
    const hud = isHud();
    const row = (id, selected, icon, title, detail, onClick) => h_flex().id(id).h(HEIGHT.bar).flex_none().px(10).gap(10).items_center().rounded(hud ? 0 : 7)
      .cursor_pointer().when(selected, (el) => el.bg(hud ? t.accent + "1f" : t.selected)).hover((s) => s.bg(hud ? t.accent + "14" : t.hover)).on_click(onClick)
      .child(icon)
      .child(v_flex().flex_1().min_w(0).gap(1)
        .child(div().truncate().child(title))
        .when(Boolean(detail), (el) => el.child(div().truncate().text_size(TEXT.small).text_color(t.dim).child(detail))));
    return v_flex().id("tmux-context-picker").size_full().p(hud ? 8 : 6).gap(2).text_size(TEXT.body).text_color(t.foreground)
      .when(hud, (el) => el.relative().children(modalFrame(t, 10)))
      .child(hud ? caps(`Show in Files and Changes: tmux session ${session ?? ""}`, TEXT.body).px(10).pt(4).pb(6).text_color(t.dim)
        : div().px(10).pt(4).pb(6).text_size(TEXT.small).font_medium().text_color(t.dim).child(`Show in Files and Changes: tmux session ${session ?? ""}`))
      .child(row("pick-follow", !pinned, svg(ICON("pin-off")).size(14).flex_none().text_color(t.muted), "Follow the active pane", "The panels go where you go in tmux", () => choose(null)))
      .children(folders.map((f) => {
        const top = f.agents[0];
        const detail = f.agents.length ? f.agents.map(label).join(", ") : tilde(f.path).split("/").slice(0, -1).join("/") || "~";
        const selected = pinned ? f.pane === pinned : false;
        return row(`pick-${f.pane}`, selected, top ? this.status(t, top.state || "idle", 13) : svg(ICON("folder")).size(14).flex_none().text_color(t.muted),
          h_flex().gap(6).child(div().child(tilde(f.path) === "~" ? "~" : base(f.path))).when(f.path === shown && !pinned, (el) => el.child(div().text_size(TEXT.meta).text_color(t.dim).child("active"))),
          detail, () => choose(f.pane));
      }));
  }

  render(cx) {
    const t = theme();
    if (props()?.picker) return this.picker(t);
    const terminal = focused()?.terminal ?? null, pins = shared("tmux.pins") ?? {};
    if (this.headless) {
      if (terminal !== this.terminal || (terminal && (pins[terminal] ?? null) !== (this.pinSeen ?? null))) this.resolve(cx);
      return div();
    }
    const c = shared("tmux.context");
    this.where = c?.where ?? null;
    this.ctx = c?.ctx ?? null;
    if (this.ctx?.git) this.loadPr(cx);
    const w = this.current();
    const folder = this.folder();
    const ctx = this.ctx?.key === this.ctxKey() ? this.ctx : null;
    const g = ctx?.git ?? null;
    const hud = isHud();
    return v_flex().id("tmux-context").size_full().min_h(0).px(isGlass() ? INSET.card : 16).py(isGlass() ? 12 : 10).gap(4).overflow_hidden()
      // On netrunner's glass the layout's card frames it, with light along its top.
      .when(!hud && !isGlass(), (el) => el.rounded(10).bg(t.background).border_1().border_color(t.border))
      .when(isGlass(), (el) => el.relative().children(sheen(18)))
      .when(hud, (el) => el.relative().children(frame(10, { bg: t.chrome, line: t.accent + "4d" })))
      .text_color(t.foreground).text_size(TEXT.body)
      .when(terminal && !w, (el) => el.child(div().text_size(TEXT.small).text_color(t.dim).child("Finding the tmux pane…")))
      .when(!terminal || Boolean(w), (el) => el
        .child(this.titleRow(t, g, w, folder))
        .child(this.branchRow(t, ctx ? g : null, folder))
        .when(Boolean(g), (el) => el.child(this.linksRow(t, g)))
        .child(this.agentRow(t, w, g, folder)));
  }
}
