/**
 * Texts of the setup flow screens. The translations are in `src/locales`, see `i18n.ts`.
 *
 * @copyright (c) 2026 by Unfolded Circle ApS.
 * @license Mozilla Public License Version 2.0, see LICENSE for more details.
 */

import { i18all, type LanguageText } from "./i18n.js";

export type { LanguageText } from "./i18n.js";

/** Confirmation screen: the user has to enable the extension in Roon. */
export const ENABLE_EXTENSION_TITLE = i18all("setup.enable_extension.title");
export const ENABLE_EXTENSION_MESSAGE = i18all("setup.enable_extension.message");

/** Retry screen: a Roon Core answered, but the extension isn't enabled. */
export const NOT_ENABLED_TITLE = i18all("setup.not_enabled.title");
export const NOT_ENABLED_MESSAGE = i18all("setup.not_enabled.message");

/** Retry screen: no Roon Core answered the discovery. */
export const CORE_NOT_FOUND_TITLE = i18all("setup.core_not_found.title");
export const CORE_NOT_FOUND_MESSAGE = i18all("setup.core_not_found.message");
/** Retry screen if no Roon Core was found: hint for the address field. */
export const CORE_NOT_FOUND_ADDRESS_HINT = i18all("setup.core_not_found.address_hint");

/** Configuration screen of a reconfiguration: title. */
export const CONFIGURATION_TITLE = i18all("setup.configuration.title");
/** Configuration screen: label of the connection status. */
export const STATUS_LABEL = i18all("setup.configuration.status_label");
/** Configuration screen: not paired with a Roon Core. */
export const STATUS_NOT_CONNECTED = i18all("setup.configuration.not_connected");

/** Configuration screen: paired with the Roon Core `core`. */
export function statusConnected(core: string): LanguageText {
  return i18all("setup.configuration.connected", { core });
}

/** Configuration screen: the manually entered Core address. */
export function statusAddress(address: string): LanguageText {
  return i18all("setup.configuration.address", { address });
}

/** Configuration screen: label of the action dropdown. */
export const ACTION_LABEL = i18all("setup.configuration.action");
/** Action: select the zones and change the settings. */
export const ACTION_ZONES = i18all("setup.configuration.action_zones");
/** Action: forget the paired Roon Core and pair with another one. Also the title of its screen. */
export const ACTION_CORE = i18all("setup.configuration.action_core");
/** Action: start over with all current zones and the default settings. The Roon pairing is kept. */
export const ACTION_RESET = i18all("setup.configuration.action_reset");
/** Action: delete zones, settings and the Roon pairing. */
export const ACTION_DELETE = i18all("setup.configuration.action_delete");

/** Screen of the action to connect to another Roon Core. */
export const CORE_MESSAGE = i18all("setup.core.message");

/** Text field for a manually entered Roon Core address. */
export const ADDRESS_LABEL = i18all("setup.address.label");
/** The entered Roon Core address is not valid. */
export const ADDRESS_INVALID = i18all("setup.address.invalid");

/** Zone selection screen. */
export const SELECT_ZONES_TITLE = i18all("setup.zones.title");
export const SELECT_ZONES_LABEL = i18all("setup.zones.label");
export const SELECT_ZONES_MESSAGE = i18all("setup.zones.message");
/** Zones screen: no Roon zone exists. */
export const NO_ZONES_MESSAGE = i18all("setup.zones.no_zones");
/** Suffix of the name of a configured zone which is currently not available in Roon. */
export const ZONE_OFFLINE_SUFFIX = i18all("setup.zones.offline_suffix");
/** Zones screen: label of the settings section. */
export const SETTINGS_LABEL = i18all("setup.zones.settings_label");
/** Setting on the zones screen: number of device volume steps per volume up / down command. */
export const VOLUME_STEP_LABEL = i18all("setup.zones.volume_step");
/** Setting on the zones screen: volume up / down and mute change all outputs of a grouped zone. */
export const GROUP_VOLUME_LABEL = i18all("setup.zones.group_volume");

/** Confirmation screen of the action to delete all configuration data. */
export const DELETE_TITLE = i18all("setup.delete.title");
export const DELETE_MESSAGE = i18all("setup.delete.message");
