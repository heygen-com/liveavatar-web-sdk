export enum VideoInputSource {
  CAMERA = "CAMERA",
  SCREEN_SHARE = "SCREEN_SHARE",
}

export enum VideoInputStopReason {
  /** The app called `disableCamera`, `stopScreenShare`, or the session ended. */
  CLIENT_INITIATED = "CLIENT_INITIATED",
  /**
   * The browser ended the track: the user clicked the browser's "Stop sharing"
   * control, revoked the permission, or unplugged the camera.
   */
  ENDED = "ENDED",
}

export interface VideoInputResolution {
  height: number;
  width: number;
}

export interface CameraConfig {
  /** Camera to capture from. Defaults to the browser's default camera. */
  deviceId?: ConstrainDOMString;
  /**
   * Most frames per second sent to the avatar. The camera still captures at
   * its usual rate, so a local preview stays smooth. Defaults to 2.
   */
  maxFramerate?: number;
  /** Capture resolution. Defaults to 1280×720. */
  resolution?: VideoInputResolution;
}

export interface ScreenShareConfig {
  /**
   * Content hint for the encoder. Defaults to `"detail"`, which keeps text
   * sharp at the cost of frame rate.
   */
  contentHint?: "detail" | "motion" | "text";
  /** Most frames per second sent to the avatar. Defaults to 1. */
  maxFramerate?: number;
  /** Largest capture resolution. Defaults to 1280×720. */
  resolution?: VideoInputResolution;
}

export interface VideoInputConfig {
  /**
   * Camera settings, used when the camera is turned on at session start or by
   * `enableCamera`. Defaults to `{}`: the default camera at 1280×720, 2 fps.
   */
  camera?: CameraConfig;
  /**
   * When true, the camera turns on when the session connects. The browser asks
   * for camera permission at that point. Defaults to false.
   */
  defaultCameraEnabled?: boolean;
  /**
   * Screen share settings, used by `startScreenShare`. Defaults to `{}`: up to
   * 1280×720 at 1 fps with a `"detail"` content hint.
   */
  screenShare?: ScreenShareConfig;
}
