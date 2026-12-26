import test from "ava";
import * as uc from "@unfoldedcircle/integration-api";
import type { NowPlaying, Zone } from "node-roon-api";
import type { RoonDriver } from "../src/media-player.js";
import type { BrowseService } from "../src/roon-browse.js";
import {
  attributeValueEquals,
  changedAttributes,
  isLiveStream,
  mediaPlayerAttributesFromZone,
  newEntityFromZone,
  PLAY_MEDIA_ACTIONS
} from "../src/util.js";
import { OutputVolumes } from "../src/output-volume.js";

const imageUrl = (imageKey: string) => `http://core/image/${imageKey}`;

function createZone(nowPlaying?: Partial<NowPlaying>): Zone {
  return {
    zone_id: "zone-1",
    display_name: "Living Room",
    state: "playing",
    outputs: [],
    settings: { loop: "disabled", shuffle: false, auto_radio: false },
    now_playing: nowPlaying as NowPlaying | undefined
  } as unknown as Zone;
}

function createDriver(): RoonDriver {
  return {
    roonPaired: true,
    speakerGroups: { waitForChange: () => undefined } as never,
    outputIdOfPlayer: () => undefined,
    roonTransport: null,
    browseService: {
      buildImageUrl: imageUrl
    } as BrowseService,
    getDefaultZoneOutput: () => undefined,
    getGroupedOutputs: () => [],
    getZoneOrOutputId: (entityId: string) => entityId,
    setEntityState: () => {},
    outputVolumes: new OutputVolumes({ roonTransport: null, outputVolumeChanged: () => {} })
  };
}

test("mediaPlayerAttributesFromZone: zone with now_playing and image", (t) => {
  const zone = createZone({
    one_line: { line1: "Title - Artist" },
    two_line: { line1: "Title", line2: "Artist" },
    three_line: { line1: "Title", line2: "Artist", line3: "Album" },
    length: 240,
    seek_position: 42,
    image_key: "img-1"
  });

  const attr = mediaPlayerAttributesFromZone(zone, imageUrl);

  t.is(attr[uc.MediaPlayerAttributes.State], uc.MediaPlayerStates.Playing);
  t.is(attr[uc.MediaPlayerAttributes.MediaTitle], "Title");
  t.is(attr[uc.MediaPlayerAttributes.MediaArtist], "Artist");
  t.is(attr[uc.MediaPlayerAttributes.MediaAlbum], "Album");
  t.is(attr[uc.MediaPlayerAttributes.MediaDuration], 240);
  t.is(attr[uc.MediaPlayerAttributes.MediaPosition], 42);
  t.is(attr[uc.MediaPlayerAttributes.MediaImageUrl], "http://core/image/img-1");
  t.false(uc.MediaPlayerAttributes.PlayMediaAction in attr);
});

test("mediaPlayerAttributesFromZone: zone without now_playing clears media fields and image", (t) => {
  const attr = mediaPlayerAttributesFromZone(createZone(undefined), imageUrl);

  t.is(attr[uc.MediaPlayerAttributes.MediaTitle], "");
  t.is(attr[uc.MediaPlayerAttributes.MediaArtist], "");
  t.is(attr[uc.MediaPlayerAttributes.MediaAlbum], "");
  t.is(attr[uc.MediaPlayerAttributes.MediaDuration], 0);
  t.is(attr[uc.MediaPlayerAttributes.MediaPosition], 0);
  t.is(attr[uc.MediaPlayerAttributes.MediaImageUrl], "");
});

test("mediaPlayerAttributesFromZone: image URL is empty without image key or resolver", (t) => {
  const nowPlaying = { one_line: { line1: "Title" } };
  t.is(mediaPlayerAttributesFromZone(createZone(nowPlaying), imageUrl)[uc.MediaPlayerAttributes.MediaImageUrl], "");
  t.is(
    mediaPlayerAttributesFromZone(createZone({ ...nowPlaying, image_key: "img-1" }))[
      uc.MediaPlayerAttributes.MediaImageUrl
    ],
    ""
  );
  t.is(
    mediaPlayerAttributesFromZone(createZone({ ...nowPlaying, image_key: "img-1" }), () => undefined)[
      uc.MediaPlayerAttributes.MediaImageUrl
    ],
    ""
  );
});

