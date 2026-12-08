// omo-memory-sync's commands. omo keeps each memory store as a git repository on one machine only; this keeps the
// stores of the folders a machine knows in step with a git remote, one branch per store (keys.ts says which), so a
// session moved to another machine finds its project's memory there.

import { dlopen, FFIType } from "bun:ffi";
import { closeSync, existsSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, hostname } from "node:os";
import { dirname, join, resolve } from "node:path";
import { branchFor, keyFor, memoryId, originKey } from "./keys.ts";

const USAGE = `omo-memory-sync: keeps omo's memory stores in step across machines through a git remote.

  omo-memory-sync run [--path <folder>]   sync every store (or the one for <folder>), once
  omo-memory-sync status                  each store's key and where it stands against the remote
  omo-memory-sync install | uninstall     a run every 2 minutes (launchd on macOS, a systemd timer on Linux)

The remote is the first line of ~/.config/omo-memory-sync/remote (or OMO_MEMORY_SYNC_REMOTE); without one, run does
nothing. A store's branch is its key: "home" for the home folder, "repo/<host>/<owner>/<name>" for a checkout with an
origin, "path/<folder under home>" for any other folder. A store with local changes, or one omo is writing, waits for
the next run. A branch whose folder exists here but has no store yet becomes one, so a session that starts there
reads it. Diverged stores are merged, keeping both sides' lines where they clash; a store that meets its branch for
the first time takes the branch's side of a clash.`;

const HOME = homedir();
const AGENTS = join(process.env.OMO_MEMORY_HOME ?? join(HOME, ".omo", "memory"), "agents");
const SESSIONS = join(HOME, ".omo", "agent", "sessions");
const OWT_ROOT = process.env.OWT_ROOT ?? join(HOME, "worktrees");
const STATE = join(process.env.XDG_STATE_HOME ?? join(HOME, ".local", "state"), "omo-memory-sync");
const LABEL = "dev.dotfiles.omo-memory-sync";
const INTERVAL_SECONDS = 120;

const log = (message: string) => console.log(`${new Date().toISOString()} ${message}`);

function remoteUrl(): string | undefined {
  if (process.env.OMO_MEMORY_SYNC_REMOTE) return process.env.OMO_MEMORY_SYNC_REMOTE;
  const file = join(process.env.XDG_CONFIG_HOME ?? join(HOME, ".config"), "omo-memory-sync", "remote");
  if (!existsSync(file)) return undefined;
  return readFileSync(file, "utf8").split("\n").map((line) => line.trim()).find((line) => line && !line.startsWith("#"));
}

function git(dir: string, args: string[]) {
  const run = Bun.spawnSync(["git", "-C", dir, ...args], { env: { ...process.env, GIT_TERMINAL_PROMPT: "0" }, stdout: "pipe", stderr: "pipe" });
  return { ok: run.exitCode === 0, out: run.stdout.toString().trim(), err: run.stderr.toString().trim() };
}

// The same flock omo takes: its memory writers hold git-activity.flock shared, so holding it exclusive waits for them
// and keeps them out until the merge is done.
const LOCK_EX = 2;
const LOCK_NB = 4;
const libc = dlopen(process.platform === "darwin" ? "/usr/lib/libSystem.B.dylib" : "libc.so.6", {
  flock: { args: [FFIType.i32, FFIType.i32], returns: FFIType.i32 },
});

function lock(path: string, waitMs: number): number | undefined {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const fd = openSync(path, "a+", 0o600);
  const until = Date.now() + waitMs;
  for (;;) {
    if (libc.symbols.flock(fd, LOCK_EX | LOCK_NB) === 0) return fd;
    if (Date.now() >= until) {
      closeSync(fd);
      return undefined;
    }
    Bun.sleepSync(100);
  }
}

interface Folder {
  path: string;
  key: string;
}

