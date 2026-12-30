# Roon integration for Remote Two/3 Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## Unreleased

_Changes in the next release_

---

## 0.9.0 - 2026-12-30

### Added

- Speaker groups: media-player entities can be grouped and ungrouped, with a volume and mute control for the group. Requires a Remote firmware with support for speaker groups ([#169](https://github.com/unfoldedcircle/integration-roon/pull/169)).
- Playback transfer: a media-player entity can take over the playback of another one. Requires a Remote firmware with support for it ([#169](https://github.com/unfoldedcircle/integration-roon/pull/169)).

### Changed

- Volume: 0 to 100 % is now the range between the volume limits set in Roon. For zones with a limit, a volume set in an activity might have to be adjusted ([#170](https://github.com/unfoldedcircle/integration-roon/issues/170), [#174](https://github.com/unfoldedcircle/integration-roon/pull/174)).
- Update dependencies and GitHub Actions.

### Fixed

- Volume: the slider could exceed the volume limits set in Roon, and send values the device doesn't support ([#170](https://github.com/unfoldedcircle/integration-roon/issues/170), [#174](https://github.com/unfoldedcircle/integration-roon/pull/174)).
- Volume: the shown volume jumped back to the comfort limit of Roon while setting a higher volume ([#171](https://github.com/unfoldedcircle/integration-roon/issues/171), [#174](https://github.com/unfoldedcircle/integration-roon/pull/174)).
- Volume: a volume control which is added, removed or changed in Roon after the setup is now shown correctly ([#173](https://github.com/unfoldedcircle/integration-roon/issues/173), [#175](https://github.com/unfoldedcircle/integration-roon/pull/175)).
- Volume commands for an output without a volume control are ignored instead of returning an error, e.g. in the sequence of an activity ([#175](https://github.com/unfoldedcircle/integration-roon/pull/175)).
- Volume buttons which change all outputs of a grouped zone: the shown volume of all entities in the group follows right away ([#176](https://github.com/unfoldedcircle/integration-roon/pull/176)).
- The toggle command switches off a device which is on, but not playing, if Roon can switch it on and off ([#172](https://github.com/unfoldedcircle/integration-roon/issues/172), [#177](https://github.com/unfoldedcircle/integration-roon/pull/177)).
- Devices controlled by another Roon extension: power on and toggle no longer return an error if the device was switched on ([#184](https://github.com/unfoldedcircle/integration-roon/pull/184)).
- The mute toggle command can unmute devices which only support volume up and down ([#184](https://github.com/unfoldedcircle/integration-roon/pull/184)).
- Live radio: the title and artist of the song are shown in the right fields, and the station as album ([#182](https://github.com/unfoldedcircle/integration-roon/pull/182)).
- Media browsing: items of a long list could no longer be opened or played ("Bad request") after the next page was loaded. Contributed by @ricohageman, thanks! ([#149](https://github.com/unfoldedcircle/integration-roon/pull/149)).
- Media browsing: another live radio station can be played from the same list, without opening the list again ([#150](https://github.com/unfoldedcircle/integration-roon/issues/150), [#156](https://github.com/unfoldedcircle/integration-roon/pull/156)).
- Media browsing: tags can be played ([#155](https://github.com/unfoldedcircle/integration-roon/issues/155), [#157](https://github.com/unfoldedcircle/integration-roon/pull/157)).
- Media browsing: items stay usable after a reconnect to the Roon Core, e.g. after standby. After a restart of the Roon Core, playing an old item returns an error instead of doing nothing ([#151](https://github.com/unfoldedcircle/integration-roon/issues/151), [#159](https://github.com/unfoldedcircle/integration-roon/pull/159)).
- Media browsing: using one media-player entity no longer closes the lists shown for another entity ([#152](https://github.com/unfoldedcircle/integration-roon/issues/152), [#160](https://github.com/unfoldedcircle/integration-roon/pull/160)).
- Media browsing: smart playlists, which the Roon API doesn't support, no longer show a playable item "Not Found" ([#154](https://github.com/unfoldedcircle/integration-roon/issues/154), [#163](https://github.com/unfoldedcircle/integration-roon/pull/163)).
- Media browsing: albums, artists and tracks with the same title as an entry of Roon are shown, e.g. "Queue" or "Settings" ([#179](https://github.com/unfoldedcircle/integration-roon/pull/179)).
- Media browsing: another item could be played if Roon returned a message instead of playing the selected one ([#178](https://github.com/unfoldedcircle/integration-roon/pull/178)).
- Media browsing: a long play queue is loaded faster ([#183](https://github.com/unfoldedcircle/integration-roon/pull/183)).
- Media search: items of the first page stay usable after loading the next page ([#153](https://github.com/unfoldedcircle/integration-roon/issues/153), [#162](https://github.com/unfoldedcircle/integration-roon/pull/162)).
- "Play next" and "Add to queue" no longer play the item immediately. They return an error where Roon doesn't offer them: artists, composers, genres and tags ([#166](https://github.com/unfoldedcircle/integration-roon/issues/166), [#167](https://github.com/unfoldedcircle/integration-roon/pull/167)).

## 0.8.0 - 2026-12-16

### Added

- Roon zone grouping: a media-player entity follows its Roon output when it is grouped or ungrouped, instead of becoming unavailable. Grouped entities show the group's playback state and control the group ([#92](https://github.com/unfoldedcircle/integration-roon/pull/92)).
- One entity per Roon output. The additional outputs of an already grouped zone get their own entity, existing entity IDs are kept ([#137](https://github.com/unfoldedcircle/integration-roon/pull/137)).
- Zone selection in the setup. Only selected outputs get an entity, new Roon outputs are offered as available entities without running the setup again ([#137](https://github.com/unfoldedcircle/integration-roon/pull/137)).
- Setup actions when running the setup again: select zones and settings, connect to another Roon Core, reset or delete the configuration. The first screen shows the connection status ([#139](https://github.com/unfoldedcircle/integration-roon/pull/139)).
- Roon Core address in the setup for networks where the Core isn't found automatically, e.g. another subnet or VLAN ([#139](https://github.com/unfoldedcircle/integration-roon/pull/139)).
- Play queue in the media browser with play from here ([#138](https://github.com/unfoldedcircle/integration-roon/pull/138)).
- Search can be limited to media classes: artist, album, track, composer and playlist.
- Discrete `mute` and `unmute` commands.
- Simple commands for activity sequences and button mappings: `PLAY`, `PAUSE`, `ROON_RADIO_ON`, `ROON_RADIO_OFF`, `PAUSE_ALL`, `MUTE_ALL`, `UNMUTE_ALL`.
- Setup options "Volume step per key press" and "Volume up / down and mute change all outputs of a grouped zone" (off by default).

### Changed

- Setup skips the "enable the extension in Roon" screen if already paired, and tells why pairing failed: extension not enabled or no Roon Core found. Pairing can be retried without restarting the setup ([#39](https://github.com/unfoldedcircle/integration-roon/issues/39), [#139](https://github.com/unfoldedcircle/integration-roon/pull/139)).
- Volume up / down changes the volume by one unit, so outputs with a finer step, e.g. 0.1 dB, no longer need 10 key presses for 1 dB ([feature-and-bug-tracker#769](https://github.com/unfoldedcircle/feature-and-bug-tracker/issues/769)).
- Live radio stations are reported as media type `radio` without a media position ([#45](https://github.com/unfoldedcircle/integration-roon/issues/45)).
- Faster playback and browsing in large libraries, and less frequent media position updates during playback.
- The connection state to the Roon Core is reported to the Remote.
- Texts moved to locale files per language, translated with Crowdin ([#52](https://github.com/unfoldedcircle/integration-roon/issues/52), [#140](https://github.com/unfoldedcircle/integration-roon/pull/140)).

### Fixed

- Running the setup again keeps offline zones, and reconfiguring keeps the existing configuration until the new setup succeeded. Setup waits longer for the Roon pairing ([#118](https://github.com/unfoldedcircle/integration-roon/pull/118)).
- A corrupt configuration file or a failed zone retrieval no longer prevents the driver from starting or deletes the zone configuration.
- Driver stays running on unhandled errors, invalid `media_id` values and invalid `seek`, `repeat` and `play_media` parameters.
- Concurrent browse, search and play requests no longer mix up results or play the wrong item.
- Media IDs and browsing: titles containing `/`, `"` or `\`, root navigation and header items, empty lists, and playing an album from a search result or a live radio station by path.
- Media search pagination and empty results.
- Losing a Roon Core other than the paired one no longer makes all entities unavailable; the paired Roon Core is restored after a restart and discovery works on more network setups.
- Roon commands no longer hang if the connection is broken, volume, mute, on and off use the current output, and on / off no longer report success without doing anything.
- Faster volume control ([#23](https://github.com/unfoldedcircle/integration-roon/issues/23)).
- Entity attributes are updated in one event per zone change, artwork is cleared when nothing is playing, and unavailable Roon zones are set to unavailable.
- `play_pause` uses Roon's toggle instead of a possibly outdated entity state.

## 0.7.0 - 2026-12-08

### Fixed

- Media subtitle in media browsing and truncate string fields ([#113](https://github.com/unfoldedcircle/integration-roon/pull/113)).

### Changed

- Update dependencies and GitHub Actions.

## 0.6.3 - 2026-11-06

### Fixed

- Update Roon API for suspend recovery ([#100](https://github.com/unfoldedcircle/integration-roon/pull/100), [feature-and-bug-tracker#831](https://github.com/unfoldedcircle/feature-and-bug-tracker/issues/831)).

### Changed

- Update dependencies and GitHub Actions.

## 0.6.2 - 2026-10-30

### Fixed

- Media browsing no longer fails a whole page with an error when Roon returns an item with an empty title, e.g. an album
  without an album tag. Such items are shown as "Untitled". Contributed by @brucejcooper, thanks! ([#93](https://github.com/unfoldedcircle/integration-roon/pull/93)).
- With stable ids, untitled items are no longer browsable or playable: their path-based id is built from the title and
  would resolve to the parent list instead of the item. Contributed by @brucejcooper, thanks! ([#93](https://github.com/unfoldedcircle/integration-roon/pull/93)).

### Changed

- Update dependencies and GitHub Actions.

## 0.6.1 - 2026-07-01

### Changed

- Set default logging if the DEBUG environment variable is not set.
- Update dependencies.
- Update Node.js runtime to 22.22
- Add GitHub dependabot configuration for npm.
- Update GitHub actions.

## 0.6.0 - 2026-04-08

### Fixed

- Volume reporting for dB scales ([#71](https://github.com/unfoldedcircle/integration-roon/pull/71), [feature-and-bug-tracker#769](https://github.com/unfoldedcircle/feature-and-bug-tracker/issues/769)).
- Error handling in RoonMediaPlayer.command handler, preventing an integration restart if volume output is not available ([#70](https://github.com/unfoldedcircle/integration-roon/pull/70)).

### Added

- Support power commands, standby detection, and stop command ([#68](https://github.com/unfoldedcircle/integration-roon/pull/68)).
- Set the stable_id_support option in the media-player entity ([#69](https://github.com/unfoldedcircle/integration-roon/pull/69)).

### Changed

- Map Roon's `stopped` state to `standby` ([#68](https://github.com/unfoldedcircle/integration-roon/pull/68)).
- Use a fixed volume step size of 1 for `relative_step` instead of the reported `step` value ([#71](https://github.com/unfoldedcircle/integration-roon/pull/71), [feature-and-bug-tracker#769](https://github.com/unfoldedcircle/feature-and-bug-tracker/issues/769)).
- Return an empty search result if stable IDs are requested ([#69](https://github.com/unfoldedcircle/integration-roon/pull/69)).
- Enhanced logging for entity commands and Roon volume changes ([#70](https://github.com/unfoldedcircle/integration-roon/pull/70)).
- Extracted volume logic and added unit tests ([#71](https://github.com/unfoldedcircle/integration-roon/pull/71)).
- Update dependencies.

## 0.5.1 - 2026-03-19

### Fixed

- Correctly return the total number of browse results.

## 0.5.0 - 2026-03-18

### Added

- Support media browsing, searching, and playback of media from Roon ([#65](https://github.com/unfoldedcircle/integration-roon/pull/65)).

### Fixed

- Volume control for different volume types ([#66](https://github.com/unfoldedcircle/integration-roon/pull/66)).

### Changed

- Use new integration-library version 0.4.1.
- Move media-player command handler to RoonMediaPlayer class.
- Replace WebSocket image retrieval with http url endpoint.
- Update dependencies and GitHub actions ([#63](https://github.com/unfoldedcircle/integration-roon/pull/63), [#64](https://github.com/unfoldedcircle/integration-roon/pull/64)).

## 0.4.1 - 2025-05-14

### Fixed

- Remove unsupported OnOff feature. This triggered errors in the user interface when sending unsupported commands ([#60](https://github.com/unfoldedcircle/integration-roon/pull/60)).

## 0.4.0 - 2025-01-10

### Added

- Shuffle and repeat ([#28](https://github.com/unfoldedcircle/integration-roon/issues/28)).

### Fixed

- Much faster reconnection to Roon core after waking up from standby ([#59](https://github.com/unfoldedcircle/integration-roon/pull/59)).
- Sporadic runtime crashes in RoonApi library ([#19](https://github.com/unfoldedcircle/integration-roon/issues/19)).

## 0.3.1 - 2024-12-28

### Breaking Changes

- Setup flow must be run on the Remote to make sure the Roon zone configuration is properly stored.
  - Already configured entities can be left as is, they will work as long as the Roon zone is still available.
  - Roon zone configuration is now locally stored at the time of setup. New zones won't automatically create a new media-player entity ([#57](https://github.com/unfoldedcircle/integration-roon/pull/57)).

### Fixed

- Handle Roon core pairing / unpairing and zone added / removed events to set media-player entity state ([#57](https://github.com/unfoldedcircle/integration-roon/pull/57)).

### Changed

- Setup instructions at the start of the integration setup flow.
- Use debug module for logging ([#53](https://github.com/unfoldedcircle/integration-roon/issues/53)).

## 0.3.0 - 2024-12-19

### Added

- Creating a custom integration archive during build. This simplifies installing a custom version on the Remote.
- Automated linting checks.

### Fixed

- Integration should no longer loose authentication token when restarted.

### Changed

- Open Source release 🎉
- Major rework of the integration driver:
  - Converted project to TypeScript.
  - Using our new TypeScript integration-library.
- Storing Roon zone information locally for improved entity handling.
- Unique Roon extension name including the hostname where the integration is running.  
  This makes it much simpler to identify which device registers an extension, especially with multiple Remotes or as a developer running the integration on a computer.
