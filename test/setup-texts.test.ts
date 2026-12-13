/**
 * Tests for the translations in `src/locales` and the setup texts built from them.
 *
 * @copyright (c) 2026 by Unfolded Circle ApS.
 * @license Mozilla Public License Version 2.0, see LICENSE for more details.
 */

import test from "ava";
import { execFileSync } from "child_process";
import fs from "fs";
import { IntlMessageFormat } from "intl-messageformat";
import path from "path";
import { i18all, LANGUAGES, textKeys } from "../src/i18n.js";
import * as texts from "../src/setup-texts.js";

const localesDir = path.join("src", "locales");

function readLocale(language: string): Record<string, unknown> {
  return JSON.parse(fs.readFileSync(path.join(localesDir, `${language}.json`), "utf-8"));
}

function value(locale: Record<string, unknown>, key: string): unknown {
  return key.split(".").reduce<unknown>((node, name) => (node as Record<string, unknown> | undefined)?.[name], locale);
}

/** All keys of a locale file, nested objects joined with a dot. */
function keysOf(node: Record<string, unknown>, prefix = ""): string[] {
  return Object.entries(node).flatMap(([name, child]) =>
    typeof child === "object" && child !== null
      ? keysOf(child as Record<string, unknown>, `${prefix}${name}.`)
      : [`${prefix}${name}`]
  );
}

/** The names of the placeholders of an ICU message. Throws if the message is not valid. */
function placeholders(message: string, language: string): string[] {
  const ast = new IntlMessageFormat(message, language.replace(/_/g, "-")).getAst();
  return ast
    .filter((element) => element.type !== 0)
    .map((element) => (element as { value: string }).value)
    .sort();
}

test("every locale file is loaded", (t) => {
  const files = fs
    .readdirSync(localesDir)
    .filter((file) => file.endsWith(".json"))
    .map((file) => path.basename(file, ".json"))
    .sort();
  t.deepEqual([...LANGUAGES].sort(), files);
  t.is(LANGUAGES[0], "en");
  t.true(LANGUAGES.length >= 13);
});

test("translations: valid ICU messages with the placeholders of the English text, no unknown keys", (t) => {
  const keys = textKeys();
  const en = readLocale("en");
  for (const language of LANGUAGES) {
    const locale = readLocale(language);
    for (const key of keysOf(locale)) {
      t.true(keys.includes(key), `${language}: unknown key ${key}`);
      const text = value(locale, key);
      t.is(typeof text, "string", `${language} ${key}`);
      t.true((text as string).trim().length > 0, `${language} ${key}`);
      t.deepEqual(
        placeholders(text as string, language),
        placeholders(value(en, key) as string, "en"),
        `${language} ${key}`
      );
    }
  }
});

test("the languages of the driver are complete", (t) => {
  // Crowdin may deliver a language with missing texts later, then the Remote shows English for those.
  // The languages translated so far must stay complete.
  const keys = textKeys();
  for (const language of ["en", "de", "fr", "it", "es", "pt", "nl", "da", "no", "sv", "fi", "pl", "hu"]) {
    const locale = readLocale(language);
    t.deepEqual(keysOf(locale).sort(), [...keys].sort(), language);
  }
});

test("every text is used", (t) => {
  const sources = fs
    .readdirSync("src")
    .filter((file) => file.endsWith(".ts"))
    .map((file) => fs.readFileSync(path.join("src", file), "utf-8"))
    .join("\n");
  for (const key of textKeys().filter((key) => !key.startsWith("driver."))) {
    t.true(sources.includes(`"${key}"`), key);
  }
});

test("i18all: every language with a translation, placeholders filled", (t) => {
  const text = i18all("setup.configuration.address", { address: "10.0.0.5:9330" });
  t.deepEqual(Object.keys(text), LANGUAGES);
  t.is(text.en, "Roon Core address: 10.0.0.5:9330");
  t.is(text.de, "Adresse des Roon Core: 10.0.0.5:9330");
});

test("i18all: an unknown key is returned as English text", (t) => {
  t.deepEqual(i18all("setup.does_not_exist"), { en: "setup.does_not_exist" });
});

test("all setup screen texts are translated into all languages", (t) => {
  for (const [name, text] of Object.entries(texts)) {
    if (typeof text === "function") {
      continue;
    }
    t.deepEqual(Object.keys(text), LANGUAGES, name);
  }
});

test("retry messages keep the paragraph structure and the highlighted Roon menu in all languages", (t) => {
  for (const message of [texts.ENABLE_EXTENSION_MESSAGE, texts.NOT_ENABLED_MESSAGE]) {
    const paragraphs = message.en!.split("\n\n").length;
    for (const [language, value] of Object.entries(message)) {
      t.is(value.split("\n\n").length, paragraphs, language);
      // two highlighted terms: the menu path and the button
      t.is(value.split("*").length, 5, language);
    }
  }
});

test("driver.json has the texts of the locale files", (t) => {
  t.notThrows(() => execFileSync("node", ["tools/i18n-driver-json.mjs", "--check"], { stdio: "pipe" }));
  const driverInfo = JSON.parse(fs.readFileSync("driver.json", "utf-8"));
  const languages = [...LANGUAGES].sort();
  t.deepEqual(Object.keys(driverInfo.description).sort(), languages);
  for (const setting of driverInfo.setup_data_schema.settings) {
    t.deepEqual(Object.keys(setting.label).sort(), languages, setting.id);
  }
});
