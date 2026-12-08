import { describe, expect, test } from "bun:test";
import { branchFor, keyFor, memoryId, originKey } from "./keys.ts";

describe("memory keys", () => {
  test("a folder's id is omo's: its name as a slug and the sha256 of its path", () => {
    expect(memoryId("/home/ubuntu")).toBe("ubuntu-ce4fda48");
    expect(memoryId("/srv/My Project!")).toMatch(/^my-project-[0-9a-f]{8}$/);
  });

  test("every form of a remote URL gives the same origin", () => {
    const forms = [
      "git@git.example.com:team/app.git",
      "ssh://git@git.example.com:2222/team/app.git",
      "https://user@git.example.com/team/app",
      "https://git.example.com/Team/App.git/",
    ];
    expect(forms.map(originKey)).toEqual(forms.map(() => "git.example.com/team/app"));
    expect(originKey("/srv/repos/app.git")).toBeUndefined();
  });

  test("home, checkouts with an origin, worktrees and plain folders each get their key", () => {
    const home = "/home/me";
    expect(keyFor(home, home)).toBe("home");
    expect(keyFor("/home/me/code/app", home, "git.example.com/team/app")).toBe("repo/git.example.com/team/app");
    expect(keyFor("/home/me/worktrees/app/oslo", home, "git.example.com/team/app", true)).toBe("path/worktrees/app/oslo");
    expect(keyFor("/home/me/notes", home)).toBe("path/notes");
    expect(keyFor("/tmp/scratch", home)).toBeUndefined();
  });

  test("a key becomes one branch name git accepts, so nested folders never clash", () => {
    const keys = ["home", "path/notes", "path/notes/work", "path/.hidden/x.lock", "path/a..b/c.", "repo/git.example.com/team/app"];
    const branches = keys.map(branchFor);
    expect(branches).toEqual(["home", "path/notes", "path/notes%2Fwork", "path/%2Ehidden%2Fx%2Elock", "path/a%2E.b%2Fc%2E", "repo/git.example.com%2Fteam%2Fapp"]);
    for (const branch of branches) {
      expect(Bun.spawnSync(["git", "check-ref-format", "--branch", branch]).exitCode).toBe(0);
    }
  });
});
