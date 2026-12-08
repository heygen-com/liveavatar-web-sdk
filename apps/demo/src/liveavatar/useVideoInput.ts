import { useCallback, useEffect, useState } from "react";
import { VideoInputEvent, VideoInputSource } from "@heygen/liveavatar-web-sdk";
import { useLiveAvatarContext } from "./context";

const describeError = (error: unknown, fallback: string): string => {
  if (error instanceof DOMException && error.name === "NotAllowedError") {
    return "Permission denied";
  }
  return error instanceof Error ? error.message : fallback;
};

export const useVideoInput = () => {
  const { sessionRef } = useLiveAvatarContext();
  const [cameraTrack, setCameraTrack] = useState<MediaStreamTrack | null>(null);
  const [screenShareTrack, setScreenShareTrack] =
    useState<MediaStreamTrack | null>(null);
  const [isCameraLoading, setIsCameraLoading] = useState(false);
  const [isScreenShareLoading, setIsScreenShareLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const videoInput = sessionRef.current?.videoInput;
    if (!videoInput) return;

    const sync = () => {
      setCameraTrack(videoInput.cameraTrack);
      setScreenShareTrack(videoInput.screenShareTrack);
    };
    const onFailed = (source: VideoInputSource, e: unknown) => {
      setError(`${source}: ${describeError(e, "failed to start")}`);
    };

    videoInput.on(VideoInputEvent.STARTED, sync);
    videoInput.on(VideoInputEvent.STOPPED, sync);
    videoInput.on(VideoInputEvent.TRACK_CHANGED, sync);
    videoInput.on(VideoInputEvent.FAILED, onFailed);
    sync();
    return () => {
      videoInput.off(VideoInputEvent.STARTED, sync);
      videoInput.off(VideoInputEvent.STOPPED, sync);
      videoInput.off(VideoInputEvent.TRACK_CHANGED, sync);
      videoInput.off(VideoInputEvent.FAILED, onFailed);
    };
  }, [sessionRef]);

  const toggleCamera = useCallback(async () => {
    const videoInput = sessionRef.current.videoInput;
    setError(null);
    if (videoInput.isCameraEnabled) {
      await videoInput.disableCamera();
      return;
    }
    setIsCameraLoading(true);
    try {
      await videoInput.enableCamera();
    } catch {
      // Reported through VideoInputEvent.FAILED.
    } finally {
      setIsCameraLoading(false);
    }
  }, [sessionRef]);

  const toggleScreenShare = useCallback(async () => {
    const videoInput = sessionRef.current.videoInput;
    setError(null);
    if (videoInput.isScreenSharing) {
      await videoInput.stopScreenShare();
      return;
    }
    setIsScreenShareLoading(true);
    try {
      await videoInput.startScreenShare();
    } catch {
      // Reported through VideoInputEvent.FAILED.
    } finally {
      setIsScreenShareLoading(false);
    }
  }, [sessionRef]);

  return {
    cameraTrack,
    screenShareTrack,
    isCameraLoading,
    isScreenShareLoading,
    toggleCamera,
    toggleScreenShare,
    error,
  };
};
