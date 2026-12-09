// clipshare's commands. The machines share one clipboard through their agent-state instances (its /api/clipboard
// routes and sync exchange), so no terminal, SSH session or Herdr connection has to be attached for a copy to arrive.

import { spawn } from "bun";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { type Clip, importKey, MAX_TEXT_BYTES, newKey, open, seal } from "./seal.ts";

const USAGE = `clipshare: one clipboard shared by your machines, end to end encrypted, carried by agent-state.

  clipshare copy [text]        share text (or stdin)
  clipshare paste              print the newest shared clip
  clipshare status             where this machine stands
  clipshare pause | resume     stop or start sending this Mac's copies (receiving goes on)
  clipshare watch              macOS: send each text copy, put clips from other machines on the clipboard
  clipshare install | uninstall    macOS: run watch as a launchd agent
  clipshare key init           make this machine's key (once, on the first machine)
  clipshare key export         print the key, to pipe into \`clipshare key import\` on another machine over ssh

The key is ~/.config/clipshare/key; agent-state and the tunnels only ever carry sealed clips. The local agent-state
and this machine's token come from ~/.config/agent-state/collector.env. Copies that password managers mark as
concealed or transient never leave the Mac.`;

const HOME = homedir();
const KEY_FILE = join(process.env.XDG_CONFIG_HOME ?? join(HOME, ".config"), "clipshare", "key");
const STATE = join(process.env.XDG_STATE_HOME ?? join(HOME, ".local", "state"), "clipshare");
const PAUSED = join(STATE, "paused");
const LABEL = "dev.dotfiles.clipshare";
const PLIST = join(HOME, "Library", "LaunchAgents", `${LABEL}.plist`);
const WAIT_SECONDS = 25;

const say = (line: string) => console.error(`clipshare: ${line}`);

