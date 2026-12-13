/**
 * Tests for the setup input screens.
 *
 * @copyright (c) 2026 by Unfolded Circle ApS.
 * @license Mozilla Public License Version 2.0, see LICENSE for more details.
 */

import test from "ava";
import {
  addressScreen,
  ConfigurationAction,
  configurationScreen,
  joinTexts,
  parseConfigurationAction,
  parseZonesScreenSettings,
  zonesScreen
} from "../src/setup-screens.js";
import { ACTION_CORE, CORE_MESSAGE, statusConnected } from "../src/setup-texts.js";
import type { ZoneCandidate } from "../src/zone-selection.js";
import type { Zone } from "node-roon-api";

type Field = { id: string; label: Record<string, string>; field: Record<string, Record<string, unknown>> };

test("statusConnected fills the Core name in all languages, joinTexts joins per language", (t) => {
  const text = statusConnected("Nucleus");
  t.is(text.en, "Connected to the Roon Core *Nucleus*.");
  t.is(Object.keys(text).length, 13);
  t.false(Object.values(text).some((value) => value.includes("{core}")));
  t.true(Object.values(text).every((value) => value.includes("*Nucleus*")));
  // a name with ICU syntax is a value, not part of the message
  t.is(statusConnected("{a} 'b' #").en, "Connected to the Roon Core *{a} 'b' #*.");
  t.deepEqual(
    joinTexts([
      { en: "a", de: "b" },
      { en: "c", de: "d" }
    ]),
    { en: "a\n\nc", de: "b\n\nd" }
  );
});

test("configurationScreen: status with Core name and address, all actions", (t) => {
  const settings = configurationScreen("Nucleus", "10.0.0.5:9330") as Field[];
  const status = settings[0]!.field.label!.value as Record<string, string>;
  t.is(status.en, "Connected to the Roon Core *Nucleus*.\n\nRoon Core address: 10.0.0.5:9330");
  t.truthy(status.hu);
  const dropdown = settings[1]!.field.dropdown!;
  t.is(dropdown.value, ConfigurationAction.Zones);
  t.deepEqual(
    (dropdown.items as { id: string }[]).map((item) => item.id),
    ["zones", "core", "reset", "delete"]
  );

  const notConnected = configurationScreen(undefined, undefined) as Field[];
  t.is((notConnected[0]!.field.label!.value as Record<string, string>).en, "Not connected to a Roon Core.");
});

test("addressScreen: shows the address and the error of an invalid one", (t) => {
  let settings = addressScreen(ACTION_CORE, CORE_MESSAGE, "10.0.0.5:9330", false) as Field[];
  t.deepEqual(
    settings.map((s) => s.id),
    ["info", "address"]
  );
  t.is(settings[1]!.field.text!.value, "10.0.0.5:9330");
  settings = addressScreen(ACTION_CORE, CORE_MESSAGE, "x!", true) as Field[];
  t.deepEqual(
    settings.map((s) => s.id),
    ["info", "invalid", "address"]
  );
});

test("zonesScreen: a checkbox per zone, then the settings", (t) => {
  const candidate = (id: string, name: string, online: boolean, selected: boolean): ZoneCandidate => ({
    id,
    name,
    online,
    selected,
    record: {} as Zone
  });
  const settings = zonesScreen(
    [candidate("a", "Kitchen", true, true), candidate("b", "Office", false, false)],
    3,
    true
  ) as Field[];
  t.deepEqual(
    settings.map((s) => s.id),
    ["info", "zone_a", "zone_b", "settings", "volume_step", "group_volume"]
  );
  t.is(settings[2]!.label.en, "Office (offline)");
  t.false(settings[2]!.field.checkbox!.value as boolean);
  t.is(settings[4]!.field.number!.value, 3);
  t.is(settings[5]!.field.checkbox!.value, true);

  const empty = zonesScreen([], 0, false) as Field[];
  t.regex((empty[0]!.field.label!.value as Record<string, string>).en!, /No Roon zones found/);
});

test("parseZonesScreenSettings and parseConfigurationAction: values as sent by the Remote", (t) => {
  t.deepEqual(parseZonesScreenSettings({ volume_step: "5", group_volume: "true" }), {
    volumeStep: 5,
    groupVolume: true
  });
  t.deepEqual(parseZonesScreenSettings({ volume_step: "99", group_volume: "x" }), {
    volumeStep: undefined,
    groupVolume: undefined
  });
  t.deepEqual(parseZonesScreenSettings(undefined), { volumeStep: undefined, groupVolume: undefined });
  t.is(parseConfigurationAction({ action: "reset" }), ConfigurationAction.Reset);
  t.is(parseConfigurationAction({ action: "other" }), undefined);
  t.is(parseConfigurationAction(undefined), undefined);
});
