# Roon integration for Unfolded Circle Remotes

Unfolded Circle Remote integration driver for [Roon](https://roon.app/).

This integration driver is included in the Unfolded Circle Remote firmware and does not need to be run as external
integration to control Roon. A standalone driver can be used for development or custom functionality.

The integration implements the UC Remote [Integration-API](https://github.com/unfoldedcircle/core-api) which
communicates with JSON messages over WebSocket.

## Setup

- **First setup**: enable the extension in Roon under _Settings, Extensions_, then select the zones and the settings.
  The Roon step is skipped if the integration is already paired with a Roon Core. If the Roon Core of an earlier
  pairing can't be reached, setup asks for its address instead.
- **Running the setup again** shows the connection status and an action:
  - _Select zones and settings_ (default).
  - _Connect to another Roon Core_: forgets the current Roon Core, e.g. after moving Roon Server to new hardware. The
    extension is then enabled on the Roon Core to use. An address can be entered for a Core which isn't found
    automatically.
  - _Reset zones and settings_: all zones are selected, also offline and previously deselected ones, and the settings
    are set to their defaults. The Roon pairing and the entity IDs of known outputs are kept.
  - _Delete all configuration data_: zones, settings and the Roon pairing are deleted.
- **Roon Core address**: the integration finds the Roon Core automatically. If that doesn't work, e.g. because the Core
  is in another subnet or VLAN, the address can be entered when the setup reports that no Roon Core was found, or with
  _Connect to another Roon Core_: an IP address or host name, optionally with the port (default 9330). Leave it empty
  to switch back to automatic discovery.
- **Settings** on the zones screen:
  - _Volume step per key press_: device volume steps per volume up / down command, 0 = automatic.
  - _Volume up / down and mute change all outputs of a grouped zone_: off by default, each entity then controls the
    volume of its own output. This setting will be removed in a future version, see [speaker groups](#speaker-groups).

Changes are only applied when the setup completes; an aborted or failed setup keeps the existing configuration. The
actions which forget the Roon pairing are the exception: the extension has to be enabled in Roon again.

## Zones and entities

Each media-player entity controls one Roon output (a speaker or audio device). A Roon zone with several grouped outputs
is represented by one entity per output: all of them show what the group is playing, each with its own volume.

- **Volume**: 0 to 100 % is the range between the volume limits set in Roon. The comfort limit can be exceeded.
- **Setup** lists all outputs of the Roon Core. Only the selected ones get an entity. An output which is not selected
  is not offered again until it is selected in a later setup.
- **New outputs** which appear after the setup, e.g. a new endpoint or one that was switched off during setup, are
  offered to the Remote as available entities without running the setup again. They are stored once they are added on
  the Remote. An output which was never added is withdrawn when it disappears, e.g. a phone running the Roon app.
- **Offline outputs** stay configured: the entity is unavailable until the output is back. Running the setup again
  keeps them. To remove one, deselect it in the setup.
- **Entity IDs**: entities created by earlier versions keep their ID, which is the ID of the Roon zone at setup time.
  New entities use the ID of their Roon output.

## Speaker groups

🚧 The speaker groups of the Integration API are in development, there is no support in the Remote user interface yet.

Media-player entities can be grouped to play in sync, and take over the playback of another player. Groups can also be
changed in the Roon apps at any time.

- The first player of a group is the primary: a group plays its queue. All players keep a copy of the queue when they
  leave the group.
- Roon only groups outputs which use the same technology, e.g. RAAT or AirPlay. Playback can be transferred between all
  outputs.
- If the primary leaves a group of two, it continues to play and the other player is paused. In a larger group, the
  remaining players continue and the primary is paused.
- The playback is interrupted for one to two seconds by every change. This is how Roon works.
- Roon has no group volume. The integration uses the volume of the loudest player which is switched on, and keeps the
  balance between the players when it is changed.
- The setting "Volume up / down and mute change all outputs of a grouped zone" is independent of the group volume: it only
  applies to the normal volume up / down and mute commands of a player. It is kept as long as the user interface of the
  Remote doesn't support the group volume, and will be removed afterwards.

## Play queue

The media browser shows the play queue of the zone as its first entry, "Queue". The first item is the track which is
playing. Selecting a track continues playback from there. The queue is read-only: the Roon API has no functions to
remove or reorder queue items.

## Browsing and playing media

Some behavior is defined by the Roon API and can't be changed by the integration:

- **Smart playlists** are listed in the media browser, but they can't be opened or played: the Roon API returns "Not
  Found" instead of the tracks. As a workaround, add the tracks to a regular playlist in Roon.
- **Artists, composers, genres and tags** always start shuffled: Roon only offers _Shuffle_ and _Start Radio_ for them.
  To play in order, open the item and play an album or a track. _Play next_ and _Add to queue_ are not available either.
- **Live radio stations** always start immediately, also with _Play next_ and _Add to queue_.
- **Restart of the Roon Core**: items of a list which was opened before the restart can't be used anymore, because Roon
  assigns new item IDs. Open the list again. A lost connection, e.g. during standby, doesn't affect open lists.

If two Remotes browse with the same media-player entity, they share one browse session in Roon: a list can become invalid
when the other Remote opens another one, and has to be opened again. Different entities don't affect each other.

## Simple commands

Besides the standard media-player commands, each Roon media-player entity offers the following simple commands. They
have no parameters and a defined result, which makes them suitable for activity sequences and button mappings.

| Command          | Description                                                                        |
| ---------------- | ---------------------------------------------------------------------------------- |
| `PLAY`           | Start playback. Never pauses, unlike play/pause.                                   |
| `PAUSE`          | Pause playback. Never starts playback, unlike play/pause.                          |
| `ROON_RADIO_ON`  | Enable Roon Radio for the zone: Roon continues with similar music after the queue. |
| `ROON_RADIO_OFF` | Disable Roon Radio for the zone.                                                   |
| `PAUSE_ALL`      | Pause all zones of the Roon Core.                                                  |
| `MUTE_ALL`       | Mute all outputs of the Roon Core.                                                 |
| `UNMUTE_ALL`     | Unmute all outputs of the Roon Core.                                               |

## Standalone usage

### Setup

Requirements:

- Remote Two firmware 1.9.3 or newer with support for custom integrations.
- Install [nvm](https://github.com/nvm-sh/nvm) (Node.js version manager) for local development.
- Node.js v22.13 or newer (older versions are not tested).
- Install required libraries:

```shell
npm install
```

For running a separate integration driver on your network for UC Remotes, the configuration in file
[driver.json](driver.json) needs to be changed:

- Set `driver_id` to a unique value, `uc_roon_driver` is already used for the embedded driver in the firmware.
- Change `name` to easily identify the driver in discovery & setup with the Remote or the web-configurator.
- Optionally add a `"port": 8090` field for the WebSocket server listening port.
  - Default port: `9090`
  - Also overrideable with environment variable `UC_INTEGRATION_HTTP_PORT`

### Run

Build JavaScript from TypeScript:

```shell
npm run build
```

Run as external integration driver:

```shell
UC_CONFIG_HOME=. UC_INTEGRATION_HTTP_PORT=8079 npm run start
```

The configuration files are loaded & saved from the path specified in the environment variable `UC_CONFIG_HOME`.

- The Roon API library will automatically create and load the Roon pairing token from `config.json`.
- The Roon integration driver stores zone information in `roon_config.json`.

### Logging

Logging any kind of output is directed to the [debug](https://www.npmjs.com/package/debug) module.
To configure custom logging, run the driver with the `DEBUG` environment variable set like:

```shell
DEBUG=roon:* npm run start
```

If the `DEBUG` environment variable is not set, the driver will use default log settings.

The driver exposes the following log-levels:

Log namespaces of the integration driver:

- `roon:debug`: debugging messages
- `roon:info`: informational messages like server up and running, device connected or disconnected
- `roon:warn`: warnings
- `roon:error`: errors

Log namespaces of the Roon API library:

- `roonapi:msg`: message trace of WebSocket communication and SOOD discovery
- `roonapi:debug`
- `roonapi:info`
- `roonapi:warn`
- `roonapi:error`

If you only want to get errors and warnings reported of the integration:

```shell
DEBUG=roon:warn,roon:error npm run start
```

Errors and warnings of the Roon API and the integration:

```shell
DEBUG=roonapi:warn,roonapi:error,roon:warn,roon:error npm run start
```

Additional information:

- [Node.js API wrapper log namespaces](https://github.com/unfoldedcircle/integration-node-library?tab=readme-ov-file#logging)
  - Enable WebSocket message trace: `ucapi:msg`

## Translations

The texts shown to the user are in [src/locales](src/locales), one JSON file per language. English (`en.json`) is the
source language. The texts use the [ICU message format](https://unicode-org.github.io/icu/userguide/format_parse/messages/)
as in the web configurator, e.g. `Connected to the Roon Core *{core}*.`: keep the placeholders in braces as they are.

The Remote shows the language of the user and falls back to English for a missing text. A new language only needs its
locale file `src/locales/<language code>.json`. `npm run build` copies the files to `dist/src/locales`, which is
`bin/locales` in the installation archive.

The driver metadata texts (keys `driver.*`: description, setup title and the first setup screen) are read by the Remote
from `driver.json` before the driver runs. After changing them in a locale file, update `driver.json`:

```shell
npm run i18n:driver
```

The tests check that `driver.json` is up to date, that every translation is a valid message with the placeholders of
the English text, and that every text is used.

## Releases

A release is prepared as a pull request with the [release skill](.claude/skills/release/SKILL.md) of Claude Code, which
also describes the manual steps:

1. `/release x.y.z` creates the pull request with the version, changelog and license updates.
2. Review and merge the pull request.
3. `/release tag x.y.z` creates the annotated tag. This starts the GitHub release build.

## Versioning

We use [SemVer](http://semver.org/) for versioning. For the versions available, see the
[tags and releases in this repository](https://github.com/unfoldedcircle/integration-roon/releases).

## Changelog

The major changes found in each new release are listed in the [changelog](CHANGELOG.md)
and under the GitHub [releases](https://github.com/unfoldedcircle/integration-roon/releases).

## Contributions

Please read our [contribution guidelines](CONTRIBUTING.md) before opening a pull request.

## License

This project is licensed under the [**Mozilla Public License 2.0**](https://choosealicense.com/licenses/mpl-2.0/).
See the [LICENSE](LICENSE) file for details.

The licenses of the npm packages which are shipped with the integration are listed in
[THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md). The file is part of the installation archive. It is created from
the installed packages and updated for each release:

```shell
npm run licenses
```