function agentState() {
  const file = join(process.env.XDG_CONFIG_HOME ?? join(HOME, ".config"), "agent-state", "collector.env");
  const fromFile: Record<string, string> = {};
  if (existsSync(file)) {
    for (const line of readFileSync(file, "utf8").split("\n")) {
      const match = /^\s*(?:export\s+)?([A-Z_]+)=(.*)$/.exec(line);
      if (match) fromFile[match[1]] = match[2].trim().replace(/^(["'])(.*)\1$/, "$2");
    }
  }
  const pick = (name: string) => process.env[name] || fromFile[name] || "";
  const url = pick("AGENT_STATE_URL").replace(/\/+$/, "");
  const token = pick("AGENT_STATE_TOKEN");
  const machine = pick("AGENT_STATE_MACHINE");
  if (!url || !token || !machine) throw new Error(`no agent-state for this machine: ${file} needs AGENT_STATE_URL, AGENT_STATE_TOKEN and AGENT_STATE_MACHINE`);
  return { url, token, machine };
}

async function loadKey() {
  if (!existsSync(KEY_FILE)) throw new Error(`no key at ${KEY_FILE}: run \`clipshare key init\` on the first machine, then \`clipshare key export | ssh <machine> clipshare key import\``);
  return importKey(readFileSync(KEY_FILE, "utf8"));
}

function writeKey(encoded: string) {
  mkdirSync(dirname(KEY_FILE), { recursive: true, mode: 0o700 });
  writeFileSync(KEY_FILE, `${encoded.trim()}\n`, { mode: 0o600 });
  chmodSync(KEY_FILE, 0o600);
}

type Server = ReturnType<typeof agentState>;

async function post(server: Server, clip: Clip) {
  const response = await fetch(`${server.url}/api/clipboard`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${server.token}` },
    body: JSON.stringify(clip),
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error(`agent-state took no clip (${response.status}): ${(await response.text()).slice(0, 200)}`);
}

async function next(server: Server, after: string | undefined, wait: number): Promise<Clip | undefined> {
  const query = new URLSearchParams({ wait: String(wait), ...(after ? { after } : {}) });
  const response = await fetch(`${server.url}/api/clipboard?${query}`, {
    headers: { authorization: `Bearer ${server.token}` },
    signal: AbortSignal.timeout((wait + 15) * 1000),
  });
  if (response.status === 204) return undefined;
  if (response.status === 404) throw new Error(`the agent-state at ${server.url} has no shared clipboard yet (update it)`);
  if (!response.ok) throw new Error(`agent-state answered ${response.status}: ${(await response.text()).slice(0, 200)}`);
  return (await response.json()) as Clip;
}

async function readInput(args: string[]) {
  if (args.length > 0) return args.join(" ");
  return new Response(Bun.stdin.stream()).text();
}

async function copy(args: string[]) {
  const text = await readInput(args);
  if (!text) return 0;
  const server = agentState();
  await post(server, await seal(await loadKey(), text, server.machine));
  return 0;
}

async function paste() {
  const server = agentState();
  const clip = await next(server, undefined, 0);
  if (!clip) {
    say("nothing shared since this machine's agent-state started");
    return 1;
  }
  process.stdout.write(await open(await loadKey(), clip));
  return 0;
}

async function status() {
  const lines: string[] = [];
  let server: Server | undefined;
  try {
    server = agentState();
    lines.push(`machine   ${server.machine} (agent-state ${server.url})`);
  } catch (error) {
    lines.push(`machine   ${(error as Error).message}`);
  }
  lines.push(`key       ${existsSync(KEY_FILE) ? KEY_FILE : "none (clipshare key init | key import)"}`);
  if (server) {
    try {
      const clip = await next(server, undefined, 0);
      lines.push(`newest    ${clip ? `from ${clip.from}, ${new Date(clip.at).toLocaleString()}` : "none yet"}`);
    } catch (error) {
      lines.push(`newest    ${(error as Error).message}`);
    }
  }
  if (process.platform === "darwin") {
    const loaded = (await spawn(["launchctl", "print", `gui/${process.getuid?.()}/${LABEL}`], { stdout: "ignore", stderr: "ignore" }).exited) === 0;
    lines.push(`watch     ${loaded ? "running (launchd)" : "not running (clipshare install)"}${existsSync(PAUSED) ? ", paused" : ""}`);
  }
  console.log(lines.join("\n"));
  return 0;
}

const sha = (text: string) => new Bun.CryptoHasher("sha256").update(text).digest("hex");

// Texts that came from or went to the shared clipboard lately: the copy a clip makes on this Mac's clipboard, and a
// copy a terminal also delivered over OSC 52, are not sent back.
function recentTexts(ms = 120_000) {
  const seen = new Map<string, number>();
  return {
    add: (text: string) => seen.set(sha(text), Date.now()),
    has(text: string) {
      for (const [hash, at] of seen) if (Date.now() - at > ms) seen.delete(hash);
      return seen.has(sha(text));
    },
  };
}

async function setClipboard(text: string) {
  const pbcopy = spawn(["/usr/bin/pbcopy"], { stdin: "pipe" });
  pbcopy.stdin.write(text);
  await pbcopy.stdin.end();
  if ((await pbcopy.exited) !== 0) throw new Error("pbcopy failed");
}

async function watch() {
  if (process.platform !== "darwin") {
    say("watch is for macOS; on other machines pbcopy and pbpaste use clipshare directly");
    return 1;
  }
  const server = agentState();
  const key = await loadKey();
  const recent = recentTexts();
  say(`watching as ${server.machine} through ${server.url}`);

  const receive = async () => {
    let after = (await next(server, undefined, 0).catch(() => undefined))?.id;
    let failing = "";
    for (;;) {
      try {
        const clip = await next(server, after, WAIT_SECONDS);
        if (failing) say("agent-state is back");
        failing = "";
        if (!clip) continue;
        after = clip.id;
        if (clip.from === server.machine) continue;
        const text = await open(key, clip);
        if (recent.has(text)) continue;
        recent.add(text);
        await setClipboard(text);
        say(`clip from ${clip.from} on the clipboard (${text.length} characters)`);
      } catch (error) {
        const message = (error as Error).message;
        if (message !== failing) say(message);
        failing = message;
        await Bun.sleep(5000);
      }
    }
  };

  const send = async () => {
    for (;;) {
      const watcher = spawn(["osascript", "-l", "JavaScript", join(import.meta.dir, "pasteboard.js")], { stdout: "pipe", stderr: "inherit" });
      const lines = watcher.stdout.pipeThrough(new TextDecoderStream());
      let buffered = "";
      for await (const chunk of lines) {
        buffered += chunk;
        let end = buffered.indexOf("\n");
        while (end >= 0) {
          const line = buffered.slice(0, end);
          buffered = buffered.slice(end + 1);
          end = buffered.indexOf("\n");
          const change = JSON.parse(line) as { text?: string | null; skip?: string };
          const text = change.text;
          if (change.skip || !text || existsSync(PAUSED) || recent.has(text)) continue;
          if (new TextEncoder().encode(text).length > MAX_TEXT_BYTES) {
            say(`a copy of ${text.length} characters is too big to share`);
            continue;
          }
          recent.add(text);
          await post(server, await seal(key, text, server.machine)).catch((error: Error) => say(error.message));
        }
      }
      say(`the pasteboard watcher stopped (${await watcher.exited}); starting it again`);
      await Bun.sleep(2000);
    }
  };

  await Promise.all([receive(), send()]);
  return 0;
}

function plist(bin: string) {
  const bunPath = Bun.which("bun") ?? join(HOME, ".bun", "bin", "bun");
  const log = join(HOME, "Library", "Logs", "clipshare.log");
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${LABEL}</string>
  <key>ProgramArguments</key><array><string>${bunPath}</string><string>${bin}</string><string>watch</string></array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>10</integer>
  <key>StandardOutPath</key><string>${log}</string>
  <key>StandardErrorPath</key><string>${log}</string>
</dict>
</plist>
`;
}

async function install() {
  if (process.platform !== "darwin") {
    say("nothing to install here: pbcopy and pbpaste use clipshare directly");
    return 0;
  }
  agentState();
  await loadKey();
  const domain = `gui/${process.getuid?.()}`;
  await spawn(["launchctl", "bootout", `${domain}/${LABEL}`], { stdout: "ignore", stderr: "ignore" }).exited;
  mkdirSync(dirname(PLIST), { recursive: true });
  writeFileSync(PLIST, plist(join(HOME, ".local", "bin", "clipshare")));
  const code = await spawn(["launchctl", "bootstrap", domain, PLIST], { stderr: "inherit" }).exited;
  if (code !== 0) return code;
  say(`watch runs as ${LABEL} (log ~/Library/Logs/clipshare.log)`);
  return 0;
}

async function uninstall() {
  if (process.platform !== "darwin") return 0;
  await spawn(["launchctl", "bootout", `gui/${process.getuid?.()}/${LABEL}`], { stdout: "ignore", stderr: "ignore" }).exited;
  rmSync(PLIST, { force: true });
  return 0;
}

async function key(args: string[]) {
  switch (args[0]) {
    case "init":
      if (existsSync(KEY_FILE)) {
        say(`${KEY_FILE} exists already; every machine needs the same key, so it stays`);
        return 1;
      }
      writeKey(newKey());
      say(`made ${KEY_FILE}`);
      return 0;
    case "export":
      await loadKey();
      process.stdout.write(readFileSync(KEY_FILE, "utf8"));
      return 0;
    case "import": {
      const encoded = (await new Response(Bun.stdin.stream()).text()).trim();
      await importKey(encoded);
      writeKey(encoded);
      say(`saved ${KEY_FILE}`);
      return 0;
    }
    default:
      console.error(USAGE);
      return 2;
  }
}

export async function main(args: string[]): Promise<number> {
  try {
    switch (args[0]) {
      case "copy":
        return await copy(args.slice(1));
      case "paste":
        return await paste();
      case "status":
        return await status();
      case "pause":
        mkdirSync(STATE, { recursive: true });
        writeFileSync(PAUSED, "");
        return 0;
      case "resume":
        rmSync(PAUSED, { force: true });
        return 0;
      case "watch":
        return await watch();
      case "install":
        return await install();
      case "uninstall":
        return await uninstall();
      case "key":
        return await key(args.slice(1));
      default:
        console.error(USAGE);
        return args.length === 0 || args[0] === "help" || args[0] === "--help" ? 0 : 2;
    }
  } catch (error) {
    say((error as Error).message);
    return 1;
  }
}
