import { beforeEach, describe, expect, it, vi } from "vitest";
import { ConnectionState, Room, Track, TrackEvent } from "livekit-client";
import { VideoInput } from "./VideoInput";
import { VideoInputEvent } from "./events";
import { VideoInputSource, VideoInputStopReason } from "./types";
import {
  createLocalScreenTracks,
  createLocalVideoTrack,
  LocalParticipantMock,
  LocalVideoTrackMock,
} from "../test/mocks/Livekit";

const setup = (connected = true) => {
  const room = new Room();
  if (connected) {
    room.state = ConnectionState.Connected;
  }
  const videoInput = new VideoInput(room);
  const participant = room.localParticipant as unknown as LocalParticipantMock;
  return { room, videoInput, participant };
};

const publishedOptions = (participant: LocalParticipantMock, index = 0) =>
  participant.publishTrack.mock.calls[index][1] as Record<string, unknown>;

beforeEach(() => {
  createLocalVideoTrack.mockClear();
  createLocalScreenTracks.mockClear();
});

describe("camera", () => {
  it("publishes the camera at 720p and 2 fps without simulcast", async () => {
    const { videoInput, participant } = setup();
    const onStarted = vi.fn();
    videoInput.on(VideoInputEvent.STARTED, onStarted);

    await videoInput.enableCamera();

    expect(createLocalVideoTrack).toHaveBeenCalledWith({
      deviceId: undefined,
      resolution: { width: 1280, height: 720 },
    });
    expect(publishedOptions(participant)).toEqual({
      simulcast: false,
      source: Track.Source.Camera,
      videoEncoding: { maxBitrate: 1_000_000, maxFramerate: 2 },
      degradationPreference: "maintain-resolution",
    });
    expect(videoInput.isCameraEnabled).toBe(true);
    expect(videoInput.cameraTrack).not.toBeNull();
    expect(onStarted).toHaveBeenCalledWith(VideoInputSource.CAMERA);
  });

  it("lets the call override the session config", async () => {
    const room = new Room();
    room.state = ConnectionState.Connected;
    const videoInput = new VideoInput(room, {
      camera: { deviceId: "from-config", maxFramerate: 5 },
    });
    const participant =
      room.localParticipant as unknown as LocalParticipantMock;

    await videoInput.enableCamera({ deviceId: "from-call" });

    expect(createLocalVideoTrack).toHaveBeenCalledWith(
      expect.objectContaining({ deviceId: "from-call" }),
    );
    expect(publishedOptions(participant).videoEncoding).toEqual({
      maxBitrate: 1_000_000,
      maxFramerate: 5,
    });
  });

  it("switches the device when the camera is already on", async () => {
    const { videoInput, participant } = setup();
    await videoInput.enableCamera();
    const track = participant.publishTrack.mock
      .calls[0][0] as LocalVideoTrackMock;

    await videoInput.enableCamera({ deviceId: "other-camera" });

    expect(track.setDeviceId).toHaveBeenCalledWith("other-camera");
    expect(participant.publishTrack).toHaveBeenCalledTimes(1);
  });

  it("emits TRACK_CHANGED with the new track after switching cameras", async () => {
    const { videoInput } = setup();
    await videoInput.enableCamera();
    const before = videoInput.cameraTrack;
    const onChanged = vi.fn(() => videoInput.cameraTrack);
    videoInput.on(VideoInputEvent.TRACK_CHANGED, onChanged);

    await videoInput.enableCamera({ deviceId: "other-camera" });

    expect(onChanged).toHaveBeenCalledWith(VideoInputSource.CAMERA);
    expect(onChanged).toHaveReturnedWith(videoInput.cameraTrack);
    expect(videoInput.cameraTrack).not.toBe(before);
  });

  it("stops listening for restarts once the camera is off", async () => {
    const { videoInput, participant } = setup();
    await videoInput.enableCamera();
    const track = participant.publishTrack.mock
      .calls[0][0] as LocalVideoTrackMock;
    await videoInput.disableCamera();

    expect(track.listenerCount(TrackEvent.Restarted)).toBe(0);
    expect(track.listenerCount(TrackEvent.Ended)).toBe(0);
  });

  it("does nothing when the camera is already on and no device is given", async () => {
    const { videoInput, participant } = setup();
    await videoInput.enableCamera();
    await videoInput.enableCamera();
    expect(participant.publishTrack).toHaveBeenCalledTimes(1);
  });

  it("unpublishes and stops the camera when disabled", async () => {
    const { videoInput, participant } = setup();
    await videoInput.enableCamera();
    const track = participant.publishTrack.mock
      .calls[0][0] as LocalVideoTrackMock;
    const onStopped = vi.fn();
    videoInput.on(VideoInputEvent.STOPPED, onStopped);

    await videoInput.disableCamera();

    expect(participant.unpublishTrack).toHaveBeenCalledWith(track, true);
    expect(track.stop).toHaveBeenCalled();
    expect(videoInput.isCameraEnabled).toBe(false);
    expect(videoInput.cameraTrack).toBeNull();
    expect(onStopped).toHaveBeenCalledWith(
      VideoInputSource.CAMERA,
      VideoInputStopReason.CLIENT_INITIATED,
    );
  });

  it("does not emit when disabling a camera that is off", async () => {
    const { videoInput } = setup();
    const onStopped = vi.fn();
    videoInput.on(VideoInputEvent.STOPPED, onStopped);
    await videoInput.disableCamera();
    expect(onStopped).not.toHaveBeenCalled();
  });

  it("emits FAILED and rethrows when the permission is denied", async () => {
    const { videoInput, participant } = setup();
    const denied = new DOMException("denied", "NotAllowedError");
    createLocalVideoTrack.mockRejectedValueOnce(denied);
    const onFailed = vi.fn();
    videoInput.on(VideoInputEvent.FAILED, onFailed);

    await expect(videoInput.enableCamera()).rejects.toBe(denied);

    expect(onFailed).toHaveBeenCalledWith(VideoInputSource.CAMERA, denied);
    expect(participant.publishTrack).not.toHaveBeenCalled();
    expect(videoInput.isCameraEnabled).toBe(false);
  });

  it("stops the captured track when publishing fails", async () => {
    const { videoInput, participant } = setup();
    const error = new Error("publish failed");
    participant.publishTrack.mockRejectedValueOnce(error);
    const onFailed = vi.fn();
    videoInput.on(VideoInputEvent.FAILED, onFailed);

    await expect(videoInput.enableCamera()).rejects.toBe(error);

    const track = (await createLocalVideoTrack.mock.results[0]
      .value) as LocalVideoTrackMock;
    expect(track.stop).toHaveBeenCalled();
    expect(onFailed).toHaveBeenCalledWith(VideoInputSource.CAMERA, error);
  });

  it("rejects when the session is not connected", async () => {
    const { videoInput } = setup(false);
    await expect(videoInput.enableCamera()).rejects.toThrow(
      "Video input can only be started when the session is connected",
    );
    expect(createLocalVideoTrack).not.toHaveBeenCalled();
  });

  it("finishes a second enable with the start in progress", async () => {
    const { videoInput, participant } = setup();
    let finishPublishing = () => {};
    participant.publishTrack.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finishPublishing = resolve;
        }),
    );

    const first = videoInput.enableCamera();
    const second = videoInput.enableCamera();
    let secondDone = false;
    void second.then(() => (secondDone = true));
    await vi.waitFor(() => expect(participant.publishTrack).toHaveBeenCalled());
    expect(secondDone).toBe(false);

    finishPublishing();
    await Promise.all([first, second]);
    expect(participant.publishTrack).toHaveBeenCalledTimes(1);
    expect(createLocalVideoTrack).toHaveBeenCalledTimes(1);
    expect(videoInput.isCameraEnabled).toBe(true);
  });

  it("rejects a second enable when the start in progress fails", async () => {
    const { videoInput } = setup();
    const denied = new DOMException("denied", "NotAllowedError");
    createLocalVideoTrack.mockRejectedValueOnce(denied);

    const first = videoInput.enableCamera();
    const second = videoInput.enableCamera();

    await expect(first).rejects.toBe(denied);
    await expect(second).rejects.toBe(denied);
  });

  it("switches to the camera a second enable asks for once the start finishes", async () => {
    const { videoInput, participant } = setup();

    await Promise.all([
      videoInput.enableCamera(),
      videoInput.enableCamera({ deviceId: "other-camera" }),
    ]);

    const track = participant.publishTrack.mock
      .calls[0][0] as LocalVideoTrackMock;
    expect(track.setDeviceId).toHaveBeenCalledWith("other-camera");
    expect(participant.publishTrack).toHaveBeenCalledTimes(1);
  });

  it("leaves the camera off when it is disabled while a second enable waits", async () => {
    const { videoInput, participant } = setup();

    const first = videoInput.enableCamera();
    const second = videoInput.enableCamera({ deviceId: "other-camera" });
    await videoInput.disableCamera();
    await Promise.all([first, second]);

    expect(participant.publishTrack).not.toHaveBeenCalled();
    expect(createLocalVideoTrack).toHaveBeenCalledTimes(1);
    expect(videoInput.isCameraEnabled).toBe(false);
  });

  it("does not switch a camera started after the one a waiting enable joined", async () => {
    const { videoInput, participant } = setup();
    let finishCapturingA = () => {};
    createLocalVideoTrack.mockImplementationOnce(
      (options?: unknown) =>
        new Promise((resolve) => {
          finishCapturingA = () => resolve(new LocalVideoTrackMock(options));
        }),
    );

    const startA = videoInput.enableCamera({ deviceId: "camera-a" });
    const switchToB = videoInput.enableCamera({ deviceId: "camera-b" });
    await videoInput.disableCamera();
    // Camera C is on before the cancelled start of A returns from capture.
    await videoInput.enableCamera({ deviceId: "camera-c" });
    const cameraC = participant.publishTrack.mock
      .calls[0][0] as LocalVideoTrackMock;
    finishCapturingA();
    await Promise.all([startA, switchToB]);

    expect(cameraC.setDeviceId).not.toHaveBeenCalled();
    expect(participant.publishTrack).toHaveBeenCalledTimes(1);
    expect(videoInput.isCameraEnabled).toBe(true);
    expect(videoInput.cameraTrack).toBe(cameraC.mediaStreamTrack);
  });

  it("rejects when the browser opens a different camera than asked", async () => {
    const { videoInput, participant } = setup();
    await videoInput.enableCamera();
    const track = participant.publishTrack.mock
      .calls[0][0] as LocalVideoTrackMock;
    track.setDeviceId.mockResolvedValueOnce(false);

    await expect(
      videoInput.enableCamera({ deviceId: "missing-camera" }),
    ).rejects.toThrow('Could not switch to camera "missing-camera"');
    expect(videoInput.isCameraEnabled).toBe(true);
  });

  it("never publishes a camera that was disabled while capturing", async () => {
    const { videoInput, participant } = setup();
    const onStarted = vi.fn();
    const onFailed = vi.fn();
    videoInput.on(VideoInputEvent.STARTED, onStarted);
    videoInput.on(VideoInputEvent.FAILED, onFailed);

    const starting = videoInput.enableCamera();
    await videoInput.disableCamera();
    await starting;

    const track = (await createLocalVideoTrack.mock.results[0]
      .value) as LocalVideoTrackMock;
    expect(participant.publishTrack).not.toHaveBeenCalled();
    expect(track.stop).toHaveBeenCalled();
    expect(videoInput.isCameraEnabled).toBe(false);
    expect(onStarted).not.toHaveBeenCalled();
    expect(onFailed).not.toHaveBeenCalled();
  });

  it("never publishes a camera when the session ends while capturing", async () => {
    const { videoInput, participant } = setup();

    const starting = videoInput.enableCamera();
    videoInput.stopTracks();
    await starting;

    expect(participant.publishTrack).not.toHaveBeenCalled();
    const track = (await createLocalVideoTrack.mock.results[0]
      .value) as LocalVideoTrackMock;
    expect(track.stop).toHaveBeenCalled();
  });

  it("stops a camera disabled while publishing at once, then unpublishes it", async () => {
    const { videoInput, participant } = setup();
    let finishPublishing = () => {};
    participant.publishTrack.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finishPublishing = resolve;
        }),
    );
    const onStarted = vi.fn();
    const onFailed = vi.fn();
    videoInput.on(VideoInputEvent.STARTED, onStarted);
    videoInput.on(VideoInputEvent.FAILED, onFailed);

    const starting = videoInput.enableCamera();
    await vi.waitFor(() => expect(participant.publishTrack).toHaveBeenCalled());
    const track = participant.publishTrack.mock
      .calls[0][0] as LocalVideoTrackMock;

    const disabling = videoInput.disableCamera();
    expect(track.stop).toHaveBeenCalled();
    expect(participant.unpublishTrack).not.toHaveBeenCalled();

    finishPublishing();
    await disabling;
    expect(participant.unpublishTrack).toHaveBeenCalledWith(track, true);
    await starting;
    expect(participant.getTrackPublications()).toHaveLength(0);
    expect(videoInput.isCameraEnabled).toBe(false);
    expect(onStarted).not.toHaveBeenCalled();
    expect(onFailed).not.toHaveBeenCalled();
  });

  it("does not report FAILED when publishing fails after a stop", async () => {
    const { videoInput, participant } = setup();
    let failPublishing = (_error: Error) => {};
    participant.publishTrack.mockImplementationOnce(
      () =>
        new Promise<void>((_resolve, reject) => {
          failPublishing = reject;
        }),
    );
    const onFailed = vi.fn();
    videoInput.on(VideoInputEvent.FAILED, onFailed);

    const starting = videoInput.enableCamera();
    await vi.waitFor(() => expect(participant.publishTrack).toHaveBeenCalled());
    const disabling = videoInput.disableCamera();
    failPublishing(new Error("track ended"));

    await expect(starting).resolves.toBeUndefined();
    await disabling;
    expect(onFailed).not.toHaveBeenCalled();
  });

  it("starts again when re-enabled while the first start is capturing", async () => {
    const { videoInput, participant } = setup();
    let finishFirstCapture = () => {};
    const firstTrack = new LocalVideoTrackMock();
    createLocalVideoTrack.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishFirstCapture = () => resolve(firstTrack);
        }),
    );

    const first = videoInput.enableCamera();
    await videoInput.disableCamera();
    await videoInput.enableCamera();

    expect(videoInput.isCameraEnabled).toBe(true);
    finishFirstCapture();
    await first;

    expect(firstTrack.stop).toHaveBeenCalled();
    expect(participant.publishTrack).toHaveBeenCalledTimes(1);
    expect(participant.publishTrack.mock.calls[0][0]).not.toBe(firstTrack);
    expect(videoInput.isCameraEnabled).toBe(true);
  });

  it("starts again when re-enabled while the first start is publishing", async () => {
    const { videoInput, participant } = setup();
    let finishFirstPublish = () => {};
    participant.publishTrack.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finishFirstPublish = resolve;
        }),
    );

    const first = videoInput.enableCamera();
    await vi.waitFor(() => expect(participant.publishTrack).toHaveBeenCalled());
    const firstTrack = participant.publishTrack.mock
      .calls[0][0] as LocalVideoTrackMock;
    const disabling = videoInput.disableCamera();
    finishFirstPublish();
    await disabling;
    await videoInput.enableCamera();
    await first;

    const secondTrack = participant.publishTrack.mock
      .calls[1][0] as LocalVideoTrackMock;
    expect(firstTrack.stop).toHaveBeenCalled();
    expect(secondTrack).not.toBe(firstTrack);
    expect(participant.getTrackPublications()).toHaveLength(1);
    expect(videoInput.isCameraEnabled).toBe(true);
  });

  it("keeps a camera re-enabled while an earlier stop is still waiting", async () => {
    const { videoInput, participant } = setup();
    let finishFirstPublish = () => {};
    participant.publishTrack.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finishFirstPublish = resolve;
        }),
    );

    const first = videoInput.enableCamera();
    await vi.waitFor(() => expect(participant.publishTrack).toHaveBeenCalled());
    const firstTrack = participant.publishTrack.mock
      .calls[0][0] as LocalVideoTrackMock;
    const disabling = videoInput.disableCamera();
    await videoInput.enableCamera();
    const secondTrack = participant.publishTrack.mock
      .calls[1][0] as LocalVideoTrackMock;

    finishFirstPublish();
    await disabling;
    await first;

    expect(firstTrack.stop).toHaveBeenCalled();
    expect(secondTrack.stop).not.toHaveBeenCalled();
    expect(participant.unpublishTrack).not.toHaveBeenCalledWith(
      secondTrack,
      true,
    );
    expect(participant.getTrackPublications()).toHaveLength(1);
    expect(videoInput.isCameraEnabled).toBe(true);
    expect(videoInput.cameraTrack).toBe(secondTrack.mediaStreamTrack);
  });

  it("reports STOPPED before STARTED when re-enabled while unpublishing", async () => {
    const { videoInput, participant } = setup();
    await videoInput.enableCamera();
    let finishUnpublishing = () => {};
    participant.unpublishTrack.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finishUnpublishing = resolve;
        }),
    );
    const events: string[] = [];
    videoInput.on(VideoInputEvent.STOPPED, () => events.push("STOPPED"));
    videoInput.on(VideoInputEvent.STARTED, () => events.push("STARTED"));

    const disabling = videoInput.disableCamera();
    await videoInput.enableCamera();
    finishUnpublishing();
    await disabling;

    expect(events).toEqual(["STOPPED", "STARTED"]);
    expect(videoInput.isCameraEnabled).toBe(true);
  });

  it("reports ENDED for a camera that ended while publishing", async () => {
    const { videoInput, participant } = setup();
    participant.publishTrack.mockImplementationOnce(async (track) => {
      (track as LocalVideoTrackMock).mediaStreamTrack.readyState = "ended";
    });
    const onStopped = vi.fn();
    videoInput.on(VideoInputEvent.STOPPED, onStopped);

    await videoInput.enableCamera();

    const track = participant.publishTrack.mock
      .calls[0][0] as LocalVideoTrackMock;
    expect(videoInput.isCameraEnabled).toBe(false);
    expect(videoInput.cameraTrack).toBeNull();
    expect(onStopped).toHaveBeenCalledWith(
      VideoInputSource.CAMERA,
      VideoInputStopReason.ENDED,
    );
    await vi.waitFor(() =>
      expect(participant.unpublishTrack).toHaveBeenCalledWith(track, true),
    );
    expect(track.stop).toHaveBeenCalled();
  });

  it("reports ENDED when the browser ends the camera track", async () => {
    const { videoInput, participant } = setup();
    await videoInput.enableCamera();
    const track = participant.publishTrack.mock
      .calls[0][0] as LocalVideoTrackMock;
    const onStopped = vi.fn();
    videoInput.on(VideoInputEvent.STOPPED, onStopped);

    track._triggerEnded();
    await vi.waitFor(() => expect(onStopped).toHaveBeenCalled());

    expect(onStopped).toHaveBeenCalledWith(
      VideoInputSource.CAMERA,
      VideoInputStopReason.ENDED,
    );
    expect(participant.unpublishTrack).toHaveBeenCalledWith(track, true);
    expect(videoInput.isCameraEnabled).toBe(false);
  });
});