// A folder's checkout: its origin and whether it is a linked worktree (and so which main checkout it belongs to).
function checkout(path: string): { origin?: string; worktree: boolean; main?: string } {
  const dotGit = join(path, ".git");
  let config: string;
  let main: string | undefined;
  try {
    if (statSync(dotGit).isFile()) {
      const gitdir = readFileSync(dotGit, "utf8").match(/^gitdir:\s*(.+)$/m)?.[1]?.trim();
      if (!gitdir) return { worktree: false };
      main = resolve(path, gitdir, "..", "..", "..");
      config = readFileSync(join(main, ".git", "config"), "utf8");
    } else {
      config = readFileSync(join(dotGit, "config"), "utf8");
    }
  } catch {
    return { worktree: false };
  }
  const section = config.split(/^\[/m).find((part) => /^remote\s+"origin"\]/.test(part));
  const url = section?.match(/^\s*url\s*=\s*(.+)$/m)?.[1];
  return { origin: url ? originKey(url) : undefined, worktree: main !== undefined, main };
}

function firstLine(file: string): string {
  const fd = openSync(file, "r");
  try {
    const buffer = Buffer.alloc(4096);
    const read = readSync(fd, buffer, 0, buffer.length, 0);
    return buffer.subarray(0, read).toString("utf8").split("\n")[0] ?? "";
  } finally {
    closeSync(fd);
  }
}

// The folders this machine has run omo in (each session folder's newest transcript names its cwd), with every folder
// above them up to home, owt's workspaces and their main checkouts, and home itself: the folders a store can belong to.
function knownFolders(): string[] {
  const found = new Set<string>([HOME]);
  const add = (path: string) => {
    for (let dir = path; dir.startsWith(`${HOME}/`) && !found.has(dir); dir = dirname(dir)) found.add(dir);
  };
  for (const dir of existsSync(SESSIONS) ? readdirSync(SESSIONS) : []) {
    try {
      const newest = readdirSync(join(SESSIONS, dir)).filter((name) => name.endsWith(".jsonl")).sort().at(-1);
      const cwd = newest ? (JSON.parse(firstLine(join(SESSIONS, dir, newest))) as { cwd?: string }).cwd : undefined;
      if (cwd) add(cwd);
    } catch {
      // A session folder without a readable transcript names no folder.
    }
  }
  for (const repo of existsSync(OWT_ROOT) ? readdirSync(OWT_ROOT) : []) {
    for (const name of existsSync(join(OWT_ROOT, repo)) && statSync(join(OWT_ROOT, repo)).isDirectory() ? readdirSync(join(OWT_ROOT, repo)) : []) {
      add(join(OWT_ROOT, repo, name));
    }
  }
  for (const path of [...found]) {
    const main = checkout(path).main;
    if (main) add(main);
  }
  return [...found].sort();
}

function folderFor(path: string): Folder | undefined {
  const { origin, worktree } = checkout(path);
  const key = keyFor(path, HOME, origin, worktree);
  return key ? { path, key } : undefined;
}

type Store = Folder & { id: string; repo: string };

// Each folder with a store of its own (a link is another folder's store, synced under that folder's key), and each
// without one. When two stores share a key, the first by path syncs and the other is left alone.
function survey(folders: string[]) {
  const stores = new Map<string, Store>();
  const bare = new Map<string, Store>();
  for (const path of folders) {
    const folder = folderFor(path);
    if (!folder) continue;
    const id = memoryId(path);
    const entry = { ...folder, id, repo: join(AGENTS, id, "repo") };
    let kind: "store" | "link" | "none" = "none";
    try {
      kind = lstatSync(join(AGENTS, id)).isSymbolicLink() ? "link" : existsSync(join(entry.repo, ".git")) ? "store" : "none";
    } catch {
      kind = "none";
    }
    if (kind === "store" && !stores.has(folder.key)) stores.set(folder.key, entry);
    if (kind === "none" && !bare.has(folder.key)) bare.set(folder.key, entry);
  }
  for (const key of stores.keys()) bare.delete(key);
  return { stores, bare };
}

