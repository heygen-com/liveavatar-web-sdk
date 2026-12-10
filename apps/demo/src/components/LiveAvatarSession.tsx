"use client";

import React, { useEffect, useRef, useState } from "react";
import {
  LiveAvatarContextProvider,
  useSession,
  useTextChat,
  useVoiceChat,
  useChatHistory,
  useMicrophoneDevices,
  useVideoInput,
} from "../liveavatar";
import { SessionState, VoiceChatConfig } from "@heygen/liveavatar-web-sdk";
import { useAvatarActions } from "../liveavatar/useAvatarActions";
import { useLiveAvatarContext } from "../liveavatar/context";
import { VisualsPanel } from "../visuals/VisualsPanel";
import { SessionMode } from "./LiveAvatarDemo";

const StatusDot: React.FC<{ active: boolean; label: string }> = ({
  active,
  label,
}) => (
  <div className="flex items-center gap-1.5 text-xs text-gray-400">
    <div
      className={`w-2 h-2 rounded-full ${active ? "bg-green-400" : "bg-gray-600"}`}
    />
    {label}
  </div>
);

const ActionButton: React.FC<{
  onClick: () => void;
  disabled?: boolean;
  variant?: "primary" | "secondary" | "danger";
  size?: "sm" | "md";
  children: React.ReactNode;
}> = ({ onClick, disabled, variant = "secondary", size = "md", children }) => {
  const base =
    "font-medium rounded-lg transition-all disabled:opacity-40 disabled:cursor-not-allowed";
  const sizes = {
    sm: "px-4 py-2 text-sm",
    md: "px-5 py-2.5 text-sm",
  };
  const variants = {
    primary: "bg-white text-black hover:bg-gray-100 active:bg-gray-200",
    secondary:
      "bg-white/10 text-white border border-white/10 hover:bg-white/15 active:bg-white/20",
    danger:
      "bg-red-500/10 text-red-400 border border-red-500/20 hover:bg-red-500/20 active:bg-red-500/30",
  };

  return (
    <button
      onClick={onClick}
      disabled={disabled}
      className={`${base} ${sizes[size]} ${variants[variant]}`}
    >
      {children}
    </button>
  );
};

const VideoPreview: React.FC<{ track: MediaStreamTrack; label: string }> = ({
  track,
  label,
}) => {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    if (ref.current) {
      ref.current.srcObject = new MediaStream([track]);
    }
  }, [track]);
  return (
    <div className="flex flex-col items-center gap-1">
      <video
        ref={ref}
        autoPlay
        muted
        playsInline
        className="h-20 rounded-md border border-white/10 bg-black"
      />
      <span className="text-[10px] text-gray-500">{label}</span>
    </div>
  );
};