describe("screen share", () => {
  it("publishes up to 720p at 1 fps with a detail content hint", async () => {
    const { videoInput, participant } = setup();
    const onStarted = vi.fn();
    videoInput.on(VideoInputEvent.STARTED, onStarted);

    await videoInput.startScreenShare();

    expect(createLocalScreenTracks).toHaveBeenCalledWith({
      audio: false,
      resolution: { width: 1280, height: 720, frameRate: 1 },
    });
    expect(publishedOptions(participant)).toEqual({
      simulcast: false,
      source: Track.Source.ScreenShare,
      screenShareEncoding: { maxBitrate: 1_000_000, maxFramerate: 1 },
    });
    expect(videoInput.screenShareTrack?.contentHint).toBe("detail");
    expect(videoInput.isScreenSharing).toBe(true);
    expect(onStarted).toHaveBeenCalledWith(VideoInputSource.SCREEN_SHARE);
  });

  it("applies the session's screen share config", async () => {
    const room = new Room();
    room.state = ConnectionState.Connected;
    const videoInput = new VideoInput(room, {
      screenShare: { contentHint: "text", maxFramerate: 3 },
    });

    await videoInput.startScreenShare();

    expect(createLocalScreenTracks).toHaveBeenCalledWith({
      audio: false,
      resolution: { width: 1280, height: 720, frameRate: 3 },
    });
    expect(videoInput.screenShareTrack?.contentHint).toBe("text");
  });

  it("stops any extra track the browser returns", async () => {
    const { videoInput } = setup();
    const video = new LocalVideoTrackMock();
    const extra = new LocalVideoTrackMock();
    createLocalScreenTracks.mockResolvedValueOnce([video, extra]);

    await videoInput.startScreenShare();

    expect(extra.stop).toHaveBeenCalled();
    expect(video.stop).not.toHaveBeenCalled();
  });

  it("warns and keeps the share when it is already on", async () => {
    const { videoInput, participant } = setup();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await videoInput.startScreenShare();
    await videoInput.startScreenShare();
    expect(participant.publishTrack).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith("Screen share is already on");
    warn.mockRestore();
  });

  it("opens one picker when started twice, and both calls finish with it", async () => {
    const { videoInput, participant } = setup();

    await Promise.all([
      videoInput.startScreenShare(),
      videoInput.startScreenShare(),
    ]);

    expect(createLocalScreenTracks).toHaveBeenCalledTimes(1);
    expect(participant.publishTrack).toHaveBeenCalledTimes(1);
    expect(videoInput.isScreenSharing).toBe(true);
  });

  it("reports ENDED when the user clicks the browser's stop sharing", async () => {
    const { videoInput, participant } = setup();
    await videoInput.startScreenShare();
    const track = participant.publishTrack.mock
      .calls[0][0] as LocalVideoTrackMock;
    const onStopped = vi.fn();
    videoInput.on(VideoInputEvent.STOPPED, onStopped);

    track._triggerEnded();
    await vi.waitFor(() => expect(onStopped).toHaveBeenCalled());

    expect(onStopped).toHaveBeenCalledWith(
      VideoInputSource.SCREEN_SHARE,
      VideoInputStopReason.ENDED,
    );
    expect(videoInput.isScreenSharing).toBe(false);
  });

  it("stops the share on request", async () => {
    const { videoInput, participant } = setup();
    await videoInput.startScreenShare();
    const onStopped = vi.fn();
    videoInput.on(VideoInputEvent.STOPPED, onStopped);

    await videoInput.stopScreenShare();

    expect(participant.unpublishTrack).toHaveBeenCalledTimes(1);
    expect(onStopped).toHaveBeenCalledWith(
      VideoInputSource.SCREEN_SHARE,
      VideoInputStopReason.CLIENT_INITIATED,
    );
  });

  it("keeps a share restarted while an earlier stop is still waiting", async () => {
    const { videoInput, participant } = setup();
    let finishFirstPublish = () => {};
    participant.publishTrack.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finishFirstPublish = resolve;
        }),
    );

    const first = videoInput.startScreenShare();
    await vi.waitFor(() => expect(participant.publishTrack).toHaveBeenCalled());
    const stopping = videoInput.stopScreenShare();
    await videoInput.startScreenShare();
    const secondTrack = participant.publishTrack.mock
      .calls[1][0] as LocalVideoTrackMock;

    finishFirstPublish();
    await stopping;
    await first;

    expect(secondTrack.stop).not.toHaveBeenCalled();
    expect(participant.getTrackPublications()).toHaveLength(1);
    expect(videoInput.isScreenSharing).toBe(true);
  });

  it("reports ENDED for a share stopped from the browser while publishing", async () => {
    const { videoInput, participant } = setup();
    participant.publishTrack.mockImplementationOnce(async (track) => {
      // The user clicked "Stop sharing" before publishing finished.
      const video = track as LocalVideoTrackMock;
      video.mediaStreamTrack.readyState = "ended";
      video._triggerEnded();
    });
    const onStopped = vi.fn();
    videoInput.on(VideoInputEvent.STOPPED, onStopped);

    await videoInput.startScreenShare();

    expect(videoInput.isScreenSharing).toBe(false);
    expect(videoInput.screenShareTrack).toBeNull();
    expect(onStopped).toHaveBeenCalledTimes(1);
    expect(onStopped).toHaveBeenCalledWith(
      VideoInputSource.SCREEN_SHARE,
      VideoInputStopReason.ENDED,
    );
    await vi.waitFor(() =>
      expect(participant.getTrackPublications()).toHaveLength(0),
    );
  });

  it("emits FAILED when the user closes the picker", async () => {
    const { videoInput } = setup();
    const cancelled = new DOMException("cancelled", "NotAllowedError");
    createLocalScreenTracks.mockRejectedValueOnce(cancelled);
    const onFailed = vi.fn();
    videoInput.on(VideoInputEvent.FAILED, onFailed);

    await expect(videoInput.startScreenShare()).rejects.toBe(cancelled);

    expect(onFailed).toHaveBeenCalledWith(
      VideoInputSource.SCREEN_SHARE,
      cancelled,
    );
  });
});