function remoteHeads(url: string): Map<string, string> | undefined {
  const listed = git(HOME, ["ls-remote", "--heads", url]);
  if (!listed.ok) {
    log(`cannot read ${url}: ${listed.err.split("\n").at(-1)}`);
    return undefined;
  }
  const heads = new Map<string, string>();
  for (const line of listed.out.split("\n").filter(Boolean)) {
    const [sha, ref] = line.split("\t");
    if (sha && ref?.startsWith("refs/heads/")) heads.set(ref.slice("refs/heads/".length), sha);
  }
  return heads;
}

const REMOTE_REF = "refs/omo-sync/remote";

function push(store: Store, branch: string, url: string, head: string) {
  const pushed = git(store.repo, ["push", "--quiet", url, `HEAD:refs/heads/${branch}`]);
  if (!pushed.ok) return log(`${store.id}: push to ${branch} failed, next run retries: ${pushed.err.split("\n").at(-1)}`);
  git(store.repo, ["update-ref", REMOTE_REF, head]);
  log(`${store.id}: pushed ${head.slice(0, 7)} to ${branch}`);
}

// Brings one store and its branch together: a fast-forward either way, else a merge, then the result goes up.
function syncStore(store: Store, branch: string, url: string, remote: string | undefined, union: string) {
  const head = git(store.repo, ["rev-parse", "--verify", "-q", "HEAD"]).out;
  if (!head || head === remote) return;
  const known = remote !== undefined && git(store.repo, ["cat-file", "-e", `${remote}^{commit}`]).ok;
  if (remote === undefined || (known && git(store.repo, ["merge-base", "--is-ancestor", remote, head]).ok)) return push(store, branch, url, head);

  const fd = lock(join(AGENTS, store.id, "runtime", "locks", "git-activity.flock"), 10_000);
  if (fd === undefined) return log(`${store.id}: omo is using the store, next run retries`);
  try {
    if (git(store.repo, ["status", "--porcelain"]).out || existsSync(join(store.repo, ".git", "MERGE_HEAD"))) {
      return log(`${store.id}: has changes not committed yet, next run retries`);
    }
    const fetched = git(store.repo, ["fetch", "--quiet", "--no-tags", url, `+refs/heads/${branch}:${REMOTE_REF}`]);
    if (!fetched.ok) return log(`${store.id}: fetch of ${branch} failed: ${fetched.err.split("\n").at(-1)}`);
    const theirs = git(store.repo, ["rev-parse", REMOTE_REF]).out;
    const ours = git(store.repo, ["rev-parse", "HEAD"]).out;
    const message = `Merge memory from ${branch} on the sync remote (omo-memory-sync on ${hostname()})`;
    let merged;
    if (git(store.repo, ["merge-base", "--is-ancestor", ours, theirs]).ok) {
      merged = git(store.repo, ["merge", "--ff-only", "--quiet", theirs]);
    } else if (git(store.repo, ["merge-base", ours, theirs]).ok) {
      merged = git(store.repo, ["-c", `core.attributesFile=${union}`, "merge", "--no-verify", "--no-edit", "--quiet", "-m", message, theirs]);
    } else {
      merged = git(store.repo, ["merge", "--allow-unrelated-histories", "-X", "theirs", "--no-verify", "--no-edit", "--quiet", "-m", message, theirs]);
    }
    if (!merged.ok) {
      git(store.repo, ["merge", "--abort"]);
      return log(`${store.id}: could not merge ${branch}, left as it was: ${merged.err.split("\n").at(-1)}`);
    }
    log(`${store.id}: took ${theirs.slice(0, 7)} from ${branch}`);
  } finally {
    closeSync(fd);
  }
  const after = git(store.repo, ["rev-parse", "HEAD"]).out;
  if (after !== git(store.repo, ["rev-parse", REMOTE_REF]).out) push(store, branch, url, after);
}

