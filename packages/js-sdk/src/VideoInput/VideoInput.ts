import { EventEmitter } from "events";
import TypedEmitter from "typed-emitter";
import {
  ConnectionState,
  createLocalScreenTracks,
  createLocalVideoTrack,
  LocalTrack,
  LocalVideoTrack,
  Room,
  Track,
  TrackEvent,
} from "livekit-client";
import { VideoInputEvent, VideoInputEventCallbacks } from "./events";
import {
  CameraConfig,
  ScreenShareConfig,
  VideoInputConfig,
  VideoInputResolution,
  VideoInputSource,
  VideoInputStopReason,
} from "./types";

// The avatar's agent sends the LLM one frame per user turn, downscaled to 768 px,
// and it can pick a resolution layer but not a frame rate. So the frame rate is
// capped here, at the encoder, and the resolution stays at 720p: lower
// resolutions lost detail such as the colour of a watch.
const DEFAULT_RESOLUTION: VideoInputResolution = { width: 1280, height: 720 };
const DEFAULT_CAMERA_MAX_FRAMERATE = 2;
const DEFAULT_SCREEN_SHARE_MAX_FRAMERATE = 1;
const DEFAULT_SCREEN_SHARE_CONTENT_HINT = "detail";
// At 1-2 fps this is a generous budget per frame, so each frame is sharp.
const MAX_BITRATE = 1_000_000;
const SOURCES = [VideoInputSource.CAMERA, VideoInputSource.SCREEN_SHARE];

interface ActiveSource {
  track: LocalVideoTrack;
  onEnded: () => void;
  onRestarted: () => void;
}

// A start in progress. A stop takes it out of `pending`, so a new start can
// begin while this one finishes and cleans up after itself.
interface PendingStart {
  generation: number;
  // Set once the browser has captured the track, while it is being published.
  track: LocalVideoTrack | null;
  // Resolves when the start has finished, including removing its publication.
  settled: Promise<void>;
  // The start itself, which rejects if it fails: a second call to start the
  // same source returns it.
  done: Promise<void>;
}

/**
 * Sends the user's camera and screen share to the session so the avatar can see
 * them. Both can be on at once; the avatar looks at the screen share first.
 *
 * The avatar only uses the video when the session was created with vision on.
 */
export class VideoInput extends (EventEmitter as new () => TypedEmitter<VideoInputEventCallbacks>) {
  private readonly room: Room;
  private readonly config: VideoInputConfig;
  private readonly active = new Map<VideoInputSource, ActiveSource>();
  private readonly pending = new Map<VideoInputSource, PendingStart>();
  // Bumped by every start and stop, so a start that finishes after a stop is
  // discarded.
  private readonly generation = new Map<VideoInputSource, number>();

  constructor(room: Room, config: VideoInputConfig = {}) {
    super();
    this.room = room;
    this.config = config;
  }

  public get isCameraEnabled(): boolean {
    return this.active.has(VideoInputSource.CAMERA);
  }

  public get isScreenSharing(): boolean {
    return this.active.has(VideoInputSource.SCREEN_SHARE);
  }

  /** The camera track, for a local preview. Null when the camera is off. */
  public get cameraTrack(): MediaStreamTrack | null {
    return (
      this.active.get(VideoInputSource.CAMERA)?.track.mediaStreamTrack ?? null
    );
  }

  /** The screen share track, for a local preview. Null when not sharing. */
  public get screenShareTrack(): MediaStreamTrack | null {
    return (
      this.active.get(VideoInputSource.SCREEN_SHARE)?.track.mediaStreamTrack ??
      null
    );
  }

  /**
   * Turns the camera on and sends it to the session. Options override the
   * session's `video.camera` settings. When the camera is already on, passing a
   * `deviceId` switches to that camera. When the camera is turning on, this
   * waits for it, then switches to the `deviceId` if one is passed. If the
   * camera is turned off meanwhile, this leaves it, and any camera started
   * after that, alone.
   *
   * A switch that opens a different camera rejects, but the camera stays on
   * with whichever device the browser opened, and `TRACK_CHANGED` has fired.
   */
  public async enableCamera(config: CameraConfig = {}): Promise<void> {
    const merged: CameraConfig = { ...this.config.camera, ...config };
    const starting = this.pending.get(VideoInputSource.CAMERA);
    if (starting) {
      await starting.done;
      if (
        this.generation.get(VideoInputSource.CAMERA) !== starting.generation
      ) {
        // Stopped since, perhaps started again: the camera that is on now, if
        // any, is not the one this call waited for.
        return;
      }
    }
    if (starting || this.active.has(VideoInputSource.CAMERA)) {
      if (config.deviceId !== undefined) {
        await this.switchCamera(config.deviceId);
      }
      return;
    }

    await this.start(VideoInputSource.CAMERA, async () => {
      const track = await createLocalVideoTrack({
        deviceId: merged.deviceId,
        resolution: merged.resolution ?? DEFAULT_RESOLUTION,
      });
      return {
        track,
        maxFramerate: merged.maxFramerate ?? DEFAULT_CAMERA_MAX_FRAMERATE,
      };
    });
  }