test("mediaPlayerAttributesFromZone: live radio shows the title and artist of the song, and the station as album", (t) => {
  // the lines as recorded with a real Core: three_line is station / title / artist, two_line is station / "artist - title"
  const lines = (attr: uc.EntityAttributes) => [attr.media_title, attr.media_artist, attr.media_album];
  const attributes = (nowPlaying: object) => lines(mediaPlayerAttributesFromZone(createZone(nowPlaying)));
  t.deepEqual(
    attributes({
      one_line: { line1: "Artist - Song" },
      two_line: { line1: "Station", line2: "Artist - Song" },
      three_line: { line1: "Station", line2: "Song", line3: "Artist" }
    }),
    ["Song", "Artist", "Station"]
  );
  // the station doesn't send titles, or not yet
  t.deepEqual(
    attributes({
      one_line: { line1: "Station" },
      two_line: { line1: "Station", line2: "" },
      three_line: { line1: "Station", line2: "", line3: "" }
    }),
    ["Station", "", ""]
  );
  // a track
  t.deepEqual(attributes({ three_line: { line1: "Song", line2: "Artist", line3: "Album" }, length: 200 }), [
    "Song",
    "Artist",
    "Album"
  ]);
});

test("isLiveStream: a now-playing item without a length is a live stream", (t) => {
  t.true(isLiveStream(createZone({ one_line: { line1: "Radio" }, seek_position: 12 })));
  t.true(isLiveStream(createZone({ one_line: { line1: "Radio" }, length: 0 })));
  t.true(isLiveStream(createZone({ one_line: { line1: "Radio" }, length: null as unknown as number })));
  t.false(isLiveStream(createZone({ one_line: { line1: "Track" }, length: 235 })));
  // nothing playing
  t.false(isLiveStream(createZone(undefined)));
  t.false(isLiveStream(undefined));
});

test("mediaPlayerAttributesFromZone: a live radio station has media type radio and no position", (t) => {
  // as reported by a Roon Core for a playing live radio station: no length, seek position counts the playing time
  const attr = mediaPlayerAttributesFromZone(
    createZone({
      one_line: { line1: "Radio SRF Virus" },
      three_line: { line1: "Radio SRF Virus", line2: "Artist - Title" },
      seek_position: 42,
      length: null as unknown as number
    })
  );
  t.is(attr[uc.MediaPlayerAttributes.MediaType], uc.KnownMediaContentType.Radio);
  t.is(attr[uc.MediaPlayerAttributes.MediaPosition], 0);
  t.is(attr[uc.MediaPlayerAttributes.MediaDuration], 0);
  t.is(attr[uc.MediaPlayerAttributes.MediaTitle], "Artist - Title");
  t.is(attr[uc.MediaPlayerAttributes.MediaAlbum], "Radio SRF Virus");
});

test("mediaPlayerAttributesFromZone: a track has media type music and its position", (t) => {
  const attr = mediaPlayerAttributesFromZone(
    createZone({ three_line: { line1: "Title" }, seek_position: 42, length: 235 })
  );
  t.is(attr[uc.MediaPlayerAttributes.MediaType], uc.KnownMediaContentType.Music);
  t.is(attr[uc.MediaPlayerAttributes.MediaPosition], 42);
  t.is(attr[uc.MediaPlayerAttributes.MediaDuration], 235);
});

test("mediaPlayerAttributesFromZone: media type is empty if nothing is playing", (t) => {
  t.is(mediaPlayerAttributesFromZone(createZone(undefined))[uc.MediaPlayerAttributes.MediaType], "");
});

test("mediaPlayerAttributesFromZone: falls back to two_line without three_line", (t) => {
  const attr = mediaPlayerAttributesFromZone(
    createZone({
      one_line: { line1: "Title - Artist" },
      two_line: { line1: "Title", line2: "Artist" },
      length: 200
    })
  );

  t.is(attr[uc.MediaPlayerAttributes.MediaTitle], "Title");
  t.is(attr[uc.MediaPlayerAttributes.MediaArtist], "Artist");
  t.is(attr[uc.MediaPlayerAttributes.MediaAlbum], "");
});

test("mediaPlayerAttributesFromZone: falls back to one_line without three_line and two_line", (t) => {
  const attr = mediaPlayerAttributesFromZone(createZone({ one_line: { line1: "Radio Station" } }));

  t.is(attr[uc.MediaPlayerAttributes.MediaTitle], "Radio Station");
  t.is(attr[uc.MediaPlayerAttributes.MediaArtist], "");
  t.is(attr[uc.MediaPlayerAttributes.MediaAlbum], "");
});

