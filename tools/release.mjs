#!/usr/bin/env node
/**
 * Release helper. See `.claude/skills/release/SKILL.md` for the release process.
 *
 *     node tools/release.mjs prs                  List the changes since the last release, and if the changelog has them
 *     node tools/release.mjs prepare <x.y.z>      Update version, release date, changelog and licenses
 *     node tools/release.mjs check [x.y.z]        Verify that the files are consistent. Default: version of package.json
 *     node tools/release.mjs notes <x.y.z>        Print the changelog section of a version
 *
 * This script doesn't commit, tag or push. It has no dependencies, CI uses it without installing the npm packages.
 *
 * @copyright (c) 2026 by Unfolded Circle ApS.
 * @license Mozilla Public License Version 2.0, see LICENSE for more details.
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const UNRELEASED = "## Unreleased\n\n_Changes in the next release_\n";

function fail(message) {
  console.error(message);
  process.exit(1);
}

const read = (file) => fs.readFileSync(path.join(root, file), "utf-8");
const readJson = (file) => JSON.parse(read(file));
const write = (file, text) => fs.writeFileSync(path.join(root, file), text);
const run = (command, args) => execFileSync(command, args, { cwd: root, encoding: "utf-8" }).trim();

function parseVersion(version) {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(version ?? "");
  if (!match) {
    fail(`Not a valid version (x.y.z): ${version}`);
  }
  return match.slice(1).map(Number);
}

function isNewer(version, than) {
  const [a, b] = [parseVersion(version), parseVersion(than)];
  const index = a.findIndex((part, i) => part !== b[i]);
  return index >= 0 && a[index] > b[index];
}

/** The local date, not UTC. */
function today() {
  const now = new Date();
  return [now.getFullYear(), now.getMonth() + 1, now.getDate()].map((n) => String(n).padStart(2, "0")).join("-");
}

/** Heading and text of a changelog section, `undefined` if there is none. The name is a version or "Unreleased". */
function changelogSection(name) {
  const sections = read("CHANGELOG.md").split(/^(?=## )/m);
  const section = sections.find((s) => s.startsWith(`## ${name} - `) || s.startsWith(`## ${name}\n`));
  if (section === undefined) {
    return undefined;
  }
  const [heading, ...lines] = section.split("\n");
  const text = lines
    .join("\n")
    .replace("_Changes in the next release_", "")
    .replace(/\n---\s*$/, "\n")
    .trim();
  return { heading, text };
}

/** All changes since the last release tag. Reads the git log: GitHub doesn't list stacked pull requests by base. */
function changesSinceLastRelease() {
  const tag = run("git", ["describe", "--tags", "--abbrev=0", "--match", "v[0-9]*"]);
  const log = run("git", ["log", "--first-parent", "--format=%h%x09%s", `${tag}..HEAD`]);
  const changes = log.split("\n").filter(Boolean);
  return {
    tag,
    changes: changes.map((line) => {
      const [hash, subject] = line.split("\t");
      const pr = /\(#(\d+)\)$/.exec(subject) ?? /^Merge pull request #(\d+)/.exec(subject);
      return { hash, subject, pr: pr?.[1] };
    })
  };
}

function listChanges() {
  const { tag, changes } = changesSinceLastRelease();
  // The entries are in the section of the new version after `prepare`
  const version = readJson("package.json").version;
  const section = `v${version}` === tag ? "Unreleased" : version;
  const text = changelogSection(section)?.text ?? "";
  console.log(`Changes since ${tag}, compared with the changelog section "${section}":\n`);
  for (const { hash, subject, pr } of changes) {
    const state = pr === undefined ? "no PR  " : text.includes(`/pull/${pr})`) ? "ok     " : "MISSING";
    console.log(`${state}  ${hash}  ${subject}`);
  }
  // An entry can have several lines
  const unlinked = text
    .split(/^(?=- |#)/m)
    .filter((entry) => entry.startsWith("- ") && !entry.includes("/pull/"))
    .map((entry) => entry.trim());
  if (unlinked.length > 0) {
    console.log(`\nChangelog entries without a pull request link:\n\n${unlinked.join("\n")}`);
  }
}

function prepare(version) {
  const current = readJson("package.json").version;
  if (!isNewer(version, current)) {
    fail(`Version ${version} is not newer than the current version ${current}`);
  }
  if (!changelogSection("Unreleased")?.text) {
    fail("The changelog has no unreleased entries");
  }
  const changelog = read("CHANGELOG.md");
  if (!changelog.includes(UNRELEASED)) {
    fail(`The changelog doesn't contain the expected text:\n${UNRELEASED}`);
  }
  const date = today();

  // Updates package.json and package-lock.json, without changing any dependency
  run("npm", ["version", version, "--no-git-tag-version"]);
  write("driver.json", JSON.stringify({ ...readJson("driver.json"), version, release_date: date }, null, 2) + "\n");

  // The new section starts below the separator line. The old separator is between the entries and the last release.
  const [before, after] = changelog.split(UNRELEASED);
  const entries = after.replace(/\n---\n+(?=## )/, "\n");
  write("CHANGELOG.md", `${before}${UNRELEASED}\n---\n\n## ${version} - ${date}\n${entries}`);

  console.log(run("node", ["tools/licenses.mjs"]));
  console.log(`Prepared release ${version}`);
}

function check(version = readJson("package.json").version) {
  parseVersion(version);
  const errors = [];
  const lock = readJson("package-lock.json");
  const driver = readJson("driver.json");
  const versions = {
    "package.json": readJson("package.json").version,
    "package-lock.json": lock.version,
    'package-lock.json (packages[""])': lock.packages[""].version,
    "driver.json": driver.version
  };
  for (const [file, found] of Object.entries(versions)) {
    if (found !== version) {
      errors.push(`${file}: version is ${found} instead of ${version}`);
    }
  }
  const section = changelogSection(version);
  if (!section?.text) {
    errors.push(`CHANGELOG.md: no entries for version ${version}`);
  } else if (section.heading !== `## ${version} - ${driver.release_date}`) {
    errors.push(`CHANGELOG.md: date of "${section.heading}" doesn't match driver.json: ${driver.release_date}`);
  }
  if (changelogSection("Unreleased")?.text) {
    errors.push("CHANGELOG.md: there are still unreleased entries");
  }
  if (errors.length > 0) {
    fail(errors.join("\n"));
  }
  console.log(`Release ${version} is consistent`);
}

function notes(version) {
  parseVersion(version);
  const text = changelogSection(version)?.text;
  if (!text) {
    fail(`CHANGELOG.md: no entries for version ${version}`);
  }
  console.log(text);
}

const commands = { prs: listChanges, prepare, check, notes };
const [command, version] = process.argv.slice(2);
if (!Object.hasOwn(commands, command ?? "")) {
  fail("Usage: node tools/release.mjs prs | prepare <x.y.z> | check [x.y.z] | notes <x.y.z>");
}
commands[command](version);
