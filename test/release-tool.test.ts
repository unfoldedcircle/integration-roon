/**
 * Tests for the release script `tools/release.mjs` with a copy of the tools in a temporary git repository.
 *
 * @copyright (c) 2026 by Unfolded Circle ApS.
 * @license Mozilla Public License Version 2.0, see LICENSE for more details.
 */

import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test, { type ExecutionContext } from "ava";

const TOOLS = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "tools");

const PULL = "https://github.com/unfoldedcircle/integration-roon/pull";
const CHANGELOG = `# Changelog

## Unreleased

_Changes in the next release_

### Added

- Grouping of zones,
  in two lines ([#2](${PULL}/2)).

### Fixed

- Volume.

---

## 0.1.0 - 2026-01-02

### Added

- First release.
`;

function createProject(t: ExecutionContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "roon-release-"));
  t.teardown(() => fs.rmSync(dir, { recursive: true, force: true }));
  const write = (file: string, content: unknown) =>
    fs.writeFileSync(path.join(dir, file), typeof content === "string" ? content : JSON.stringify(content, null, 2));
  const read = (file: string) => fs.readFileSync(path.join(dir, file), "utf-8");
  const git = (...args: string[]) =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@localhost", "-c", "commit.gpgsign=false", ...args], {
      cwd: dir
    });
  const commit = (subject: string) => git("commit", "-q", "--allow-empty", "-m", subject);
  const release = (...args: string[]) => {
    const result = spawnSync("node", ["tools/release.mjs", ...args], { cwd: dir, encoding: "utf-8" });
    return { status: result.status, output: result.stdout + result.stderr };
  };

  fs.mkdirSync(path.join(dir, "tools"));
  for (const file of ["release.mjs", "licenses.mjs"]) {
    fs.copyFileSync(path.join(TOOLS, file), path.join(dir, "tools", file));
  }
  write("package.json", { name: "test", version: "0.1.0" });
  write("package-lock.json", {
    name: "test",
    version: "0.1.0",
    lockfileVersion: 3,
    packages: { "": { name: "test", version: "0.1.0" } }
  });
  write("driver.json", { driver_id: "test", version: "0.1.0", release_date: "2026-01-02" });
  write("CHANGELOG.md", CHANGELOG);
  git("init", "-q");
  commit("build: release v0.1.0");
  git("tag", "v0.1.0");
  commit("feat: grouping (#2)");
  commit("fix: volume (#22)");
  commit("direct change");
  return { read, write, release };
}

test("prepare updates the versions and moves the unreleased changelog entries", (t) => {
  const { read, release } = createProject(t);
  t.is(release("check").status, 1);

  t.is(release("prepare", "0.2.0").status, 0);

  const driver = JSON.parse(read("driver.json"));
  t.is(driver.version, "0.2.0");
  t.regex(driver.release_date, /^\d{4}-\d{2}-\d{2}$/);
  t.is(JSON.parse(read("package.json")).version, "0.2.0");
  t.is(JSON.parse(read("package-lock.json")).packages[""].version, "0.2.0");
  const expected = CHANGELOG.replace("\n---\n\n## 0.1.0", "\n## 0.1.0").replace(
    "_Changes in the next release_\n",
    `_Changes in the next release_\n\n---\n\n## 0.2.0 - ${driver.release_date}\n`
  );
  t.is(read("CHANGELOG.md"), expected);

  t.is(release("check").status, 0);
  t.is(release("check", "0.2.0").status, 0);
  t.is(release("check", "0.3.0").status, 1);
  t.regex(release("notes", "0.2.0").output, /^### Added\n\n- Grouping of zones,[^]*### Fixed\n\n- Volume\.\n$/);
  t.is(release("notes", "0.1.0").output, "### Added\n\n- First release.\n");
});

test("prepare rejects an invalid or old version and an empty changelog", (t) => {
  const { read, write, release } = createProject(t);
  for (const version of ["0.1.0", "0.0.9", "v0.2.0", "0.2"]) {
    t.is(release("prepare", version).status, 1, version);
  }
  t.is(read("CHANGELOG.md"), CHANGELOG);

  write("CHANGELOG.md", CHANGELOG.replace(/### Added\n\n- Grouping[^]*?---/, "---"));
  t.regex(release("prepare", "0.2.0").output, /no unreleased entries/);
  t.is(JSON.parse(read("package.json")).version, "0.1.0");
});

test("check finds a wrong version, date and remaining unreleased entries", (t) => {
  const { read, write, release } = createProject(t);
  release("prepare", "0.2.0");
  const changelog = read("CHANGELOG.md");

  write("driver.json", { version: "0.1.0", release_date: "2026-01-03" });
  write("CHANGELOG.md", changelog.replace("next release_\n", "next release_\n\n### Fixed\n\n- Late entry.\n"));

  const { status, output } = release("check");
  t.is(status, 1);
  t.regex(output, /driver\.json: version is 0\.1\.0 instead of 0\.2\.0/);
  t.regex(output, /doesn't match driver\.json: 2026-01-03/);
  t.regex(output, /still unreleased entries/);
});

test("prs lists the changes which are missing in the changelog, also after prepare", (t) => {
  const { release } = createProject(t);
  const verify = () => {
    const { output } = release("prs");
    t.regex(output, /ok {7}\w+ {2}feat: grouping \(#2\)/);
    t.regex(output, /MISSING {2}\w+ {2}fix: volume \(#22\)/);
    t.regex(output, /no PR {4}\w+ {2}direct change/);
    t.regex(output, /without a pull request link:\n\n- Volume\.\n$/);
  };
  verify();
  release("prepare", "0.2.0");
  verify();
});