  private async switchCamera(deviceId: ConstrainDOMString): Promise<void> {
    const current = this.active.get(VideoInputSource.CAMERA);
    if (!current) {
      // Turned off while it was starting.
      return;
    }
    // LiveKit returns false when the browser opened a different camera.
    if (!(await current.track.setDeviceId(deviceId))) {
      throw new Error(`Could not switch to camera ${JSON.stringify(deviceId)}`);
    }
  }

  /** Stops the camera and removes it from the session. */
  public async disableCamera(): Promise<void> {
    await this.stopSource(
      VideoInputSource.CAMERA,
      VideoInputStopReason.CLIENT_INITIATED,
    );
  }

  /**
   * Asks the user to pick a screen, window or tab, and sends it to the session.
   * Browsers only show the picker in response to a user action such as a
   * click. Options override the session's `video.screenShare` settings.
   */
  public async startScreenShare(config: ScreenShareConfig = {}): Promise<void> {
    if (this.active.has(VideoInputSource.SCREEN_SHARE)) {
      console.warn("Screen share is already on");
      return;
    }
    const merged: ScreenShareConfig = { ...this.config.screenShare, ...config };
    const maxFramerate =
      merged.maxFramerate ?? DEFAULT_SCREEN_SHARE_MAX_FRAMERATE;

    await this.start(VideoInputSource.SCREEN_SHARE, async () => {
      const tracks = await createLocalScreenTracks({
        audio: false,
        resolution: {
          ...(merged.resolution ?? DEFAULT_RESOLUTION),
          frameRate: maxFramerate,
        },
      });
      // livekit puts the video track first; audio is off, but stop any extra.
      const [video, ...rest] = tracks;
      rest.forEach((t) => t.stop());
      const track = video as LocalVideoTrack;
      track.mediaStreamTrack.contentHint =
        merged.contentHint ?? DEFAULT_SCREEN_SHARE_CONTENT_HINT;
      return { track, maxFramerate };
    });
  }

  /** Stops the screen share and removes it from the session. */
  public async stopScreenShare(): Promise<void> {
    await this.stopSource(
      VideoInputSource.SCREEN_SHARE,
      VideoInputStopReason.CLIENT_INITIATED,
    );
  }

  /** Stops the camera and the screen share and removes them from the session. */
  public async stop(): Promise<void> {
    await Promise.all(
      SOURCES.map((source) =>
        this.stopSource(source, VideoInputStopReason.CLIENT_INITIATED),
      ),
    );
  }

  /**
   * Stops every track without unpublishing it, for the session to call when it
   * ends: it disconnects the room right after, which removes the publications.
   *
   * @internal
   */
  public stopTracks(): void {
    for (const source of SOURCES) {
      this.bumpGeneration(source);
      this.cancelPending(source);
      const current = this.active.get(source);
      if (!current) {
        continue;
      }
      this.active.delete(source);
      this.removeTrackListeners(current);
      current.track.stop();
      this.emit(
        VideoInputEvent.STOPPED,
        source,
        VideoInputStopReason.CLIENT_INITIATED,
      );
    }
  }

  private get isConnected(): boolean {
    return (
      this.room.state !== ConnectionState.Disconnected &&
      this.room.state !== ConnectionState.Connecting
    );
  }

  private async start(
    source: VideoInputSource,
    capture: () => Promise<{ track: LocalVideoTrack; maxFramerate: number }>,
  ): Promise<void> {
    if (!this.isConnected) {
      throw new Error(
        "Video input can only be started when the session is connected",
      );
    }
    const starting = this.pending.get(source);
    if (starting) {
      // Already starting: finish with that start, and fail if it fails.
      return starting.done;
    }

    let settle = (): void => {};
    const attempt: PendingStart = {
      generation: this.bumpGeneration(source),
      track: null,
      settled: new Promise<void>((resolve) => {
        settle = resolve;
      }),
      done: Promise.resolve(),
    };
    this.pending.set(source, attempt);
    attempt.done = this.captureAndPublish(source, capture, attempt);
    try {
      await attempt.done;
    } finally {
      if (this.pending.get(source) === attempt) {
        this.pending.delete(source);
      }
      settle();
    }
  }