// A store for a folder that has none here yet, made from its branch with the identity omo gives its own stores.
function createStore(store: Store, branch: string, url: string) {
  mkdirSync(store.repo, { recursive: true, mode: 0o700 });
  const steps: string[][] = [
    ["init", "--quiet", "-b", "main"],
    ["config", "omo.agentid", store.id],
    ["config", "user.name", "OmO Agent"],
    ["config", "user.email", `${store.id}@omo.local`],
    ["config", "commit.gpgsign", "false"],
    ["config", "gc.auto", "0"],
    ["fetch", "--quiet", "--no-tags", url, `+refs/heads/${branch}:${REMOTE_REF}`],
    ["checkout", "--quiet", "-B", "main", REMOTE_REF],
  ];
  for (const step of steps) {
    const done = git(store.repo, step);
    if (!done.ok) {
      rmSync(join(AGENTS, store.id), { recursive: true, force: true });
      return log(`${store.id}: could not make the store from ${branch}: ${done.err.split("\n").at(-1)}`);
    }
  }
  log(`${store.id}: made from ${branch} for ${store.path}`);
}

function run(only?: string): number {
  const url = remoteUrl();
  if (!url) return 0;
  mkdirSync(STATE, { recursive: true, mode: 0o700 });
  const running = lock(join(STATE, "run.lock"), only ? 60_000 : 0);
  if (running === undefined) return 0;
  try {
    const heads = remoteHeads(url);
    if (!heads) return 1;
    const union = join(STATE, "union.attributes");
    writeFileSync(union, "* merge=union\n");
    const { stores, bare } = survey(only ? [only] : knownFolders());
    for (const store of stores.values()) syncStore(store, branchFor(store.key), url, heads.get(branchFor(store.key)), union);
    for (const store of bare.values()) {
      if (heads.has(branchFor(store.key))) createStore(store, branchFor(store.key), url);
    }
    return 0;
  } finally {
    closeSync(running);
  }
}

function status(): number {
  const url = remoteUrl();
  if (!url) {
    console.log("omo-memory-sync: no remote set (~/.config/omo-memory-sync/remote)");
    return 1;
  }
  const heads = remoteHeads(url) ?? new Map<string, string>();
  const { stores, bare } = survey(knownFolders());
  const rows = [...stores.values()].map((store) => {
    const head = git(store.repo, ["rev-parse", "--verify", "-q", "HEAD"]).out;
    const remote = heads.get(branchFor(store.key));
    const state = !head ? "no commits yet, nothing to sync" : !remote ? "not on the remote" : remote === head ? "in step" : "differs, next run syncs";
    heads.delete(branchFor(store.key));
    return `${store.id}\t${store.key}\t${state}`;
  });
  for (const store of bare.values()) {
    if (heads.delete(branchFor(store.key))) rows.push(`${store.id}\t${store.key}\tno store here yet, next run makes it`);
  }
  for (const branch of heads.keys()) rows.push(`-\t${branch}\tonly on the remote (no such folder here)`);
  console.log(rows.join("\n"));
  return 0;
}