const LiveAvatarSessionComponent: React.FC<{
  mode: SessionMode;
  onSessionStopped: () => void;
  hasVoiceChat: boolean;
}> = ({ mode, onSessionStopped, hasVoiceChat }) => {
  const [message, setMessage] = useState("");
  const {
    sessionState,
    isStreamReady,
    startSession,
    stopSession,
    connectionQuality,
    keepAlive,
    attachElement,
  } = useSession();
  const {
    isAvatarTalking,
    isUserTalking,
    isMuted,
    isActive,
    isLoading,
    start,
    stop,
    mute,
    unmute,
    startPushToTalk,
    stopPushToTalk,
    error: voiceChatError,
  } = useVoiceChat();

  const { devices, selectedDeviceId, selectDevice } = useMicrophoneDevices();
  const {
    cameraTrack,
    screenShareTrack,
    isCameraLoading,
    isScreenShareLoading,
    toggleCamera,
    toggleScreenShare,
    error: videoInputError,
  } = useVideoInput();

  const avatarActionsMode = mode === "FULL_PTT" ? "FULL" : mode;
  const { interrupt, repeat, startListening, stopListening } =
    useAvatarActions(avatarActionsMode);

  const textChatMode = mode === "FULL_PTT" ? "FULL" : mode;
  const { sendMessage } = useTextChat(textChatMode);
  const chatMessages = useChatHistory();
  const { sessionRef } = useLiveAvatarContext();
  // Visual Packs prototype (LA-2565): add ?visuals to the URL to show the panel.
  const [showVisuals, setShowVisuals] = useState(false);
  // With ?visualPack the session was started with a pack; the plugin loads it from the session.
  const [sessionPack, setSessionPack] = useState(false);
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    setShowVisuals(params.has("visuals") || params.has("visualPack"));
    setSessionPack(params.has("visualPack"));
  }, []);
  const videoRef = useRef<HTMLVideoElement>(null);
  // Visual Packs: cards are drawn on this layer, over the avatar video.
  const visualsOverlayRef = useRef<HTMLDivElement>(null);
  const chatEndRef = useRef<HTMLDivElement>(null);
  const [videoHeight, setVideoHeight] = useState<number>(0);

  useEffect(() => {
    if (sessionState === SessionState.DISCONNECTED) {
      onSessionStopped();
    }
  }, [sessionState, onSessionStopped]);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [chatMessages]);

  useEffect(() => {
    const el = videoRef.current;
    if (!el) return;
    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) {
        setVideoHeight(entry.contentRect.height);
      }
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [isStreamReady]);

  useEffect(() => {
    if (isStreamReady && videoRef.current) {
      attachElement(videoRef.current);
    }
  }, [attachElement, isStreamReady]);

  useEffect(() => {
    if (sessionState === SessionState.INACTIVE) {
      startSession();
    }
  }, [startSession, sessionState]);

  const qualityColor =
    connectionQuality === "GOOD"
      ? "text-green-400"
      : connectionQuality === "BAD"
        ? "text-red-400"
        : "text-gray-500";

  return (
    <div className="w-full max-w-[1400px] h-full flex flex-col gap-4 py-4">
      {/* Video + Chat row */}
      <div className="w-full flex flex-row items-start justify-center gap-4">
        <div className="relative overflow-hidden rounded-lg flex flex-col items-center justify-center bg-black">
          <video
            ref={videoRef}
            autoPlay
            playsInline
            className={`w-full h-full object-contain transition-opacity ${
              sessionState === SessionState.CONNECTED
                ? "opacity-100"
                : "opacity-0"
            }`}
          />
          {showVisuals && (
            <div
              ref={visualsOverlayRef}
              className="pointer-events-none absolute inset-0"
            />
          )}
          {sessionState !== SessionState.CONNECTED && (
            <div className="absolute inset-0 flex items-center justify-center text-white/70 text-sm">
              Waiting for avatar and agent to join…
            </div>
          )}
          {/* Overlay status badges */}
          <div className="absolute top-3 left-3 flex items-center gap-2">
            <div className="flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-black/60 backdrop-blur-sm">
              <div
                className={`w-2 h-2 rounded-full ${
                  sessionState === SessionState.CONNECTED
                    ? "bg-green-400"
                    : sessionState === SessionState.CONNECTING
                      ? "bg-yellow-400 animate-pulse"
                      : "bg-gray-500"
                }`}
              />
              <span className="text-xs text-white/70 font-medium uppercase tracking-wider">
                {sessionState}
              </span>
            </div>
            <span
              className={`text-xs font-medium uppercase tracking-wider px-3 py-1.5 rounded-full bg-black/60 backdrop-blur-sm ${qualityColor}`}
            >
              {connectionQuality}
            </span>
          </div>
          {/* Talking indicators */}
          <div className="absolute bottom-3 left-3 flex items-center gap-2">
            {(mode === "FULL" || mode === "FULL_PTT") && (
              <div
                className={`flex items-center gap-1.5 px-3 py-1.5 rounded-full backdrop-blur-sm transition-colors ${
                  isUserTalking
                    ? "bg-blue-500/30 border border-blue-400/30"
                    : "bg-black/40"
                }`}
              >
                <div
                  className={`w-2 h-2 rounded-full transition-colors ${isUserTalking ? "bg-blue-400 animate-pulse" : "bg-gray-500"}`}
                />
                <span className="text-xs text-white/70 font-medium">You</span>
              </div>
            )}
            <div
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-full backdrop-blur-sm transition-colors ${
                isAvatarTalking
                  ? "bg-purple-500/30 border border-purple-400/30"
                  : "bg-black/40"
              }`}
            >
              <div
                className={`w-2 h-2 rounded-full transition-colors ${isAvatarTalking ? "bg-purple-400 animate-pulse" : "bg-gray-500"}`}
              />
              <span className="text-xs text-white/70 font-medium">Avatar</span>
            </div>
          </div>
          {/* Stop button */}
          <button
            className="absolute bottom-3 right-3 px-4 py-2 text-sm font-medium rounded-lg bg-red-500/80 text-white hover:bg-red-500 backdrop-blur-sm transition-colors"
            onClick={() => stopSession()}
          >
            End Session
          </button>
        </div>

        {showVisuals && (
          <VisualsPanel
            sessionRef={sessionRef}
            height={videoHeight}
            fromSession={sessionPack}
            overlayRef={visualsOverlayRef}
          />
        )}

        {/* Chat History */}
        {(mode === "FULL" || mode === "FULL_PTT") && (
          <div
            className="w-[350px] shrink-0 overflow-hidden border border-white/10 rounded-lg bg-white/5 flex flex-col"
            style={{ height: videoHeight > 0 ? videoHeight : 400 }}
          >
            <div className="px-4 py-3 border-b border-white/10 shrink-0">
              <p className="font-medium text-sm text-white">Chat</p>
            </div>
            <div
              className="flex-1 overflow-y-auto p-3 flex flex-col gap-2"
              style={{ scrollbarWidth: "none" }}
            >
              {chatMessages.length === 0 && (
                <p className="text-gray-500 text-xs text-center mt-8">
                  Transcriptions will appear here
                </p>
              )}
              {chatMessages.map((msg, i) => (
                <div
                  key={i}
                  className={`flex ${msg.sender === "user" ? "justify-end" : "justify-start"}`}
                >
                  <div
                    className={`max-w-[85%] px-3 py-2 rounded-lg text-sm ${
                      msg.sender === "user"
                        ? "bg-blue-500/20 text-blue-100 border border-blue-500/10"
                        : "bg-white/10 text-gray-200 border border-white/5"
                    }`}
                  >
                    <span className="font-medium text-xs uppercase tracking-wider opacity-50 block mb-0.5">
                      {msg.sender === "user" ? "You" : "Avatar"}
                    </span>
                    <p className="leading-relaxed">{msg.message}</p>
                  </div>
                </div>
              ))}
              <div ref={chatEndRef} />
            </div>
            <div className="shrink-0 px-3 py-3 border-t border-white/10 flex flex-col gap-2">
              <input
                type="text"
                value={message}
                onChange={(e) => setMessage(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && message.trim()) {
                    sendMessage(message);
                    setMessage("");
                  }
                }}
                placeholder="Type a message..."
                className="w-full px-4 py-2 rounded-lg bg-white/5 text-white text-sm border border-white/10 focus:outline-none focus:border-white/30 placeholder-gray-500 transition-colors"
              />
              <div className="flex items-center gap-2">
                <ActionButton
                  onClick={() => {
                    sendMessage(message);
                    setMessage("");
                  }}
                  variant="primary"
                  size="sm"
                >
                  Send
                </ActionButton>
                <ActionButton
                  onClick={() => {
                    repeat(message);
                    setMessage("");
                  }}
                  size="sm"
                >
                  Repeat
                </ActionButton>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Controls */}
      <div className="w-full flex flex-col items-center gap-3">
        {voiceChatError && (
          <p className="text-red-400 text-xs bg-red-500/10 border border-red-500/20 px-3 py-1.5 rounded-lg">
            {voiceChatError}
          </p>
        )}

        {/* Microphone Selection */}
        {hasVoiceChat && devices.length > 1 && (
          <div className="flex items-center gap-2">
            <label className="text-xs text-gray-400">Microphone:</label>
            <select
              value={selectedDeviceId ?? ""}
              onChange={(e) => selectDevice(e.target.value)}
              className="px-3 py-1.5 rounded-lg bg-white/5 text-white text-sm border border-white/10 focus:outline-none focus:border-white/30 transition-colors"
            >
              {devices.map((device) => (
                <option key={device.deviceId} value={device.deviceId}>
                  {device.label}
                </option>
              ))}
            </select>
          </div>
        )}

        {/* Voice Chat */}
        {mode === "FULL" && (
          <div className="flex items-center gap-2">
            <StatusDot active={isActive} label="Voice Chat" />
            <ActionButton
              onClick={() => (isActive ? stop() : start())}
              disabled={isLoading}
              variant={isActive ? "danger" : "primary"}
              size="sm"
            >
              {isLoading
                ? "Loading..."
                : isActive
                  ? "Stop Voice Chat"
                  : "Start Voice Chat"}
            </ActionButton>
            {isActive && (
              <ActionButton
                onClick={() => (isMuted ? unmute() : mute())}
                size="sm"
                variant={isMuted ? "primary" : "secondary"}
              >
                {isMuted ? "Unmute" : "Mute"}
              </ActionButton>
            )}
          </div>
        )}

        {mode === "FULL_PTT" && (
          <div className="flex items-center gap-2">
            <ActionButton
              onClick={() => {
                startListening();
                startPushToTalk();
              }}
              variant="primary"
              size="sm"
            >
              Push to Talk
            </ActionButton>
            <ActionButton
              onClick={() => {
                stopPushToTalk();
                stopListening();
              }}
              size="sm"
            >
              Release
            </ActionButton>
          </div>
        )}

        {/* Vision: camera and screen share (FULL sessions with vision on) */}
        {mode !== "LITE" && (
          <div className="flex flex-col items-center gap-2">
            <div className="flex items-center gap-2">
              <StatusDot active={!!cameraTrack} label="Camera" />
              <ActionButton
                onClick={toggleCamera}
                disabled={isCameraLoading}
                variant={cameraTrack ? "danger" : "secondary"}
                size="sm"
              >
                {isCameraLoading
                  ? "Loading..."
                  : cameraTrack
                    ? "Stop Camera"
                    : "Start Camera"}
              </ActionButton>
              <StatusDot active={!!screenShareTrack} label="Screen" />
              <ActionButton
                onClick={toggleScreenShare}
                disabled={isScreenShareLoading}
                variant={screenShareTrack ? "danger" : "secondary"}
                size="sm"
              >
                {isScreenShareLoading
                  ? "Loading..."
                  : screenShareTrack
                    ? "Stop Sharing"
                    : "Share Screen"}
              </ActionButton>
            </div>
            {(cameraTrack || screenShareTrack) && (
              <div className="flex items-center gap-2">
                {cameraTrack && (
                  <VideoPreview track={cameraTrack} label="Camera" />
                )}
                {screenShareTrack && (
                  <VideoPreview track={screenShareTrack} label="Screen" />
                )}
              </div>
            )}
            {videoInputError && (
              <p className="text-red-400 text-xs bg-red-500/10 border border-red-500/20 px-3 py-1.5 rounded-lg">
                {videoInputError}
              </p>
            )}
          </div>
        )}

        {/* Avatar Controls */}
        <div className="flex items-center gap-2">
          <ActionButton onClick={startListening} size="sm">
            Start Listening Pose
          </ActionButton>
          <ActionButton onClick={stopListening} size="sm">
            Stop Listening Pose
          </ActionButton>
          <ActionButton onClick={interrupt} size="sm">
            Interrupt
          </ActionButton>
          <ActionButton onClick={keepAlive} size="sm">
            Keep Alive
          </ActionButton>
        </div>

        {/* Text input for LITE mode (no chat panel) */}
        {mode === "LITE" && (
          <div className="flex items-center gap-2">
            <input
              type="text"
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && message.trim()) {
                  sendMessage(message);
                  setMessage("");
                }
              }}
              placeholder="Type a message..."
              className="w-[350px] px-4 py-2 rounded-lg bg-white/5 text-white text-sm border border-white/10 focus:outline-none focus:border-white/30 placeholder-gray-500 transition-colors"
            />
            <ActionButton
              onClick={() => {
                sendMessage(message);
                setMessage("");
              }}
              variant="primary"
              size="sm"
            >
              Send
            </ActionButton>
            <ActionButton
              onClick={() => {
                repeat(message);
                setMessage("");
              }}
              size="sm"
            >
              Repeat
            </ActionButton>
          </div>
        )}
      </div>
    </div>
  );
};

export const LiveAvatarSession: React.FC<{
  mode: SessionMode;
  sessionAccessToken: string;
  onSessionStopped: () => void;
  voiceChatConfig?: VoiceChatConfig;
}> = ({ mode, sessionAccessToken, onSessionStopped, voiceChatConfig = {} }) => {
  return (
    <LiveAvatarContextProvider
      sessionAccessToken={sessionAccessToken}
      voiceChatConfig={voiceChatConfig}
    >
      <LiveAvatarSessionComponent
        mode={mode}
        onSessionStopped={onSessionStopped}
        hasVoiceChat={!!voiceChatConfig}
      />
    </LiveAvatarContextProvider>
  );
};
