/**
 * Volume request coalescer: at most one Roon volume request in flight per output.
 *
 * Roon applies volume changes per output on a ~500 ms tick and only completes a held `change_volume` request at the next
 * tick. Waiting for every request before acknowledging the next key press limits volume up / down to two steps per second.
 * This coalescer accepts volume changes immediately, keeps at most one request in flight and sends whatever accumulated in
 * the meantime as a single request when the previous one completes.
 *
 * @copyright (c) 2026 by Unfolded Circle ApS.
 * @license Mozilla Public License Version 2.0, see LICENSE for more details.
 */

import log from "./loggers.js";

/** A coalesced volume request: either a relative number of steps or an absolute value in native units. */
export type VolumeRequest = { kind: "steps"; value: number } | { kind: "absolute"; value: number };

/**
 * Sends one volume request to Roon. Must resolve when Roon completes the request, and reject on error or timeout.
 */
export type VolumeSendFn = (request: VolumeRequest) => Promise<void>;

export class VolumeCoalescer {
  private pendingSteps = 0;
  private pendingAbsolute: number | undefined;
  private inFlight = false;
  /** Incremented by {@link clear}: completions of requests sent before are ignored. */
  private generation = 0;

  /**
   * @param name Name for logging, e.g. the output display name.
   * @param send Function sending a single request to Roon.
   * @param onIdle Optional callback, called when a request completed (or failed) and no further change is pending.
   */
  constructor(
    private readonly name: string,
    private readonly send: VolumeSendFn,
    private readonly onIdle?: () => void
  ) {}

  /** True if a request is in flight or a change is pending. */
  get busy(): boolean {
    return this.inFlight || this.hasPending();
  }

  /**
   * Queue a relative volume change. Steps queued after an absolute value are applied after it.
   *
   * @param delta Number of steps, positive for up, negative for down.
   */
  step(delta: number) {
    this.pendingSteps += delta;
    this.flush();
  }

  /**
   * Queue an absolute volume value in native units. Replaces any pending change: the last value wins.
   */
  absolute(value: number) {
    this.pendingAbsolute = value;
    this.pendingSteps = 0;
    this.flush();
  }

  /**
   * Drop all pending changes and forget the request in flight, e.g. when the Roon Core is no longer paired.
   * A late completion of the forgotten request doesn't trigger a new request.
   */
  clear() {
    this.generation++;
    this.pendingSteps = 0;
    this.pendingAbsolute = undefined;
    this.inFlight = false;
  }

  private hasPending(): boolean {
    return this.pendingAbsolute !== undefined || this.pendingSteps !== 0;
  }

  private flush() {
    if (this.inFlight || !this.hasPending()) {
      return;
    }

    let request: VolumeRequest;
    if (this.pendingAbsolute !== undefined) {
      request = { kind: "absolute", value: this.pendingAbsolute };
      this.pendingAbsolute = undefined;
    } else {
      request = { kind: "steps", value: this.pendingSteps };
      this.pendingSteps = 0;
    }

    this.inFlight = true;
    const generation = this.generation;

    let sent: Promise<void>;
    try {
      sent = this.send(request);
    } catch (e: unknown) {
      sent = Promise.reject(e);
    }

    sent.then(
      () => {
        if (generation !== this.generation) {
          return;
        }
        this.inFlight = false;
        this.flush();
        this.notifyIdle();
      },
      (e: unknown) => {
        if (generation !== this.generation) {
          return;
        }
        this.inFlight = false;
        const dropped = this.describePending();
        this.pendingSteps = 0;
        this.pendingAbsolute = undefined;
        log.error(
          "Volume change %s %s for '%s' failed: %s%s",
          request.kind,
          request.value,
          this.name,
          e instanceof Error ? e.message : e,
          dropped ? `. Dropping pending change: ${dropped}` : ""
        );
        this.notifyIdle();
      }
    );
  }

  private notifyIdle() {
    if (this.busy || !this.onIdle) {
      return;
    }
    try {
      this.onIdle();
    } catch (e: unknown) {
      log.error("Volume idle callback for '%s' failed: %s", this.name, e);
    }
  }

  private describePending(): string {
    const parts: string[] = [];
    if (this.pendingAbsolute !== undefined) {
      parts.push(`absolute ${this.pendingAbsolute}`);
    }
    if (this.pendingSteps !== 0) {
      parts.push(`steps ${this.pendingSteps}`);
    }
    return parts.join(", ");
  }
}