  private async captureAndPublish(
    source: VideoInputSource,
    capture: () => Promise<{ track: LocalVideoTrack; maxFramerate: number }>,
    attempt: PendingStart,
  ): Promise<void> {
    const isStopped = (): boolean =>
      this.generation.get(source) !== attempt.generation;
    let track: LocalVideoTrack | null = null;
    try {
      const captured = await capture();
      track = captured.track;
      if (isStopped()) {
        // Stopped while the browser was capturing, for example while the
        // permission prompt was open: never publish it.
        track.stop();
        return;
      }
      attempt.track = track;
      const encoding = {
        maxBitrate: MAX_BITRATE,
        maxFramerate: captured.maxFramerate,
      };
      // No simulcast: the agent asks for the top layer, so lower layers would
      // only cost the user's CPU and upload.
      await this.room.localParticipant.publishTrack(track, {
        simulcast: false,
        ...(source === VideoInputSource.CAMERA
          ? {
              source: Track.Source.Camera,
              videoEncoding: encoding,
              // The default, "balanced", starts a 720p camera at a lower
              // resolution and steps it up over the first minute. At 1-2 fps
              // there is no frame rate to give up, so keep the resolution.
              degradationPreference: "maintain-resolution" as const,
            }
          : {
              source: Track.Source.ScreenShare,
              screenShareEncoding: encoding,
            }),
      });
    } catch (error) {
      track?.stop();
      if (isStopped()) {
        // A stop during publishing, which already stopped the track, is not
        // a failure.
        return;
      }
      this.emit(VideoInputEvent.FAILED, source, error);
      throw error;
    }

    if (isStopped()) {
      // Stopped while publishing; the stop already stopped the track, so
      // nothing was sent after it. Remove the publication.
      await this.unpublish(track);
      return;
    }

    const onEnded = (): void => {
      this.stopSource(source, VideoInputStopReason.ENDED).catch((error) =>
        console.warn(`Failed to remove the ended ${source} track`, error),
      );
    };
    // LiveKit replaces the MediaStreamTrack when it restarts the track, for
    // example to switch cameras, so a preview has to pick up the new one.
    const onRestarted = (): void => {
      this.emit(VideoInputEvent.TRACK_CHANGED, source);
    };
    // The start is over once the source is active, so a stop from here on,
    // including the ENDED check below, acts on the active source.
    if (this.pending.get(source) === attempt) {
      this.pending.delete(source);
    }
    track.on(TrackEvent.Ended, onEnded);
    track.on(TrackEvent.Restarted, onRestarted);
    this.active.set(source, { track, onEnded, onRestarted });
    this.emit(VideoInputEvent.STARTED, source);
    if (track.mediaStreamTrack.readyState === "ended") {
      // The browser ended the track while it was publishing, before the
      // listener above was attached; for example the user clicked "Stop
      // sharing". Report it as ended now.
      onEnded();
    }
  }

  /**
   * Cancels a start in progress: stops its track at once if the browser has
   * captured it, and frees the source for a new start. Returns the start to
   * wait for when it is publishing, or null.
   */
  private cancelPending(source: VideoInputSource): PendingStart | null {
    const attempt = this.pending.get(source);
    if (!attempt) {
      return null;
    }
    this.pending.delete(source);
    if (!attempt.track) {
      // Still capturing, perhaps with the permission prompt open. Don't wait
      // for the user; the start stops the track once capture returns.
      return null;
    }
    attempt.track.stop();
    return attempt;
  }

  private async stopSource(
    source: VideoInputSource,
    reason: VideoInputStopReason,
  ): Promise<void> {
    this.bumpGeneration(source);
    const publishing = this.cancelPending(source);
    if (publishing) {
      // Wait until its publication, if any, is removed. That start was all
      // there was to stop: a source can't start while it is on. Anything
      // active after the wait is a newer start, so leave it alone.
      await publishing.settled;
      return;
    }
    const current = this.active.get(source);
    if (!current) {
      return;
    }
    this.active.delete(source);
    this.removeTrackListeners(current);
    // Stop sending and report it at once. Removing the publication takes a
    // round trip, during which the source may start again, and its STARTED
    // must not be followed by this STOPPED.
    current.track.stop();
    this.emit(VideoInputEvent.STOPPED, source, reason);
    await this.unpublish(current.track);
  }

  private async unpublish(track: LocalTrack): Promise<void> {
    try {
      if (this.isConnected) {
        await this.room.localParticipant.unpublishTrack(track, true);
      }
    } finally {
      track.stop();
    }
  }

  private removeTrackListeners(current: ActiveSource): void {
    current.track.off(TrackEvent.Ended, current.onEnded);
    current.track.off(TrackEvent.Restarted, current.onRestarted);
  }

  private bumpGeneration(source: VideoInputSource): number {
    const next = (this.generation.get(source) ?? 0) + 1;
    this.generation.set(source, next);
    return next;
  }
}
