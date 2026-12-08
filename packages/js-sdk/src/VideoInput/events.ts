import { VideoInputSource, VideoInputStopReason } from "./types";

export enum VideoInputEvent {
  /** A camera or screen share track is published to the session. */
  STARTED = "STARTED",
  /** A camera or screen share track stopped. */
  STOPPED = "STOPPED",
  /**
   * The source's MediaStreamTrack was replaced, for example after switching
   * cameras. Read `cameraTrack` or `screenShareTrack` again for a preview.
   */
  TRACK_CHANGED = "TRACK_CHANGED",
  /**
   * Turning a source on failed, for example because the user denied the
   * permission (`error.name === "NotAllowedError"`) or closed the screen picker.
   */
  FAILED = "FAILED",
}

export type VideoInputEventCallbacks = {
  [VideoInputEvent.STARTED]: (source: VideoInputSource) => void;
  [VideoInputEvent.STOPPED]: (
    source: VideoInputSource,
    reason: VideoInputStopReason,
  ) => void;
  [VideoInputEvent.TRACK_CHANGED]: (source: VideoInputSource) => void;
  [VideoInputEvent.FAILED]: (source: VideoInputSource, error: unknown) => void;
};