function install(): number {
  const script = join(HOME, ".local", "bin", "omo-memory-sync");
  const logFile = join(STATE, "sync.log");
  mkdirSync(STATE, { recursive: true, mode: 0o700 });
  if (process.platform === "darwin") {
    const plist = join(HOME, "Library", "LaunchAgents", `${LABEL}.plist`);
    mkdirSync(dirname(plist), { recursive: true });
    writeFileSync(
      plist,
      `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${process.execPath}</string>
    <string>${script}</string>
    <string>run</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    <string>${HOME}/.local/bin:${dirname(process.execPath)}:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin</string>
    <key>XDG_CONFIG_HOME</key>
    <string>${process.env.XDG_CONFIG_HOME ?? join(HOME, ".config")}</string>
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>StartInterval</key>
  <integer>${INTERVAL_SECONDS}</integer>
  <key>ProcessType</key>
  <string>Background</string>
  <key>StandardOutPath</key>
  <string>${logFile}</string>
  <key>StandardErrorPath</key>
  <string>${logFile}</string>
</dict>
</plist>
`,
    );
    const domain = `gui/${process.getuid?.()}`;
    Bun.spawnSync(["launchctl", "bootout", `${domain}/${LABEL}`], { stderr: "ignore" });
    const loaded = Bun.spawnSync(["launchctl", "bootstrap", domain, plist], { stderr: "inherit" });
    if (loaded.exitCode !== 0) return 1;
    console.log(`omo-memory-sync: syncing every ${INTERVAL_SECONDS / 60} minutes (${plist})`);
    return 0;
  }
  const units = join(process.env.XDG_CONFIG_HOME ?? join(HOME, ".config"), "systemd", "user");
  mkdirSync(units, { recursive: true });
  writeFileSync(
    join(units, "omo-memory-sync.service"),
    `[Unit]
Description=Sync omo's memory stores with their git remote

[Service]
Type=oneshot
Environment=PATH=${HOME}/.local/bin:${dirname(process.execPath)}:/usr/local/bin:/usr/bin:/bin
ExecStart=${process.execPath} ${script} run
StandardOutput=append:${logFile}
StandardError=append:${logFile}
`,
  );
  writeFileSync(
    join(units, "omo-memory-sync.timer"),
    `[Unit]
Description=Sync omo's memory stores every ${INTERVAL_SECONDS / 60} minutes

[Timer]
OnBootSec=1min
OnUnitActiveSec=${INTERVAL_SECONDS}s

[Install]
WantedBy=timers.target
`,
  );
  const enabled = Bun.spawnSync(["sh", "-c", "systemctl --user daemon-reload && systemctl --user enable --now omo-memory-sync.timer"], { stderr: "inherit" });
  if (enabled.exitCode !== 0) return 1;
  console.log(`omo-memory-sync: syncing every ${INTERVAL_SECONDS / 60} minutes (${join(units, "omo-memory-sync.timer")})`);
  return 0;
}

function uninstall(): number {
  if (process.platform === "darwin") {
    const plist = join(HOME, "Library", "LaunchAgents", `${LABEL}.plist`);
    Bun.spawnSync(["launchctl", "bootout", `gui/${process.getuid?.()}/${LABEL}`], { stderr: "ignore" });
    rmSync(plist, { force: true });
    console.log(`omo-memory-sync: removed ${plist}`);
    return 0;
  }
  const units = join(process.env.XDG_CONFIG_HOME ?? join(HOME, ".config"), "systemd", "user");
  Bun.spawnSync(["sh", "-c", "systemctl --user disable --now omo-memory-sync.timer"], { stderr: "ignore" });
  rmSync(join(units, "omo-memory-sync.service"), { force: true });
  rmSync(join(units, "omo-memory-sync.timer"), { force: true });
  Bun.spawnSync(["systemctl", "--user", "daemon-reload"]);
  console.log(`omo-memory-sync: removed ${join(units, "omo-memory-sync.timer")}`);
  return 0;
}

export async function main(args: string[]): Promise<number> {
  const [command, ...rest] = args;
  if (command === "run") {
    if (rest.length === 0) return run();
    if (rest.length === 2 && rest[0] === "--path" && rest[1]) {
      if (existsSync(rest[1])) return run(realpathSync(rest[1]));
      console.error(`omo-memory-sync: no folder ${rest[1]}`);
      return 1;
    }
  }
  if (command === "status" && rest.length === 0) return status();
  if (command === "install" && rest.length === 0) return install();
  if (command === "uninstall" && rest.length === 0) return uninstall();
  console.error(USAGE);
  return 2;
}
