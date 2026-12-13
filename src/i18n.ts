/**
 * Translations of the texts shown to the user, loaded from `src/locales/<language>.json`.
 *
 * The texts are ICU MessageFormat, as in the web configurator: a placeholder is written as `{name}`. The locale files
 * are maintained with Crowdin, English is the source language.
 *
 * The Integration API sends a text in all languages at once and the Remote picks the language of the user, with
 * English as the fallback. {@link i18all} returns this object.
 *
 * @copyright (c) 2026 by Unfolded Circle ApS.
 * @license Mozilla Public License Version 2.0, see LICENSE for more details.
 */

import fs from "fs";
import i18next, { type Resource } from "i18next";
import ICU from "i18next-icu";
import path from "path";
import { fileURLToPath } from "url";
import log from "./loggers.js";

/** A text in all languages of the driver. English is the fallback of the Remote. */
export type LanguageText = { [language: string]: string };

/** The source language: every key exists in it. */
export const DEFAULT_LANGUAGE = "en";

/**
 * The directory with the locale files, next to the compiled driver: `npm run build` copies `src/locales` to
 * `dist/src/locales`, which is `bin/locales` in the installation archive.
 */
function localesDirectory(): string | undefined {
  const dir = fileURLToPath(new URL("locales", import.meta.url));
  return fs.existsSync(path.join(dir, `${DEFAULT_LANGUAGE}.json`)) ? dir : undefined;
}

/**
 * Loads all locale files, named by the language code as used in the Integration API, e.g. `de.json`.
 * A missing or invalid file is logged: the setup then shows the text keys, but the driver keeps working.
 */
function loadLocales(): Record<string, object> {
  const dir = localesDirectory();
  if (!dir) {
    log.error(
      "Locale files not found in %s, setup texts are not available",
      fileURLToPath(new URL("locales", import.meta.url))
    );
    return {};
  }
  const locales: Record<string, object> = {};
  for (const file of fs.readdirSync(dir).filter((f) => f.endsWith(".json"))) {
    try {
      locales[path.basename(file, ".json")] = JSON.parse(fs.readFileSync(path.join(dir, file), "utf-8"));
    } catch (e) {
      log.error("Invalid locale file %s: %s", file, e);
    }
  }
  return locales;
}

/** Translations per language code. */
const locales = loadLocales();

/** The language codes with a locale file: English first, then sorted. */
export const LANGUAGES = [
  DEFAULT_LANGUAGE,
  ...Object.keys(locales)
    .filter((lng) => lng !== DEFAULT_LANGUAGE)
    .sort()
];

const i18n = i18next.createInstance();
i18n
  .use(
    new ICU({
      // Intl needs "pt-BR", not "pt_BR"
      parseLngForICU: (lng: string) => lng.replace(/_/g, "-"),
      // an unformatted text is better than none, but it must not go unnoticed
      parseErrorHandler: (err: Error, key: string, res: string) => {
        log.error("Invalid translation %s: %s", key, err.message);
        return res;
      }
    })
  )
  .init({
    initAsync: false,
    lng: DEFAULT_LANGUAGE,
    fallbackLng: false,
    supportedLngs: LANGUAGES,
    // the language codes are used as they are, e.g. `no`, not reduced or mapped
    load: "currentOnly",
    resources: Object.fromEntries(
      Object.entries(locales).map(([lng, translation]) => [lng, { translation }])
    ) as Resource,
    returnNull: false,
    returnEmptyString: false
  });

/**
 * Returns a text in every language which has a translation for it. A language without a translation is left out, the
 * Remote shows the English text instead. A key which doesn't exist in English is returned as English text and logged.
 *
 * @param key The key of the text, e.g. `setup.zones.title`.
 * @param values The values of the placeholders.
 */
export function i18all(key: string, values?: Record<string, string | number>): LanguageText {
  const text: LanguageText = {};
  for (const lng of LANGUAGES) {
    if (i18n.exists(key, { lng })) {
      text[lng] = i18n.t(key, { ...values, lng });
    }
  }
  if (text[DEFAULT_LANGUAGE] === undefined) {
    log.error("Missing text: %s", key);
    return { [DEFAULT_LANGUAGE]: key };
  }
  return text;
}

/** All keys of the English source texts, e.g. `setup.zones.title`. */
export function textKeys(): string[] {
  const keys: string[] = [];
  const collect = (node: object, prefix: string) => {
    for (const [name, value] of Object.entries(node)) {
      if (typeof value === "object" && value !== null) {
        collect(value, `${prefix}${name}.`);
      } else {
        keys.push(`${prefix}${name}`);
      }
    }
  };
  collect(locales[DEFAULT_LANGUAGE] ?? {}, "");
  return keys;
}
