# Roon integration for Remote Two/3 Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## Unreleased

_Changes in the next release_

### Added

- Support for Roon zone grouping: a media-player entity follows its Roon output when the output is grouped with other outputs or ungrouped again, instead of becoming unavailable. Grouped entities show the playback state of the group and control the group; volume, mute and power state stay per output. Based on [#92](https://github.com/unfoldedcircle/integration-roon/pull/92).
- Discrete `mute` and `unmute` commands, in addition to `mute_toggle`.
- Simple commands for activity sequences and button mappings: `PLAY`, `PAUSE`, `ROON_RADIO_ON`, `ROON_RADIO_OFF`, `PAUSE_ALL`, `MUTE_ALL`, `UNMUTE_ALL`.
- Search can be limited to media classes with the `media_classes` search filter: artist, album, track, composer and playlist. The supported classes are announced in the `search_media_classes` attribute.
- Play queue in the media browser: the first entry "Queue" lists the upcoming tracks of the zone, selecting a track continues playback from there. The queue is read-only.
- Zone selection in the setup: all outputs of the Roon Core are listed and only the selected ones get a media-player entity. An output which is not selected is not offered again until it is selected in a later setup.
- New Roon outputs are offered as available entities without running the setup again, e.g. a new endpoint or one that was switched off during setup. They are stored when they are added on the Remote. Requires a Remote firmware supporting the `entity_available` event; otherwise they show up the next time the available entities are loaded.
- One entity per Roon output: the additional outputs of a zone which was grouped at setup time get their own entity. New entities use the ID of their Roon output; existing entities keep their ID.
- Setup actions when the setup is run again: select zones and settings, connect to another Roon Core, reset zones and settings (selects all zones, keeps the Roon pairing and entity IDs), and delete all configuration data. The first screen shows the connection status.
- Roon Core address for networks where the Core isn't found automatically, e.g. another subnet or VLAN: entered when the setup reports that no Roon Core was found, or with "Connect to another Roon Core". Stored as `core_address` in `roon_settings.json`; the driver then connects directly and reconnects after a connection loss.

### Changed

- Setup skips the "enable the extension in Roon" screen if the integration is already paired with a Roon Core. If the Roon Core of an earlier pairing can't be reached, setup asks for its address instead. The volume step and group volume settings moved from the first setup screen to the zones screen.
- Volume up / down changes the volume by one unit (1 dB or 1 on a number scale) and at least by one device step. Outputs with a finer volume step, e.g. 0.1 dB, no longer need 10 key presses for 1 dB ([feature-and-bug-tracker#769](https://github.com/unfoldedcircle/feature-and-bug-tracker/issues/769)). Outputs with a volume step of 1 or more are not affected.
- New setup option "Volume up / down and mute change all outputs of a grouped zone", off by default. When enabled, volume up / down changes all outputs of a grouped zone, each by its own step size, and mute / unmute applies to all of them, like the volume keyboard shortcuts in the Roon apps. The volume slider and the shown volume stay per output. When disabled, volume and mute only change the output of the entity, as before.
- New setup option "Volume step per key press": number of device volume steps per volume up / down command. The default 0 selects the step automatically.
- Live radio stations are reported with media type `radio`, music with `music` ([#45](https://github.com/unfoldedcircle/integration-roon/issues/45)). A live stream no longer reports a media position: Roon only provides the time since playback started, which was shown without a duration. Seeking in a live stream returns a bad request error instead of a server error.
- Faster playback and browsing of path-based media IDs in large libraries: lists are searched in pages of 1000 items and the position of a path element is remembered for the next time.
- The media position is sent with its timestamp (`media_position_updated_at`) when playback starts or stops, another item is played or the position jumps, and every 10 seconds during playback, instead of every second. The Remote counts the position itself in between.
- Setup tells the user why the Roon Core could not be paired: the extension is not enabled in Roon, or no Roon Core was found on the network. The user can try again up to two times without restarting the setup, then setup fails with an authorization or not-found error instead of a timeout ([#39](https://github.com/unfoldedcircle/integration-roon/issues/39)).
- The setup screens asking to enable the extension are translated, and the "Volume step per key press" setup option is available in all languages of the integration ([#52](https://github.com/unfoldedcircle/integration-roon/issues/52)).
- The texts shown to the user moved to one locale file per language in `src/locales`, using i18next with ICU messages as in the web configurator, so they can be translated with Crowdin. `npm run i18n:driver` copies the driver metadata texts into `driver.json`. The texts themselves are unchanged ([#52](https://github.com/unfoldedcircle/integration-roon/issues/52)).
- The integration reports its connection state to the Remote: connected when paired with the Roon Core, connecting while looking for the Roon Core or waiting for the extension to be enabled. Before, it always reported connected.

### Fixed

- Running the setup again no longer removes zones which are offline at that moment. They stay configured and are listed as offline in the zone selection.
- Keep the driver running on unhandled promise rejections and uncaught exceptions, and isolate errors per zone when processing Roon zone updates.
- A failed zone retrieval during setup no longer deletes the zone configuration and crashes the driver.
- A corrupt or empty `roon_config.json` no longer prevents the driver from starting: the file is moved to
  `roon_config.json.corrupt` and the driver starts with an empty configuration. The configuration is written atomically.
- Reconfiguring the integration keeps the existing configuration until the new setup completed successfully.
  Setup waits up to 30 seconds for the Roon pairing instead of a fixed 3 seconds, and available entities of zones that no
  longer exist are removed ([#118](https://github.com/unfoldedcircle/integration-roon/pull/118)).
- Concurrent media browse, search and play requests no longer mix up their results or play the wrong item. Roon browse
  operations are serialized, path-based operations use their own Roon browse session, and a Roon browse request times
  out after 10 seconds.
- Media browse and search requests with an invalid `media_id` return an error instead of crashing the driver.
- Path-based media IDs (`stable_ids`) work for titles containing `/`, `"` or `\`. Special characters are now escaped
  with a backslash; existing media IDs in the old quoted form are still accepted. Items whose media path would exceed
  255 characters are shown but can't be browsed or played, instead of failing the whole browse page.
- Media search: pagination reports the number of returned items and the total count, and a search without hits returns
  an empty result instead of a playable "No Results" item.
- Media browsing: root navigation items (Library, Playlists, Genres, ...) and display-only header items are no longer
  marked as playable, header items are not browsable, and empty lists without items no longer fail the request.
- Only send changed media-player attributes in one event per zone change, clear the artwork when nothing is playing, use the two-line or one-line display text if the three-line text is missing, and set configured zones that are not available in Roon to unavailable.
- Losing a Roon Core other than the paired one no longer makes all entities unavailable.
- Volume, mute, on and off commands use the current zone output instead of the zone data stored during setup.
- Roon transport commands time out after 5 seconds instead of hanging when the connection to the Roon Core is broken.
- On / off no longer report success without doing anything if no usable source control is found: playback is started or stopped instead.
- Validate the `seek`, `repeat` and `play_media` command parameters and return a bad request error for invalid values.
- `play_pause` uses Roon's play/pause toggle instead of the possibly outdated entity state.
- Faster volume control: volume commands are acknowledged without waiting for Roon, changes made while a volume request is pending are sent as one request, and the volume attribute is updated right away ([#23](https://github.com/unfoldedcircle/integration-roon/issues/23)).
- Playing a live radio station with a path-based media ID (e.g. `My Live Radio/<station>`) started playback but returned an error.
- Update the Roon API library ([node-roon-api#8](https://github.com/unfoldedcircle/node-roon-api/pull/8)): the paired Roon Core is restored after a restart and losing another Roon Core no longer un-pairs the driver, requests on a closed connection return a network error, and discovery no longer fails on a network interface that can't join the multicast group.
- Playing an album from a search result returned a server error.

---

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
