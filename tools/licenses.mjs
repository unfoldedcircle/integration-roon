#!/usr/bin/env node
/**
 * Creates `THIRD_PARTY_LICENSES.md`: the license texts of all npm packages which are shipped with the integration.
 *
 * The packages are read from `package-lock.json`, without the development and optional ones. This must match the
 * installation of the release build: `npm ci --omit=dev --omit=optional`.
 * The license texts are read from `node_modules`, development packages may be installed.
 *
 *     npm run licenses
 *
 * With `--check`, nothing is written: the exit code is 1 if the file is not up to date.
 *
 * The file is part of the release archive, and it is shown in the user interface of the Remote. Keep the format.
 *
 * @copyright (c) 2026 by Unfolded Circle ApS.
 * @license Mozilla Public License Version 2.0, see LICENSE for more details.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const outputName = "THIRD_PARTY_LICENSES.md";
const outputFile = path.join(root, outputName);

const HEADER = `# Roon integration for Remote Two/3

The Unfolded Circle Roon integration for Remote Two/3 is part of the firmware.

## Licenses

These are the licenses for the libraries we use in the shipped product.

### Licenses for OSS used in Roon integration are reproduced below

THE FOLLOWING SETS FORTH ATTRIBUTION NOTICES FOR THIRD PARTY SOFTWARE THAT MAY BE CONTAINED IN PORTIONS OF THE PRODUCT.

---

`;

const LICENSE_FILE = /^(licen[cs]e|copying|unlicense|notice|thirdpartynotice)/i;

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, "utf-8"));
}

/** License identifier, also from the deprecated `licenses` array and `{ type }` object of old packages. */
function licenseName(metadata) {
  const licenses = [metadata.license ?? metadata.licenses ?? []].flat();
  return licenses.map((license) => license.type ?? license).join(" OR ");
}

/** Web address of the source code. Packages installed from git link to the used commit. */
function sourceUrl(name, locked, metadata) {
  const git = locked.resolved?.match(/^git\+(?:ssh|https):\/\/(?:git@)?github\.com\/(.+?)(?:\.git)?#(\w+)$/);
  if (git) {
    return `https://github.com/${git[1]}/tree/${git[2]}`;
  }
  const repository = metadata.repository?.url ?? metadata.repository;
  if (!repository) {
    return `https://www.npmjs.com/package/${name}`;
  }
  if (/^[\w.-]+\/[\w.-]+$/.test(repository)) {
    return `https://github.com/${repository.replace(/\.git$/, "")}`;
  }
  return repository
    .replace(/^git\+/, "")
    .replace(/^(?:ssh:\/\/)?git@([^:/]+)[:/]/, "https://$1/")
    .replace(/^git:\/\//, "https://")
    .replace(/\.git$/, "");
}

/** A code block with a fence which is longer than any fence in the text. */
function codeBlock(text) {
  const longest = Math.max(2, ...(text.match(/`{3,}/g) ?? []).map((fence) => fence.length));
  const fence = "`".repeat(longest + 1);
  return `${fence}\n${text}\n${fence}\n`;
}

function createLicenses() {
  const sections = new Map();
  const errors = [];

  for (const [location, locked] of Object.entries(readJson(path.join(root, "package-lock.json")).packages)) {
    if (location === "" || locked.dev || locked.devOptional || locked.optional || locked.link) {
      continue;
    }
    const name = location.split("node_modules/").pop();
    const id = `${name}@${locked.version}`;
    const directory = path.join(root, location);
    const packageFile = path.join(directory, "package.json");
    const metadata = fs.existsSync(packageFile) ? readJson(packageFile) : undefined;
    if (metadata?.version !== locked.version) {
      errors.push(`${id}: not installed, or in another version. Run \`npm ci\`.`);
      continue;
    }

    const license = licenseName(metadata);
    const files = fs
      .readdirSync(directory)
      .filter((file) => LICENSE_FILE.test(file) && fs.statSync(path.join(directory, file)).isFile())
      .sort();
    if (!license || !files.some((file) => !/notice/i.test(file))) {
      errors.push(`${id}: no license ${license ? "text" : "identifier"} in the package.`);
      continue;
    }

    const texts = files.map((file) =>
      codeBlock(fs.readFileSync(path.join(directory, file), "utf-8").replace(/\r\n?/g, "\n").trim())
    );
    sections.set(
      id,
      `#### ${id}\nLicense: ${license}  \n` +
        "This software may be included in this product and a copy of the source code may be downloaded from: " +
        `${sourceUrl(name, locked, metadata)}.\n\n${texts.join("\n")}`
    );
  }

  if (errors.length > 0) {
    console.error(errors.join("\n"));
    process.exit(1);
  }
  const ids = [...sections.keys()].sort();
  return { count: ids.length, text: HEADER + ids.map((id) => sections.get(id)).join("\n") };
}

const { count, text } = createLicenses();
const current = fs.existsSync(outputFile) ? fs.readFileSync(outputFile, "utf-8") : undefined;

if (text === current) {
  console.log(`${outputName} is up to date (${count} packages)`);
} else if (process.argv.includes("--check")) {
  console.error(`${outputName} is not up to date: run \`npm run licenses\``);
  process.exit(1);
} else {
  fs.writeFileSync(outputFile, text);
  console.log(`Updated ${outputName} (${count} packages)`);
}