describe("stop", () => {
  it("unpublishes camera and screen share together", async () => {
    const { videoInput, participant } = setup();
    await videoInput.enableCamera();
    await videoInput.startScreenShare();
    const [camera, screen] = participant.publishTrack.mock.calls.map(
      (call) => call[0] as LocalVideoTrackMock,
    );
    const onStopped = vi.fn();
    videoInput.on(VideoInputEvent.STOPPED, onStopped);

    await videoInput.stop();

    expect(participant.unpublishTrack).toHaveBeenCalledWith(camera, true);
    expect(participant.unpublishTrack).toHaveBeenCalledWith(screen, true);
    expect(participant.getTrackPublications()).toHaveLength(0);
    expect(camera.stop).toHaveBeenCalled();
    expect(screen.stop).toHaveBeenCalled();
    expect(onStopped).toHaveBeenCalledTimes(2);
    expect(videoInput.isCameraEnabled).toBe(false);
    expect(videoInput.isScreenSharing).toBe(false);
  });

  it("leaves one camera publication after stop and enable", async () => {
    const { videoInput, participant } = setup();
    await videoInput.enableCamera();
    await videoInput.stop();
    await videoInput.enableCamera();

    expect(participant.getTrackPublications()).toHaveLength(1);
  });

  it("stops the tracks without unpublishing when the session ends", async () => {
    const { videoInput, participant } = setup();
    await videoInput.enableCamera();
    await videoInput.startScreenShare();
    const [camera, screen] = participant.publishTrack.mock.calls.map(
      (call) => call[0] as LocalVideoTrackMock,
    );
    const onStopped = vi.fn();
    videoInput.on(VideoInputEvent.STOPPED, onStopped);

    videoInput.stopTracks();

    expect(participant.unpublishTrack).not.toHaveBeenCalled();
    expect(camera.stop).toHaveBeenCalled();
    expect(screen.stop).toHaveBeenCalled();
    expect(onStopped).toHaveBeenCalledTimes(2);
    expect(videoInput.isCameraEnabled).toBe(false);
    expect(videoInput.isScreenSharing).toBe(false);
  });

  it("does not report ENDED for a track it stopped itself", async () => {
    const { videoInput, participant } = setup();
    await videoInput.enableCamera();
    const track = participant.publishTrack.mock
      .calls[0][0] as LocalVideoTrackMock;
    videoInput.stopTracks();
    const onStopped = vi.fn();
    videoInput.on(VideoInputEvent.STOPPED, onStopped);

    track._triggerEnded();

    expect(onStopped).not.toHaveBeenCalled();
  });

  it("stops the track without unpublishing once the room is gone", async () => {
    const { room, videoInput, participant } = setup();
    await videoInput.enableCamera();
    const track = participant.publishTrack.mock
      .calls[0][0] as LocalVideoTrackMock;
    room.state = ConnectionState.Disconnected;

    await videoInput.disableCamera();

    expect(participant.unpublishTrack).not.toHaveBeenCalled();
    expect(track.stop).toHaveBeenCalled();
  });
});
