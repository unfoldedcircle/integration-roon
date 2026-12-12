/**
 * Decides when the media position of a media-player entity is reported to the Remote.
 *
 * Roon reports the playback position of every playing zone once per second. Forwarding each update keeps the Remote
 * and its network connection busy for nothing: the Remote counts the position itself from the last reported position
 * and its timestamp (`media_position_updated_at`). The position is therefore only reported when the Remote can't know
 * it: playback starts or stops, another item is played, the position jumps (seek), and otherwise in a fixed interval
 * to correct drift.
 *
 * @copyright (c) 2026 by Unfolded Circle ApS.
 * @license Mozilla Public License Version 2.0, see LICENSE for more details.
 */

/** Interval of position reports during uninterrupted playback. */
export const POSITION_UPDATE_INTERVAL_MS = 10_000;

/**
 * Maximum difference in seconds between the position reported by Roon and the position expected from the last report
 * before it is treated as a jump. Roon reports whole seconds about once per second: the difference is below one second
 * during normal playback.
 */
export const POSITION_JUMP_TOLERANCE_S = 1.5;

export interface PositionSample {
  /** Media position in seconds. */
  position: number;
  /** True if the position is advancing. */
  playing: boolean;
  /** Identifies the playing item: a different key is a different item, or the same item with other metadata. */
  mediaKey: string;
}

export class MediaPositionTracker {
  private last: (PositionSample & { time: number }) | undefined;

  /**
   * Check if a position must be reported, and remember it as reported if so.
   *
   * @param sample The current position.
   * @param now Current time in milliseconds.
   * @return true if the position must be sent to the Remote, together with `now` as its timestamp.
   */
  update(sample: PositionSample, now: number = Date.now()): boolean {
    if (!this.isDue(sample, now)) {
      return false;
    }
    this.record(sample, now);
    return true;
  }

  /**
   * Remember a position as reported, e.g. if it is sent with the complete entity state.
   */
  record(sample: PositionSample, now: number = Date.now()) {
    this.last = { ...sample, time: now };
  }

  /**
   * Forget the last report: the next position is reported. To be called if the entity state is no longer known.
   */
  reset() {
    this.last = undefined;
  }

  private isDue(sample: PositionSample, now: number): boolean {
    const last = this.last;
    if (!last || last.mediaKey !== sample.mediaKey || last.playing !== sample.playing) {
      return true;
    }
    if (!sample.playing) {
      // the position doesn't advance: any change is a seek
      return sample.position !== last.position;
    }
    const elapsedMs = now - last.time;
    const expected = last.position + elapsedMs / 1000;
    if (Math.abs(sample.position - expected) > POSITION_JUMP_TOLERANCE_S) {
      return true;
    }
    // a clock change must not suppress the reports
    return elapsedMs >= POSITION_UPDATE_INTERVAL_MS || elapsedMs < 0;
  }
}
