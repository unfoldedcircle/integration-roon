/**
 * Tests for the setup texts: every text is available in all languages of the driver metadata.
 *
 * @copyright (c) 2026 by Unfolded Circle ApS.
 * @license Mozilla Public License Version 2.0, see LICENSE for more details.
 */

import test from "ava";
import fs from "fs";
import * as texts from "../src/setup-texts.js";

const driverInfo = JSON.parse(fs.readFileSync("driver.json", "utf-8"));
const languages = Object.keys(driverInfo.description).sort();

test("all setup screen texts are translated into the languages of the driver metadata", (t) => {
  t.true(languages.length >= 13);
  for (const [name, text] of Object.entries(texts)) {
    t.deepEqual(Object.keys(text).sort(), languages, name);
    for (const [language, value] of Object.entries(text)) {
      t.true(value.trim().length > 0, `${name} ${language}`);
    }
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

test("all setup fields of the driver metadata are translated", (t) => {
  t.deepEqual(Object.keys(driverInfo.setup_data_schema.title).sort(), languages);
  for (const setting of driverInfo.setup_data_schema.settings) {
    t.deepEqual(Object.keys(setting.label).sort(), languages, setting.id);
  }
});