test("mediaPlayerAttributesFromZone: never returns undefined for text fields", (t) => {
  const attr = mediaPlayerAttributesFromZone(createZone({}));

  t.is(attr[uc.MediaPlayerAttributes.MediaTitle], "");
  t.is(attr[uc.MediaPlayerAttributes.MediaArtist], "");
  t.is(attr[uc.MediaPlayerAttributes.MediaAlbum], "");
});

test("attributeValueEquals: compares primitives, arrays and objects", (t) => {
  t.true(attributeValueEquals("a", "a"));
  t.true(attributeValueEquals(0, 0));
  t.true(attributeValueEquals(null, null));
  t.false(attributeValueEquals("", null));
  t.false(attributeValueEquals(0, false));
  t.true(attributeValueEquals(["a", "b"], ["a", "b"]));
  t.false(attributeValueEquals(["a", "b"], ["b", "a"]));
  t.false(attributeValueEquals(["a"], ["a", "b"]));
  t.false(attributeValueEquals(["a"], "a"));
  t.true(attributeValueEquals({ a: [1, 2] }, { a: [1, 2] }));
  t.false(attributeValueEquals({ a: 1 }, { b: 1 }));
});

test("changedAttributes: returns only changed keys", (t) => {
  const current = {
    state: "PLAYING",
    volume: 20,
    media_title: "Title",
    play_media_action: ["PLAY_NOW", "PLAY_NEXT"]
  };

  t.deepEqual(changedAttributes(current, { state: "PLAYING", volume: 20, media_title: "Title" }), {});
  t.deepEqual(changedAttributes(current, { volume: 21, media_title: "Title" }), { volume: 21 });
  t.deepEqual(changedAttributes(current, { play_media_action: ["PLAY_NOW", "PLAY_NEXT"] }), {});
  t.deepEqual(changedAttributes(current, { play_media_action: ["PLAY_NOW"] }), { play_media_action: ["PLAY_NOW"] });
  t.deepEqual(changedAttributes(current, { media_image_url: "" }), { media_image_url: "" });
});

test("changedAttributes: sends everything without current attributes", (t) => {
  t.deepEqual(changedAttributes(undefined, { state: "ON", muted: false }), { state: "ON", muted: false });
  t.deepEqual(changedAttributes({}, { state: "ON" }), { state: "ON" });
});

test("changedAttributes: no changes for identical zone attributes", (t) => {
  const zone = createZone({ three_line: { line1: "Title", line2: "Artist", line3: "Album" }, image_key: "img-1" });
  const current = mediaPlayerAttributesFromZone(zone, imageUrl);

  t.deepEqual(changedAttributes(current, mediaPlayerAttributesFromZone(zone, imageUrl)), {});
});

test("newEntityFromZone: empty entity starts unavailable with play media actions", (t) => {
  const entity = newEntityFromZone(createZone(undefined), createDriver());

  t.deepEqual(entity.attributes, {
    [uc.MediaPlayerAttributes.State]: uc.MediaPlayerStates.Unavailable,
    [uc.MediaPlayerAttributes.PlayMediaAction]: PLAY_MEDIA_ACTIONS,
    [uc.MediaPlayerAttributes.SearchMediaClasses]: ["artist", "album", "track", "composer", "playlist"]
  });
  t.true(entity.features?.includes(uc.MediaPlayerFeatures.SearchMediaClasses));
});

test("newEntityFromZone: announces the simple commands and the discrete mute features", (t) => {
  const entity = newEntityFromZone(createZone(undefined), createDriver());
  t.deepEqual(entity.options?.[uc.MediaPlayerOptions.SimpleCommands], [
    "PLAY",
    "PAUSE",
    "ROON_RADIO_ON",
    "ROON_RADIO_OFF",
    "PAUSE_ALL",
    "MUTE_ALL",
    "UNMUTE_ALL"
  ]);
  t.true(entity.features?.includes(uc.MediaPlayerFeatures.Mute));
  t.true(entity.features?.includes(uc.MediaPlayerFeatures.Unmute));
});

test("newEntityFromZone: entity from zone includes zone attributes and play media actions", (t) => {
  const zone = createZone({ three_line: { line1: "Title", line2: "Artist", line3: "Album" }, image_key: "img-1" });
  const entity = newEntityFromZone(zone, createDriver(), zone);

  t.is(entity.attributes?.[uc.MediaPlayerAttributes.State], uc.MediaPlayerStates.Playing);
  t.is(entity.attributes?.[uc.MediaPlayerAttributes.MediaImageUrl], "http://core/image/img-1");
  t.deepEqual(entity.attributes?.[uc.MediaPlayerAttributes.PlayMediaAction], PLAY_MEDIA_ACTIONS);
});
