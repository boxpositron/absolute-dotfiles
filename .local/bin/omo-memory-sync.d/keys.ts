// How one machine's omo memory store is found on another. omo names a folder's store <slug>-<first 8 hex of the
// sha256 of its path>, so the same project has a different id on every machine whose home differs. A store is
// matched across machines by a key instead: "home" for the home folder, "repo/<host>/<owner>/<name>" for a git
// checkout with an origin, and "path/<folder under home>" for any other folder. Each key is one branch of the remote.

import { createHash } from "node:crypto";
import { basename, relative } from "node:path";

// omo's default memory id for a folder (owt's memory_id does the same in bash).
export function memoryId(path: string): string {
  const slug = basename(path)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/, "");
  return `${slug || "agent"}-${createHash("sha256").update(path).digest("hex").slice(0, 8)}`;
}

// host/owner/name of a git remote URL, in https, ssh:// or scp form, whatever the user, port or .git suffix.
export function originKey(url: string): string | undefined {
  const match = url.trim().match(/^(?:[a-z][a-z0-9+.-]*:\/\/)?(?:[^@/]+@)?([^/:]+)(?::\d+)?[:/](.+?)(?:\.git)?\/*$/i);
  return match ? `${match[1]}/${match[2]}`.toLowerCase() : undefined;
}

// A linked worktree keeps its own key: owt points its memory at the main checkout's store, so one with a store of its
// own was made before that and is not the project's memory.
export function keyFor(path: string, home: string, origin?: string, worktree = false): string | undefined {
  if (path === home) return "home";
  if (origin && !worktree) return `repo/${origin}`;
  const rel = relative(home, path);
  return rel && !rel.startsWith("..") && !rel.startsWith("/") ? `path/${rel}` : undefined;
}

// A key as a branch name git accepts: its kind, then the rest percent-encoded into one name, since a branch can't sit
// where another branch's folder is (path/a beside path/a/b).
export function branchFor(key: string): string {
  const [kind, ...rest] = key.split("/");
  if (rest.length === 0) return kind ?? key;
  const name = encodeURIComponent(rest.join("/"))
    .replace(/[!~*'()]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`)
    .replace(/^\./, "%2E")
    .replace(/\.(?=\.)/g, "%2E")
    .replace(/\.(lock)?$/, "%2E$1");
  return `${kind}/${name}`;
}
