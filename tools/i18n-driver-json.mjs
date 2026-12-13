#!/usr/bin/env node
/**
 * Copies the translated driver metadata texts from `src/locales/<language>.json` into `driver.json`:
 * the description, the setup title and the text of the first setup screen (keys `driver.*`).
 *
 * The Remote reads these texts from `driver.json` before the driver runs, so they can't be translated at runtime.
 * Run this after updating the locale files, e.g. from Crowdin:
 *
 *     npm run i18n:driver
 *
 * With `--check`, nothing is written: the exit code is 1 if `driver.json` is not up to date.
 *
 * @copyright (c) 2026 by Unfolded Circle ApS.
 * @license Mozilla Public License Version 2.0, see LICENSE for more details.
 */

import fs from "fs";
import path from "path";

const root = path.join(path.dirname(new URL(import.meta.url).pathname), "..");
const driverFile = path.join(root, "driver.json");
const localesDir = path.join(root, "src", "locales");

function loadLocales() {
  const locales = {};
  for (const file of fs.readdirSync(localesDir).filter((f) => f.endsWith(".json"))) {
    locales[path.basename(file, ".json")] = JSON.parse(fs.readFileSync(path.join(localesDir, file), "utf-8"));
  }
  return locales;
}

/** The text of a key in all languages which have it. Languages in the order of `order`, then the others sorted. */
function languageText(locales, key, order) {
  const languages = [
    ...order.filter((l) => l in locales),
    ...Object.keys(locales)
      .filter((l) => !order.includes(l))
      .sort()
  ];
  const text = {};
  for (const lang of languages) {
    const value = key.split(".").reduce((node, name) => node?.[name], locales[lang]);
    if (typeof value === "string" && value.length > 0) {
      text[lang] = value;
    }
  }
  if (text.en === undefined) {
    throw new Error(`Missing English text: ${key}`);
  }
  return text;
}

/** Returns `driver.json` with the texts of the locale files. */
function updatedDriverInfo(driver, locales) {
  const order = ["en", ...Object.keys(driver.description ?? {}).filter((l) => l !== "en")];
  const updated = structuredClone(driver);
  updated.description = languageText(locales, "driver.description", order);
  const schema = updated.setup_data_schema;
  schema.title = languageText(locales, "driver.setup.title", order);
  const info = schema.settings.find((setting) => setting.id === "info");
  info.label = languageText(locales, "driver.setup.info_label", order);
  info.field.label.value = languageText(locales, "driver.setup.info", order);
  return updated;
}

const current = fs.readFileSync(driverFile, "utf-8");
const updated = JSON.stringify(updatedDriverInfo(JSON.parse(current), loadLocales()), null, 2) + "\n";

if (process.argv.includes("--check")) {
  if (updated !== current) {
    console.error("driver.json is not up to date with src/locales: run `npm run i18n:driver`");
    process.exit(1);
  }
} else if (updated !== current) {
  fs.writeFileSync(driverFile, updated);
  console.log("Updated driver.json");
} else {
  console.log("driver.json is up to date");
}
