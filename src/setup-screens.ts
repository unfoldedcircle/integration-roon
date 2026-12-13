/**
 * Input screens of the setup flow, and parsing of the entered values.
 *
 * @copyright (c) 2026 by Unfolded Circle ApS.
 * @license Mozilla Public License Version 2.0, see LICENSE for more details.
 */

import { parseBoolean, parseVolumeStep, VOLUME_STEP_AUTO, VOLUME_STEP_MAX } from "./settings.js";
import {
  ACTION_CORE,
  ACTION_DELETE,
  ACTION_LABEL,
  ACTION_RESET,
  ACTION_ZONES,
  ADDRESS_INVALID,
  ADDRESS_LABEL,
  GROUP_VOLUME_LABEL,
  type LanguageText,
  NO_ZONES_MESSAGE,
  SELECT_ZONES_LABEL,
  SELECT_ZONES_MESSAGE,
  SETTINGS_LABEL,
  STATUS_ADDRESS,
  STATUS_CONNECTED,
  STATUS_LABEL,
  STATUS_NOT_CONNECTED,
  VOLUME_STEP_LABEL,
  ZONE_OFFLINE_SUFFIX
} from "./setup-texts.js";
import { selectionFieldId, type ZoneCandidate } from "./zone-selection.js";

/** A setting of a setup input screen, as defined by the Integration API. */
export type SetupSetting = { [key: string]: object | string };

/** IDs of the input fields. */
export const FIELD_ACTION = "action";
export const FIELD_ADDRESS = "address";
export const FIELD_VOLUME_STEP = "volume_step";
export const FIELD_GROUP_VOLUME = "group_volume";

/** The actions of the configuration screen, shown when the user reconfigures the integration. */
export enum ConfigurationAction {
  /** Select the zones and change the settings. */
  Zones = "zones",
  /** Forget the paired Roon Core and pair with another one, optionally at a manually entered address. */
  Core = "core",
  /** Start over with all current zones and the default settings. The Roon pairing is kept. */
  Reset = "reset",
  /** Delete zones, settings and the Roon pairing. */
  Delete = "delete"
}

/** Replace a `{name}` placeholder in all languages of a text. */
export function fillText(text: LanguageText, name: string, value: string): LanguageText {
  return Object.fromEntries(Object.entries(text).map(([lang, t]) => [lang, t.replaceAll(`{${name}}`, value)]));
}

/** Join texts per language, e.g. paragraphs. */
export function joinTexts(texts: LanguageText[], separator = "\n\n"): LanguageText {
  const languages = Object.keys(texts[0] ?? {});
  return Object.fromEntries(
    languages.map((lang) => [lang, texts.map((t) => t[lang] ?? t.en ?? "").join(separator)])
  ) as LanguageText;
}

function withSuffix(name: string, suffix: LanguageText): LanguageText {
  return Object.fromEntries(Object.entries(suffix).map(([lang, text]) => [lang, `${name} ${text}`]));
}

/** A read-only text, shown as a paragraph. */
export function textSetting(id: string, label: LanguageText, text: LanguageText): SetupSetting {
  return { id, label, field: { label: { value: text } } };
}

/**
 * The configuration screen of a reconfiguration: the connection status and the action to perform.
 *
 * @param coreName The name of the paired Roon Core, undefined if not paired.
 * @param address The manually entered Core address, undefined for automatic discovery.
 */
export function configurationScreen(coreName: string | undefined, address: string | undefined): SetupSetting[] {
  const status = [coreName ? fillText(STATUS_CONNECTED, "core", coreName) : STATUS_NOT_CONNECTED];
  if (address) {
    status.push(fillText(STATUS_ADDRESS, "address", address));
  }
  const action = (id: ConfigurationAction, label: LanguageText) => ({ id, label });
  return [
    textSetting("status", STATUS_LABEL, joinTexts(status)),
    {
      id: FIELD_ACTION,
      label: ACTION_LABEL,
      field: {
        dropdown: {
          value: ConfigurationAction.Zones,
          items: [
            action(ConfigurationAction.Zones, ACTION_ZONES),
            action(ConfigurationAction.Core, ACTION_CORE),
            action(ConfigurationAction.Reset, ACTION_RESET),
            action(ConfigurationAction.Delete, ACTION_DELETE)
          ]
        }
      }
    }
  ];
}

/**
 * A screen with an explanation and a field for the Roon Core address.
 *
 * @param label The label of the explanation.
 * @param message The explanation.
 * @param address The address shown in the field.
 * @param invalid Show that the entered address is not valid.
 */
export function addressScreen(
  label: LanguageText,
  message: LanguageText,
  address: string,
  invalid: boolean
): SetupSetting[] {
  const settings = [textSetting("info", label, message)];
  if (invalid) {
    settings.push(textSetting("invalid", ADDRESS_LABEL, ADDRESS_INVALID));
  }
  settings.push({ id: FIELD_ADDRESS, label: ADDRESS_LABEL, field: { text: { value: address } } });
  return settings;
}

/**
 * The zones screen: a checkbox per zone, followed by the settings.
 *
 * @param candidates The zones to choose from.
 * @param volumeStep The volume step setting to show.
 * @param groupVolume The group volume setting to show.
 */
export function zonesScreen(candidates: ZoneCandidate[], volumeStep: number, groupVolume: boolean): SetupSetting[] {
  const settings: SetupSetting[] = [
    textSetting("info", SELECT_ZONES_LABEL, candidates.length > 0 ? SELECT_ZONES_MESSAGE : NO_ZONES_MESSAGE)
  ];
  for (const candidate of candidates) {
    settings.push({
      id: selectionFieldId(candidate.id),
      label: candidate.online ? { en: candidate.name } : withSuffix(candidate.name, ZONE_OFFLINE_SUFFIX),
      field: { checkbox: { value: candidate.selected } }
    });
  }
  settings.push(
    { id: "settings", label: SETTINGS_LABEL, field: { label: { value: { en: "" } } } },
    {
      id: FIELD_VOLUME_STEP,
      label: VOLUME_STEP_LABEL,
      field: { number: { value: volumeStep, min: VOLUME_STEP_AUTO, max: VOLUME_STEP_MAX, steps: 1, decimals: 0 } }
    },
    { id: FIELD_GROUP_VOLUME, label: GROUP_VOLUME_LABEL, field: { checkbox: { value: groupVolume } } }
  );
  return settings;
}

/** The settings entered on the zones screen. Missing or invalid values are undefined: they keep the stored value. */
export function parseZonesScreenSettings(values: Record<string, unknown> | undefined): {
  volumeStep?: number;
  groupVolume?: boolean;
} {
  return {
    volumeStep: parseVolumeStep(values?.[FIELD_VOLUME_STEP]),
    groupVolume: parseBoolean(values?.[FIELD_GROUP_VOLUME])
  };
}

/** The action selected on the configuration screen, undefined if it is not valid. */
export function parseConfigurationAction(values: Record<string, unknown> | undefined): ConfigurationAction | undefined {
  const action = values?.[FIELD_ACTION];
  return Object.values(ConfigurationAction).find((a) => a === action);
}
