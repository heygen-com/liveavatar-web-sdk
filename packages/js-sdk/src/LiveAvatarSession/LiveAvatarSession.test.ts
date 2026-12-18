import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { LiveAvatarSession } from "./LiveAvatarSession";
import {
  SessionConfig,
  SessionDisconnectReason,
  SessionInfo,
  SessionState,
} from "./types";
import { mockFetch } from "../test/utils/mockFetch";
import { testContext } from "../test/utils/testContext";
import { AgentEventsEnum, CommandEventsEnum, SessionEvent } from "./events";
import { VoiceChatEvent, VoiceChatState } from "../VoiceChat";
import { VideoInputEvent, VideoInputStopReason } from "../VideoInput";
import {
  createLocalVideoTrack,
  LocalParticipantMock,
  LocalVideoTrackMock,
  LocalAudioTrackMock,
  createLocalAudioTrack,
} from "../test/mocks/Livekit";
import { mockWebSocket } from "../test/utils/mockWebSocket";
import {
  assertPluginGetPath,
  type SessionPlugin,
  type SessionPluginContext,
} from "./plugins";
import {
  API_URL,
  LIVEKIT_COMMAND_CHANNEL_TOPIC,
  SDK_VERSION,
  SDK_VERSION_HEADER,
} from "../const";
import {
  ConnectionQuality as LiveKitConnectionQuality,
  RoomEvent,
  type TrackPublication,
} from "livekit-client";
import { ConnectionQuality } from "../QualityIndicator";

beforeEach(() => {
  vi.resetAllMocks();
});

const sessionInfoMock: SessionInfo = {
  session_id: "mock-session-id",
  max_session_duration: null,
  livekit_url: "mock-livekit-url",
  livekit_client_token: "mock-livekit-client-token",
};

const setupLiveAvatarSession = ({
  sessionInfo,
  sessionConfig,
}: {
  sessionInfo: SessionInfo;
  sessionConfig?: SessionConfig;
}) => {
  testContext.sessionId = sessionInfo.session_id;
  mockFetch(
    {
      url: "/v1/sessions/start",
      method: "POST",
      response: {
        data: sessionInfo,
        code: 1000,
      },
    },
    {
      url: "/v1/sessions/stop",
      method: "POST",
      response: {
        code: 1000,
      },
    },
  );
  const session = new LiveAvatarSession("mock-session-token", sessionConfig);
  return session;
};

describe("LiveAvatarSession start", () => {
  it("starts the session and emits state changed events", async () => {
    const session = setupLiveAvatarSession({ sessionInfo: sessionInfoMock });
    const onStateChanged = vi.fn();
    session.on(SessionEvent.SESSION_STATE_CHANGED, onStateChanged);
    await session.start();
    expect(onStateChanged).toHaveBeenCalledTimes(2);
    expect(onStateChanged).toHaveBeenNthCalledWith(1, SessionState.CONNECTING);
    expect(onStateChanged).toHaveBeenNthCalledWith(2, SessionState.CONNECTED);
  });

  it("does not start the session when the session is already started", async () => {
    const session = setupLiveAvatarSession({ sessionInfo: sessionInfoMock });
    await session.start();
    const onStateChanged = vi.fn();
    session.on(SessionEvent.SESSION_STATE_CHANGED, onStateChanged);
    await session.start();
    expect(onStateChanged).not.toHaveBeenCalled();
    expect(session.state).toBe(SessionState.CONNECTED);
  });

  it("starts voice chat when voiceChat config is provided", async () => {
    const session = setupLiveAvatarSession({
      sessionInfo: sessionInfoMock,
      sessionConfig: { voiceChat: {} },
    });
    await session.start();
    expect(session.voiceChat.state).toBe(VoiceChatState.ACTIVE);
  });

  it("connects to web socket when websocket url is provided", async () => {
    mockWebSocket();
    const session = setupLiveAvatarSession({
      sessionInfo: {
        ...sessionInfoMock,
        ws_url: "mock-websocket-url",
      },
    });
    await session.start();
    expect(testContext.wsInstance.readyState).toBe(WebSocket.OPEN);
  });
});

describe("LiveAvatarSession disconnect", () => {
  it("emits session state changed and disconnect events when the session start fails", async () => {
    mockFetch(
      {
        url: "/v1/sessions/start",
        method: "POST",
        response: {
          code: 4000,
          message: "Session start failed",
        },
      },
      {
        url: "/v1/sessions/stop",
        method: "POST",
        response: {
          code: 1000,
        },
      },
    );
    const session = new LiveAvatarSession("mock-session-token");
    const onStateChanged = vi.fn();
    session.on(SessionEvent.SESSION_STATE_CHANGED, onStateChanged);
    const onDisconnected = vi.fn();
    session.on(SessionEvent.SESSION_DISCONNECTED, onDisconnected);
    try {
      await session.start();
    } catch (error) {
      expect(error).toBeDefined();
    }
    expect(onStateChanged).toHaveBeenCalledTimes(2);
    expect(onStateChanged).toHaveBeenNthCalledWith(1, SessionState.CONNECTING);
    expect(onStateChanged).toHaveBeenNthCalledWith(
      2,
      SessionState.DISCONNECTED,
    );
    expect(onDisconnected).toHaveBeenCalledWith(
      SessionDisconnectReason.SESSION_START_FAILED,
    );
  });

  it("reports SESSION_START_FAILED when the room fails to connect", async () => {
    const session = setupLiveAvatarSession({ sessionInfo: sessionInfoMock });
    const room = testContext.roomInstance;
    const error = new Error("could not establish pc connection");
    // Like LiveKit, a failed connect emits Disconnected before it rejects.
    room.connect.mockImplementationOnce(async () => {
      room.state = "connecting";
      room.state = "disconnected";
      room.emit(RoomEvent.Disconnected);
      throw error;
    });
    const onDisconnected = vi.fn();
    session.on(SessionEvent.SESSION_DISCONNECTED, onDisconnected);
    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => {});

    await expect(session.start()).rejects.toBe(error);

    expect(session.state).toBe(SessionState.DISCONNECTED);
    expect(onDisconnected).toHaveBeenLastCalledWith(
      SessionDisconnectReason.SESSION_START_FAILED,
    );
    expect(consoleError).toHaveBeenCalledWith("Session start failed:", error);
    consoleError.mockRestore();
  });

  it("disconnects the session when the session is stopped", async () => {
    const session = setupLiveAvatarSession({ sessionInfo: sessionInfoMock });
    const onStateChanged = vi.fn();
    session.on(SessionEvent.SESSION_STATE_CHANGED, onStateChanged);
    const onDisconnected = vi.fn();
    session.on(SessionEvent.SESSION_DISCONNECTED, onDisconnected);
    await session.start();
    await session.stop();
    expect(onStateChanged).toHaveBeenCalledTimes(4);
    expect(onStateChanged).toHaveBeenNthCalledWith(
      3,
      SessionState.DISCONNECTING,
    );
    expect(onStateChanged).toHaveBeenNthCalledWith(
      4,
      SessionState.DISCONNECTED,
    );
    expect(onDisconnected).toHaveBeenCalledWith(
      SessionDisconnectReason.CLIENT_INITIATED,
    );
  });

  it("disconnects the session when the room is disconnected", async () => {
    const session = setupLiveAvatarSession({ sessionInfo: sessionInfoMock });
    const onStateChanged = vi.fn();
    session.on(SessionEvent.SESSION_STATE_CHANGED, onStateChanged);
    const onDisconnected = vi.fn();
    session.on(SessionEvent.SESSION_DISCONNECTED, onDisconnected);
    await session.start();
    testContext.roomInstance._triggerDisconnected();
    expect(onStateChanged).toHaveBeenCalledTimes(3);
    expect(onStateChanged).toHaveBeenNthCalledWith(
      3,
      SessionState.DISCONNECTED,
    );
    expect(onDisconnected).toHaveBeenCalledWith(
      SessionDisconnectReason.UNKNOWN_REASON,
    );
  });

  it("disconnects the session when websocket is disconnected", async () => {
    mockWebSocket();
    const session = setupLiveAvatarSession({
      sessionInfo: { ...sessionInfoMock, ws_url: "mock-websocket-url" },
    });
    const onStateChanged = vi.fn();
    session.on(SessionEvent.SESSION_STATE_CHANGED, onStateChanged);
    const onDisconnected = vi.fn();
    session.on(SessionEvent.SESSION_DISCONNECTED, onDisconnected);
    await session.start();
    testContext.wsInstance._triggerClose({ code: 1000, reason: "test" });
    expect(onStateChanged).toHaveBeenCalledTimes(3);
    expect(onStateChanged).toHaveBeenNthCalledWith(
      3,
      SessionState.DISCONNECTED,
    );
    expect(onDisconnected).toHaveBeenCalledWith(
      SessionDisconnectReason.UNKNOWN_REASON,
    );
  });
});

describe("LiveAvatarSession keepAlive", () => {
  it("does not keep the session alive when the session is not started", async () => {
    mockFetch();
    const session = new LiveAvatarSession("mock-session-token");
    await session.keepAlive();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("keeps the session alive when the session is started", async () => {
    mockFetch(
      {
        url: "/v1/sessions/start",
        method: "POST",
        response: {
          code: 1000,
          data: sessionInfoMock,
        },
      },
      {
        url: "/v1/sessions/keep-alive",
        method: "POST",
        response: {
          code: 1000,
        },
      },
    );
    const session = new LiveAvatarSession("mock-session-token");
    await session.start();
    await session.keepAlive();
    expect(fetch).toHaveBeenCalledWith(`${API_URL}/v1/sessions/keep-alive`, {
      method: "POST",
      headers: {
        Authorization: "Bearer mock-session-token",
        "Content-Type": "application/json",
        [SDK_VERSION_HEADER]: SDK_VERSION,
      },
      credentials: "include",
    });
  });
});

describe("LiveAvatarSession autoKeepAlive", () => {
  const keepAliveMock = {
    url: "/v1/sessions/keep-alive",
    method: "POST",
    response: { code: 1000 },
  };
  const keepAliveCalls = () =>
    vi
      .mocked(fetch)
      .mock.calls.filter(([url]) =>
        String(url).endsWith("/v1/sessions/keep-alive"),
      ).length;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("does not send keep-alive requests by default", async () => {
    const session = setupLiveAvatarSession({ sessionInfo: sessionInfoMock });
    await session.start();
    await vi.advanceTimersByTimeAsync(60_000 * 3);
    expect(keepAliveCalls()).toBe(0);
  });

  it("sends a keep-alive request every minute when enabled", async () => {
    mockFetch(
      {
        url: "/v1/sessions/start",
        method: "POST",
        response: { code: 1000, data: sessionInfoMock },
      },
      keepAliveMock,
    );
    const session = new LiveAvatarSession("mock-session-token", {
      autoKeepAlive: true,
    });
    await session.start();
    expect(keepAliveCalls()).toBe(0);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(keepAliveCalls()).toBe(1);
    await vi.advanceTimersByTimeAsync(60_000 * 2);
    expect(keepAliveCalls()).toBe(3);
  });

  it("stops sending keep-alive requests after the session is stopped", async () => {
    mockFetch(
      {
        url: "/v1/sessions/start",
        method: "POST",
        response: { code: 1000, data: sessionInfoMock },
      },
      { url: "/v1/sessions/stop", method: "POST", response: { code: 1000 } },
      keepAliveMock,
    );
    const session = new LiveAvatarSession("mock-session-token", {
      autoKeepAlive: true,
    });
    await session.start();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(keepAliveCalls()).toBe(1);
    await session.stop();
    await vi.advanceTimersByTimeAsync(60_000 * 3);
    expect(keepAliveCalls()).toBe(1);
  });

  it("stops sending keep-alive requests after a server-initiated disconnect", async () => {
    mockFetch(
      {
        url: "/v1/sessions/start",
        method: "POST",
        response: { code: 1000, data: sessionInfoMock },
      },
      { url: "/v1/sessions/stop", method: "POST", response: { code: 1000 } },
      keepAliveMock,
    );
    const session = new LiveAvatarSession("mock-session-token", {
      autoKeepAlive: true,
    });
    await session.start();
    session.emit(AgentEventsEnum.SESSION_STOPPED, {
      event_type: AgentEventsEnum.SESSION_STOPPED,
      stop_reason: "mock",
    } as any);
    await vi.advanceTimersByTimeAsync(60_000 * 3);
    expect(keepAliveCalls()).toBe(0);
  });
});

describe("LiveAvatarSession command events", () => {
  const commandEvents = {
    message: {
      event_type: CommandEventsEnum.AVATAR_SPEAK_RESPONSE,
      text: "test",
    },
    repeat: {
      event_type: CommandEventsEnum.AVATAR_SPEAK_TEXT,
      text: "test",
    },
    startListening: {
      event_type: CommandEventsEnum.AVATAR_START_LISTENING,
    },
    stopListening: {
      event_type: CommandEventsEnum.AVATAR_STOP_LISTENING,
    },
    interrupt: {
      event_type: CommandEventsEnum.AVATAR_INTERRUPT,
    },
  };

  Object.entries(commandEvents).forEach(([key, event]) => {
    it(`sends ${key} command event via livekit data channel`, async () => {
      const session = setupLiveAvatarSession({ sessionInfo: sessionInfoMock });
      await session.start();
      if (key === "message" || key === "repeat") {
        session[key]((event as { text: string }).text);
      } else {
        (session[key as keyof LiveAvatarSession] as () => void)();
      }
      const participant = testContext.roomInstance.localParticipant;
      expect(participant.publishData).toHaveBeenCalledWith(
        expect.any(Uint8Array),
        {
          reliable: true,
          topic: LIVEKIT_COMMAND_CHANNEL_TOPIC,
        },
      );
      const publishedData = participant.publishData.mock.calls[0][0];
      const parsed = JSON.parse(new TextDecoder().decode(publishedData));
      expect(parsed).toMatchObject(event);
      if (key !== "interrupt") {
        expect(parsed.event_id).toEqual(expect.any(String));
      }
    });
  });

  const commandEventsToWebSocket = {
    interrupt: {
      type: "agent.interrupt",
    },
    startListening: {
      type: "agent.start_listening",
    },
    stopListening: {
      type: "agent.stop_listening",
    },
  };

  Object.entries(commandEventsToWebSocket).forEach(([key, event]) => {
    it(`sends ${key} command event via web socket`, async () => {
      mockWebSocket();
      const session = setupLiveAvatarSession({
        sessionInfo: { ...sessionInfoMock, ws_url: "mock-websocket-url" },
      });
      await session.start();
      (session[key as keyof LiveAvatarSession] as () => void)();
      const sendData = testContext.wsInstance.send.mock.calls[0][0];
      const parsedSendData = JSON.parse(sendData);
      expect(parsedSendData.type).toEqual(event.type);
    });
  });

  it("sends speak audio command event via web socket", async () => {
    mockWebSocket();
    const session = setupLiveAvatarSession({
      sessionInfo: { ...sessionInfoMock, ws_url: "mock-websocket-url" },
    });
    await session.start();
    session.repeatAudio("test");
    const sendData = testContext.wsInstance.send.mock.calls[0][0];
    const parsedSendData = JSON.parse(sendData);
    expect(parsedSendData.type).toEqual("agent.speak");
    expect(parsedSendData.audio).toEqual(btoa("test"));
    const lastEvent =
      testContext.wsInstance.send.mock.calls[
        testContext.wsInstance.send.mock.calls.length - 1
      ][0];
    const parsedLastEvent = JSON.parse(lastEvent);
    expect(parsedLastEvent.type).toEqual("agent.speak_end");
  });

  it("does not send unsupported command event via web socket", async () => {
    mockWebSocket();
    const session = setupLiveAvatarSession({
      sessionInfo: { ...sessionInfoMock, ws_url: "mock-websocket-url" },
    });
    await session.start();
    expect(() => session.message("test")).toThrow("Not permitted in LITE mode");
    expect(testContext.wsInstance.send).not.toHaveBeenCalled();
  });

  it("does not send command event when the session is not started", async () => {
    const session = setupLiveAvatarSession({ sessionInfo: sessionInfoMock });
    expect(() => session.message("test")).toThrow();
    expect(() => session.repeat("test")).toThrow();
    expect(() => session.startListening()).toThrow();
    expect(() => session.stopListening()).toThrow();
    expect(() => session.interrupt()).toThrow();
    expect(
      testContext.roomInstance.localParticipant.publishData,
    ).not.toHaveBeenCalled();
  });
});

describe("LiveAvatarSession server events", () => {
  it("emits avatar speak ended and speak started web socket event", async () => {
    mockWebSocket();
    const onSpeakStarted = vi.fn();
    const onSpeakEnded = vi.fn();
    const session = setupLiveAvatarSession({
      sessionInfo: { ...sessionInfoMock, ws_url: "mock-websocket-url" },
    });
    session.on(AgentEventsEnum.AVATAR_SPEAK_STARTED, onSpeakStarted);
    session.on(AgentEventsEnum.AVATAR_SPEAK_ENDED, onSpeakEnded);
    await session.start();

    testContext.wsInstance._triggerMessage({
      type: "agent.speak_started",
      event_id: "mock-event-id",
    });
    expect(onSpeakStarted).toHaveBeenCalledWith({
      event_type: AgentEventsEnum.AVATAR_SPEAK_STARTED,
      event_id: "mock-event-id",
    });

    testContext.wsInstance._triggerMessage({
      type: "agent.speak_ended",
      event_id: "mock-event-id",
    });
    expect(onSpeakEnded).toHaveBeenCalledWith({
      event_type: AgentEventsEnum.AVATAR_SPEAK_ENDED,
      event_id: "mock-event-id",
    });
  });

  it("does not emit unsupported socket event", async () => {
    mockWebSocket();
    const session = setupLiveAvatarSession({
      sessionInfo: { ...sessionInfoMock, ws_url: "mock-websocket-url" },
    });
    await session.start();
    session.emit = vi.fn();
    testContext.wsInstance._triggerMessage({
      type: "unsupported-event",
      event_id: "mock-event-id",
    });
    expect(session.emit).not.toHaveBeenCalled();
  });

  it("subscribes to track publications and emits session stream ready event", async () => {
    const session = setupLiveAvatarSession({
      sessionInfo: sessionInfoMock,
    });
    const onSessionStreamReady = vi.fn();
    session.on(SessionEvent.SESSION_STREAM_READY, onSessionStreamReady);
    await session.start();
    testContext.roomInstance._triggerTrackSubscribed("video");
    testContext.roomInstance._triggerTrackSubscribed("audio");
    expect(onSessionStreamReady).toHaveBeenCalledWith();
  });

  const livekitDataChannelEvents = {
    [AgentEventsEnum.USER_SPEAK_ENDED]: {
      event_type: AgentEventsEnum.USER_SPEAK_ENDED,
    },
    [AgentEventsEnum.USER_TRANSCRIPTION]: {
      event_type: AgentEventsEnum.USER_TRANSCRIPTION,
      text: "test",
    },
    [AgentEventsEnum.USER_TRANSCRIPTION_CHUNK]: {
      event_type: AgentEventsEnum.USER_TRANSCRIPTION_CHUNK,
      text: "test",
    },
    [AgentEventsEnum.AVATAR_TRANSCRIPTION]: {
      event_type: AgentEventsEnum.AVATAR_TRANSCRIPTION,
      text: "test",
    },
    [AgentEventsEnum.AVATAR_TRANSCRIPTION_CHUNK]: {
      event_type: AgentEventsEnum.AVATAR_TRANSCRIPTION_CHUNK,
      text: "test",
    },
    [AgentEventsEnum.AVATAR_SPEAK_STARTED]: {
      event_type: AgentEventsEnum.AVATAR_SPEAK_STARTED,
    },
    [AgentEventsEnum.AVATAR_SPEAK_ENDED]: {
      event_type: AgentEventsEnum.AVATAR_SPEAK_ENDED,
    },
  };

  for (const [key, event] of Object.entries(livekitDataChannelEvents)) {
    it(`emits ${key} livekit data channel event`, async () => {
      const session = setupLiveAvatarSession({
        sessionInfo: sessionInfoMock,
      });
      const onEvent = vi.fn();
      session.on(key as any, onEvent);
      await session.start();
      testContext.roomInstance._triggerDataReceived(event);
      expect(onEvent).toHaveBeenCalled();
    });
  }

  it("does not emit unsupported livekit data channel event", async () => {
    const session = setupLiveAvatarSession({
      sessionInfo: sessionInfoMock,
    });
    await session.start();
    session.emit = vi.fn();
    testContext.roomInstance._triggerDataReceived({
      event_type: "unsupported-event",
    });
    testContext.roomInstance._triggerDataReceived({});
    expect(session.emit).not.toHaveBeenCalled();
  });
});

describe("LiveAvatarSession voiceChat config", () => {
  it("starts voice chat with the microphone on when voiceChat is omitted", async () => {
    const session = setupLiveAvatarSession({ sessionInfo: sessionInfoMock });
    await session.start();
    expect(session.voiceChat.state).toBe(VoiceChatState.ACTIVE);
    expect(session.voiceChat.isMuted).toBe(false);
  });

  it("starts voice chat muted when defaultMuted is set", async () => {
    const session = setupLiveAvatarSession({
      sessionInfo: sessionInfoMock,
      sessionConfig: { voiceChat: { defaultMuted: true } },
    });
    await session.start();
    expect(session.voiceChat.state).toBe(VoiceChatState.ACTIVE);
    expect(session.voiceChat.isMuted).toBe(true);
  });

  it("migrates deprecated `voiceChat: true` to an empty config with a warning", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const session = setupLiveAvatarSession({
      sessionInfo: sessionInfoMock,
      sessionConfig: { voiceChat: true } as unknown as SessionConfig,
    });
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining("`voiceChat: true` is deprecated"),
    );
    await session.start();
    expect(session.voiceChat.state).toBe(VoiceChatState.ACTIVE);
  });

  it("migrates deprecated `voiceChat: false` to a muted microphone with a warning", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const session = setupLiveAvatarSession({
      sessionInfo: sessionInfoMock,
      sessionConfig: { voiceChat: false } as unknown as SessionConfig,
    });
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining("`voiceChat: false` is deprecated"),
    );
    await session.start();
    expect(session.voiceChat.state).toBe(VoiceChatState.ACTIVE);
    expect(session.voiceChat.isMuted).toBe(true);
  });
});

describe("LiveAvatarSession microphone start", () => {
  // A microphone permission prompt the user leaves open.
  const holdMicrophone = () => {
    let open!: (track: LocalAudioTrackMock) => void;
    createLocalAudioTrack.mockImplementationOnce(
      () => new Promise((resolve) => (open = resolve)),
    );
    return (track: LocalAudioTrackMock) => open(track);
  };

  afterEach(() => {
    vi.useRealTimers();
  });

  it("does not start voice chat when autoStart is false", async () => {
    const session = setupLiveAvatarSession({
      sessionInfo: sessionInfoMock,
      sessionConfig: { voiceChat: { autoStart: false } },
    });
    await session.start();
    expect(session.state).toBe(SessionState.CONNECTED);
    expect(session.voiceChat.state).toBe(VoiceChatState.INACTIVE);
    expect(createLocalAudioTrack).not.toHaveBeenCalled();

    await session.voiceChat.start();
    expect(session.voiceChat.state).toBe(VoiceChatState.ACTIVE);
  });

  it("connects after 10 seconds when the microphone prompt stays open", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    holdMicrophone();
    const session = setupLiveAvatarSession({ sessionInfo: sessionInfoMock });

    const starting = session.start();
    await vi.waitFor(() => expect(createLocalAudioTrack).toHaveBeenCalled());
    expect(session.state).toBe(SessionState.CONNECTING);
    await vi.advanceTimersByTimeAsync(10_000);
    await starting;

    expect(session.state).toBe(SessionState.CONNECTED);
    expect(session.voiceChat.state).toBe(VoiceChatState.STARTING);
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining("still starting"),
    );
  });

  it("stops while the microphone prompt is open and releases the microphone", async () => {
    const release = holdMicrophone();
    const session = setupLiveAvatarSession({ sessionInfo: sessionInfoMock });
    const onDisconnected = vi.fn();
    session.on(SessionEvent.SESSION_DISCONNECTED, onDisconnected);

    const starting = session.start();
    await vi.waitFor(() => expect(createLocalAudioTrack).toHaveBeenCalled());
    await session.stop();

    expect(session.state).toBe(SessionState.DISCONNECTED);
    expect(onDisconnected).toHaveBeenCalledTimes(1);
    expect(onDisconnected).toHaveBeenCalledWith(
      SessionDisconnectReason.CLIENT_INITIATED,
    );
    expect(fetch).toHaveBeenCalledWith(
      `${API_URL}/v1/sessions/stop`,
      expect.anything(),
    );

    const track = new LocalAudioTrackMock();
    release(track);
    await expect(starting).rejects.toThrow("ended while it was starting");
    expect(track.stop).toHaveBeenCalled();
    expect(onDisconnected).toHaveBeenCalledTimes(1);
  });
});

describe("LiveAvatarSession rtcConfig", () => {
  it("passes rtcConfig to the LiveKit room connection", async () => {
    const rtcConfig: RTCConfiguration = {
      iceServers: [{ urls: "turns:turn.example.com:443" }],
      iceTransportPolicy: "relay",
    };
    const session = setupLiveAvatarSession({
      sessionInfo: sessionInfoMock,
      sessionConfig: { rtcConfig },
    });
    await session.start();
    expect(testContext.roomInstance.connect).toHaveBeenCalledWith(
      sessionInfoMock.livekit_url,
      sessionInfoMock.livekit_client_token,
      { rtcConfig },
    );
  });

  it("leaves LiveKit's configuration in place when rtcConfig is omitted", async () => {
    const session = setupLiveAvatarSession({ sessionInfo: sessionInfoMock });
    await session.start();
    expect(testContext.roomInstance.connect).toHaveBeenCalledWith(
      sessionInfoMock.livekit_url,
      sessionInfoMock.livekit_client_token,
      { rtcConfig: undefined },
    );
  });
});

describe("LiveAvatarSession stop", () => {
  it("stops and cleans up the session", async () => {
    mockWebSocket();
    const session = setupLiveAvatarSession({
      sessionInfo: { ...sessionInfoMock, ws_url: "mock-websocket-url" },
      sessionConfig: { voiceChat: {} },
    });
    const onConnectionQualityChanged = vi.fn();
    session.on(
      SessionEvent.SESSION_CONNECTION_QUALITY_CHANGED,
      onConnectionQualityChanged,
    );
    const onVoiceChatStateChanged = vi.fn();
    session.voiceChat.on(VoiceChatEvent.STATE_CHANGED, onVoiceChatStateChanged);
    await session.start();
    await session.stop();

    expect(session.state).toBe(SessionState.DISCONNECTED);
    expect(session.voiceChat.state).toBe(VoiceChatState.INACTIVE);
    expect(onConnectionQualityChanged).toHaveBeenCalledWith(
      ConnectionQuality.UNKNOWN,
    );
    expect(onVoiceChatStateChanged).toHaveBeenCalledWith(
      VoiceChatState.INACTIVE,
    );
    expect(testContext.roomInstance.disconnect).toHaveBeenCalled();
    expect(testContext.wsInstance.close).toHaveBeenCalled();
    expect(fetch).toHaveBeenCalledWith(`${API_URL}/v1/sessions/stop`, {
      method: "POST",
      headers: {
        Authorization: "Bearer mock-session-token",
        "Content-Type": "application/json",
        [SDK_VERSION_HEADER]: SDK_VERSION,
      },
      credentials: "include",
    });
  });
});

describe("LiveAvatarSession connection quality", () => {
  it("emits connection quality changed event", async () => {
    const session = setupLiveAvatarSession({ sessionInfo: sessionInfoMock });
    const onConnectionQualityChanged = vi.fn();
    session.on(
      SessionEvent.SESSION_CONNECTION_QUALITY_CHANGED,
      onConnectionQualityChanged,
    );
    await session.start();
    testContext.roomInstance._triggerConnectionQualityChanged(
      LiveKitConnectionQuality.Good,
    );
    expect(session.connectionQuality).toBe(ConnectionQuality.GOOD);
    expect(onConnectionQualityChanged).toHaveBeenCalledWith(
      ConnectionQuality.GOOD,
    );
  });
});

describe("LiveAvatarSession server-initiated stop", () => {
  it("disconnects when session.stopped event is received via data channel", async () => {
    const session = setupLiveAvatarSession({ sessionInfo: sessionInfoMock });
    const onStateChanged = vi.fn();
    session.on(SessionEvent.SESSION_STATE_CHANGED, onStateChanged);
    const onDisconnected = vi.fn();
    session.on(SessionEvent.SESSION_DISCONNECTED, onDisconnected);
    const onSessionStopped = vi.fn();
    session.on(AgentEventsEnum.SESSION_STOPPED, onSessionStopped);
    await session.start();

    testContext.roomInstance._triggerDataReceived({
      event_type: AgentEventsEnum.SESSION_STOPPED,
      event_id: "stop-event-id",
      stop_reason: "session_duration_exceeded",
    });

    expect(onSessionStopped).toHaveBeenCalledWith(
      expect.objectContaining({
        event_type: AgentEventsEnum.SESSION_STOPPED,
        stop_reason: "session_duration_exceeded",
      }),
    );
    expect(onDisconnected).toHaveBeenCalledWith(
      SessionDisconnectReason.SERVER_INITIATED,
    );
  });
});

describe("LiveAvatarSession new event types", () => {
  it("emits elevenlabs_agent_event via data channel", async () => {
    const session = setupLiveAvatarSession({ sessionInfo: sessionInfoMock });
    const onEvent = vi.fn();
    session.on(AgentEventsEnum.ELEVENLABS_AGENT_EVENT, onEvent);
    await session.start();

    testContext.roomInstance._triggerDataReceived({
      event_type: AgentEventsEnum.ELEVENLABS_AGENT_EVENT,
      event_id: "el-event-id",
      elevenlabs_event_type: "conversation.started",
      data: { agent_id: "abc123" },
    });

    expect(onEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        event_type: AgentEventsEnum.ELEVENLABS_AGENT_EVENT,
        elevenlabs_event_type: "conversation.started",
        data: { agent_id: "abc123" },
      }),
    );
  });

  it("emits user_speak_started via data channel", async () => {
    const session = setupLiveAvatarSession({ sessionInfo: sessionInfoMock });
    const onEvent = vi.fn();
    session.on(AgentEventsEnum.USER_SPEAK_STARTED, onEvent);
    await session.start();

    testContext.roomInstance._triggerDataReceived({
      event_type: AgentEventsEnum.USER_SPEAK_STARTED,
      event_id: "speak-start-id",
      source_event_id: "source-id",
    });

    expect(onEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        event_type: AgentEventsEnum.USER_SPEAK_STARTED,
        event_id: "speak-start-id",
        source_event_id: "source-id",
      }),
    );
  });
});

describe("LiveAvatarSession LITE-only session", () => {
  it("starts a LITE session with only websocket (no livekit)", async () => {
    mockWebSocket();
    const session = setupLiveAvatarSession({
      sessionInfo: {
        session_id: "lite-session-id",
        max_session_duration: null,
        ws_url: "mock-websocket-url",
      },
    });
    const onStateChanged = vi.fn();
    session.on(SessionEvent.SESSION_STATE_CHANGED, onStateChanged);
    await session.start();
    expect(onStateChanged).toHaveBeenCalledWith(SessionState.CONNECTED);
  });

  it("throws when repeat is called via websocket", async () => {
    mockWebSocket();
    const session = setupLiveAvatarSession({
      sessionInfo: { ...sessionInfoMock, ws_url: "mock-websocket-url" },
    });
    await session.start();
    expect(() => session.repeat("test")).toThrow("Not permitted in LITE mode");
  });

  it("throws when repeatAudio is called without websocket", async () => {
    const session = setupLiveAvatarSession({ sessionInfo: sessionInfoMock });
    await session.start();
    expect(() => session.repeatAudio("audio-data")).toThrow();
  });
});

describe("LiveAvatarSession edge cases", () => {
  it("ignores track subscriptions from non-heygen participants", async () => {
    const session = setupLiveAvatarSession({ sessionInfo: sessionInfoMock });
    const onStreamReady = vi.fn();
    session.on(SessionEvent.SESSION_STREAM_READY, onStreamReady);
    await session.start();

    // Trigger track from a non-heygen participant
    testContext.roomInstance.emit(
      RoomEvent.TrackSubscribed,
      { kind: "video", mediaStreamTrack: { kind: "video" } },
      null,
      { identity: "other-participant" },
    );
    testContext.roomInstance.emit(
      RoomEvent.TrackSubscribed,
      { kind: "audio", mediaStreamTrack: { kind: "audio" } },
      null,
      { identity: "other-participant" },
    );
    expect(onStreamReady).not.toHaveBeenCalled();
  });

  it("does not stop the session when already disconnected", async () => {
    const session = setupLiveAvatarSession({ sessionInfo: sessionInfoMock });
    const onStateChanged = vi.fn();
    session.on(SessionEvent.SESSION_STATE_CHANGED, onStateChanged);
    // session is INACTIVE, stop should be a no-op
    await session.stop();
    expect(onStateChanged).not.toHaveBeenCalled();
  });

  it("returns max session duration from session info", async () => {
    const session = setupLiveAvatarSession({
      sessionInfo: { ...sessionInfoMock, max_session_duration: 300 },
    });
    await session.start();
    expect(session.maxSessionDuration).toBe(300);
  });

  it("returns null max session duration when not set", () => {
    const session = setupLiveAvatarSession({ sessionInfo: sessionInfoMock });
    expect(session.maxSessionDuration).toBeNull();
  });
});

describe("SessionAPIClient error handling", () => {
  it("handles HTTP error responses", async () => {
    mockFetch(
      {
        url: "/v1/sessions/start",
        method: "POST",
        response: {
          code: 4001,
          message: "Unauthorized",
        },
        status: 401,
      },
      {
        url: "/v1/sessions/stop",
        method: "POST",
        response: { code: 1000 },
      },
    );
    const session = new LiveAvatarSession("mock-session-token");
    await expect(session.start()).rejects.toThrow();
  });

  it("handles network errors", async () => {
    let callCount = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
      callCount++;
      if (callCount === 1) {
        // First call is startSession - reject with network error
        throw new Error("Network error");
      }
      // Subsequent calls (stopSession during cleanup) - return success
      return new Response(JSON.stringify({ code: 1000 }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });
    const session = new LiveAvatarSession("mock-session-token");
    await expect(session.start()).rejects.toThrow();
  });
});

describe("LiveAvatarSession custom url", () => {
  it("starts the session using custom API url", async () => {
    const URL = "https://test.com";
    mockFetch(
      {
        url: `${URL}/v1/sessions/start`,
        method: "POST",
        response: {
          code: 1000,
          data: sessionInfoMock,
        },
      },
      {
        url: `${URL}/v1/sessions/stop`,
        method: "POST",
        response: {
          code: 1000,
        },
      },
      {
        url: `${URL}/v1/sessions/keep-alive`,
        method: "POST",
        response: {
          code: 1000,
        },
      },
    );
    const session = new LiveAvatarSession("mock-session-token", {
      apiUrl: URL,
    });
    await session.start();
    expect(fetch).toHaveBeenCalledWith(
      `${URL}/v1/sessions/start`,
      expect.any(Object),
    );
    await session.keepAlive();
    expect(fetch).toHaveBeenCalledWith(
      `${URL}/v1/sessions/keep-alive`,
      expect.any(Object),
    );
    await session.stop();
    expect(fetch).toHaveBeenCalledWith(
      `${URL}/v1/sessions/stop`,
      expect.any(Object),
    );
  });
});

describe("LiveAvatarSession video config", () => {
  it("leaves the camera off when video is omitted", async () => {
    const session = setupLiveAvatarSession({ sessionInfo: sessionInfoMock });
    await session.start();
    expect(session.videoInput.isCameraEnabled).toBe(false);
  });

  it("turns the camera on at start with defaultCameraEnabled", async () => {
    const session = setupLiveAvatarSession({
      sessionInfo: sessionInfoMock,
      sessionConfig: {
        video: { defaultCameraEnabled: true, camera: { deviceId: "cam-1" } },
      },
    });
    await session.start();
    expect(session.state).toBe(SessionState.CONNECTED);
    expect(session.videoInput.isCameraEnabled).toBe(true);
    expect(createLocalVideoTrack).toHaveBeenCalledWith(
      expect.objectContaining({ deviceId: "cam-1" }),
    );
  });

  it("still connects when the camera is blocked", async () => {
    createLocalVideoTrack.mockRejectedValueOnce(
      new DOMException("denied", "NotAllowedError"),
    );
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const session = setupLiveAvatarSession({
      sessionInfo: sessionInfoMock,
      sessionConfig: { video: { defaultCameraEnabled: true } },
    });
    await session.start();
    expect(session.state).toBe(SessionState.CONNECTED);
    expect(session.videoInput.isCameraEnabled).toBe(false);
    expect(warn).toHaveBeenCalledWith(
      "Failed to turn the camera on (it may be unavailable or blocked):",
      expect.anything(),
    );
    warn.mockRestore();
  });

  it("stays disconnected when the room closes during the camera prompt", async () => {
    let answerPrompt = () => {};
    createLocalVideoTrack.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          answerPrompt = () => resolve(new LocalVideoTrackMock());
        }),
    );
    const session = setupLiveAvatarSession({
      sessionInfo: sessionInfoMock,
      sessionConfig: { video: { defaultCameraEnabled: true } },
    });
    const onDisconnected = vi.fn();
    session.on(SessionEvent.SESSION_DISCONNECTED, onDisconnected);
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => {});

    const starting = session.start();
    await vi.waitFor(() => expect(createLocalVideoTrack).toHaveBeenCalled());
    testContext.roomInstance._triggerDisconnected();
    answerPrompt();

    await expect(starting).rejects.toThrow(
      "The session ended while it was starting",
    );
    expect(session.state).toBe(SessionState.DISCONNECTED);
    expect(session.videoInput.isCameraEnabled).toBe(false);
    expect(onDisconnected).toHaveBeenCalledTimes(1);
    expect(onDisconnected).toHaveBeenCalledWith(
      SessionDisconnectReason.UNKNOWN_REASON,
    );
    expect(errorLog).not.toHaveBeenCalled();
    errorLog.mockRestore();
  });

  it("stays disconnected when the room closes while the camera publishes", async () => {
    const session = setupLiveAvatarSession({
      sessionInfo: sessionInfoMock,
      sessionConfig: { video: { defaultCameraEnabled: true } },
    });
    const participant = session["room"]
      .localParticipant as unknown as LocalParticipantMock;
    // Hold only the camera's publish; the microphone publishes first.
    let finishPublishing = () => {};
    let cameraTrack: LocalVideoTrackMock | null = null;
    participant.publishTrack.mockImplementation(async (track, options) => {
      participant.trackPublications.push({
        track,
        options,
      } as unknown as TrackPublication);
      if (track instanceof LocalVideoTrackMock) {
        cameraTrack = track;
        await new Promise<void>((resolve) => {
          finishPublishing = resolve;
        });
      }
    });
    const onDisconnected = vi.fn();
    session.on(SessionEvent.SESSION_DISCONNECTED, onDisconnected);

    const starting = session.start();
    await vi.waitFor(() => expect(cameraTrack).not.toBeNull());
    const track = cameraTrack as unknown as LocalVideoTrackMock;
    testContext.roomInstance._triggerDisconnected();
    expect(track.stop).toHaveBeenCalled();
    finishPublishing();

    await expect(starting).rejects.toThrow(
      "The session ended while it was starting",
    );
    expect(session.state).toBe(SessionState.DISCONNECTED);
    expect(session.videoInput.isCameraEnabled).toBe(false);
    expect(onDisconnected).toHaveBeenCalledTimes(1);
  });

  it("stops the camera when the session stops", async () => {
    const session = setupLiveAvatarSession({
      sessionInfo: sessionInfoMock,
      sessionConfig: { video: { defaultCameraEnabled: true } },
    });
    await session.start();
    const onStopped = vi.fn();
    session.videoInput.on(VideoInputEvent.STOPPED, onStopped);
    await session.stop();
    expect(session.videoInput.isCameraEnabled).toBe(false);
    expect(onStopped).toHaveBeenCalledWith(
      "CAMERA",
      VideoInputStopReason.CLIENT_INITIATED,
    );
  });
});

describe("LiveAvatarSession plugins", () => {
  const VISUAL_TOPIC = "agent-visual";

  const makePlugin = () => {
    const received: unknown[] = [];
    let context: SessionPluginContext | null = null;
    const plugin: SessionPlugin = {
      name: "test-plugin",
      attach: vi.fn((ctx: SessionPluginContext) => {
        context = ctx;
        ctx.onData(VISUAL_TOPIC, (payload) => received.push(payload));
      }),
      detach: vi.fn(),
    };
    return { plugin, received, getContext: () => context! };
  };

  it("delivers JSON on the plugin's topic and not to agent events", async () => {
    const session = setupLiveAvatarSession({ sessionInfo: sessionInfoMock });
    const { plugin, received } = makePlugin();
    session.use(plugin);
    await session.start();
    const emit = vi.spyOn(session, "emit");

    testContext.roomInstance._triggerDataReceived(
      { type: "visual.show", card: "plan_pro" },
      VISUAL_TOPIC,
    );

    expect(plugin.attach).toHaveBeenCalledTimes(1);
    expect(received).toEqual([{ type: "visual.show", card: "plan_pro" }]);
    expect(emit).not.toHaveBeenCalled();
  });

  it("still emits agent events on the server response topic", async () => {
    const session = setupLiveAvatarSession({ sessionInfo: sessionInfoMock });
    const { plugin, received } = makePlugin();
    session.use(plugin);
    await session.start();
    const onSpeakStarted = vi.fn();
    session.on(AgentEventsEnum.AVATAR_SPEAK_STARTED, onSpeakStarted);

    testContext.roomInstance._triggerDataReceived({
      event_type: AgentEventsEnum.AVATAR_SPEAK_STARTED,
      event_id: "e1",
    });

    expect(onSpeakStarted).toHaveBeenCalled();
    expect(received).toEqual([]);
  });

  it("publishes plugin messages on the plugin's topic", async () => {
    const session = setupLiveAvatarSession({ sessionInfo: sessionInfoMock });
    const { plugin, getContext } = makePlugin();
    session.use(plugin);
    await session.start();
    const publishData = (session as any).room.localParticipant
      .publishData as ReturnType<typeof vi.fn>;
    publishData.mockClear();

    await getContext().sendData(VISUAL_TOPIC, { type: "visual.rendered" });

    expect(publishData).toHaveBeenCalledTimes(1);
    const [bytes, opts] = publishData.mock.calls[0];
    expect(JSON.parse(new TextDecoder().decode(bytes))).toEqual({
      type: "visual.rendered",
    });
    expect(opts).toEqual({ reliable: true, topic: VISUAL_TOPIC });
  });

  it("rejects a plugin send that fails after publishing starts", async () => {
    const session = setupLiveAvatarSession({ sessionInfo: sessionInfoMock });
    const { plugin, getContext } = makePlugin();
    session.use(plugin);
    await session.start();
    const publishData = (session as any).room.localParticipant
      .publishData as ReturnType<typeof vi.fn>;
    publishData.mockImplementationOnce(() =>
      Promise.reject(new Error("send failed")),
    );

    await expect(
      getContext().sendData(VISUAL_TOPIC, { type: "visual.rendered" }),
    ).rejects.toThrow("send failed");
  });

  it("rejects, rather than throws, a plugin send before the room connects", async () => {
    const session = setupLiveAvatarSession({ sessionInfo: sessionInfoMock });
    const { plugin, getContext } = makePlugin();
    session.use(plugin);
    const publishData = (session as any).room.localParticipant
      .publishData as ReturnType<typeof vi.fn>;

    let sent: Promise<void> | undefined;
    expect(() => {
      sent = getContext().sendData(VISUAL_TOPIC, { type: "visual.rendered" });
    }).not.toThrow();
    await expect(sent).rejects.toThrow(/not connected/);
    expect(publishData).not.toHaveBeenCalled();
  });

  it("rejects plugin sends on reserved topics", async () => {
    const session = setupLiveAvatarSession({ sessionInfo: sessionInfoMock });
    const { plugin, getContext } = makePlugin();
    session.use(plugin);
    await session.start();

    await expect(
      getContext().sendData(LIVEKIT_COMMAND_CHANNEL_TOPIC, { type: "x" }),
    ).rejects.toThrow(/can't use/);
  });

  it("refuses reserved topics", () => {
    const session = setupLiveAvatarSession({ sessionInfo: sessionInfoMock });
    const plugin: SessionPlugin = {
      name: "bad",
      attach: (ctx) => {
        ctx.onData(LIVEKIT_COMMAND_CHANNEL_TOPIC, () => {});
      },
    };
    expect(() => session.use(plugin)).toThrow(/can't use/);
  });

  it("drops non-JSON payloads and keeps going when a handler throws", async () => {
    const session = setupLiveAvatarSession({ sessionInfo: sessionInfoMock });
    const good = vi.fn();
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    session.use({
      name: "throws",
      attach: (ctx) => {
        ctx.onData(VISUAL_TOPIC, () => {
          throw new Error("boom");
        });
        ctx.onData(VISUAL_TOPIC, good);
      },
    });
    await session.start();

    testContext.roomInstance.emit(
      RoomEvent.DataReceived,
      new TextEncoder().encode("not json"),
      null,
      null,
      VISUAL_TOPIC,
    );
    testContext.roomInstance._triggerDataReceived({ ok: true }, VISUAL_TOPIC);

    expect(good).toHaveBeenCalledTimes(1);
    expect(error).toHaveBeenCalled();
  });

  it("lets a plugin GET a /v1/ resource as the session", async () => {
    const { plugin, getContext } = makePlugin();
    const session = setupLiveAvatarSession({ sessionInfo: sessionInfoMock });
    session.use(plugin);
    await session.start();
    const fetchMock = vi.mocked(fetch);
    const original = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (input, init) =>
      String(input).endsWith("/v1/visual-packs/session-bundle")
        ? new Response(
            JSON.stringify({ code: 1000, data: { pack_id: "vp_1" } }),
          )
        : original(input, init),
    );

    await expect(
      getContext().apiGet("/v1/visual-packs/session-bundle"),
    ).resolves.toEqual({ pack_id: "vp_1" });
    const [, init] = fetchMock.mock.calls.at(-1)!;
    expect(init?.method).toBe("GET");
    expect(init?.credentials).toBe("omit");
    expect((init?.headers as Record<string, string>).Authorization).toMatch(
      /^Bearer /,
    );
  });

  it("limits plugin GETs to session resources", async () => {
    const { plugin, getContext } = makePlugin();
    const session = setupLiveAvatarSession({ sessionInfo: sessionInfoMock });
    session.use(plugin);
    const fetchMock = vi.mocked(fetch);
    fetchMock.mockClear();

    for (const path of [
      "https://evil.example/x",
      "//evil.example/v1/visual-packs/session-bundle",
      "/internal",
      "/v1/sessions/token",
      "/v1/../internal/x",
      "/v1/visual-packs/session-bundle/../../admin",
      "/v1/visual-packs/session-bundle/%2e%2e/admin",
      "/v1/visual-packs/session-bundle/.%2E/admin",
      "/v1/visual-packs/session-bundle/%2E%2E",
      "/v1/visual-packs/session-bundle\\..\\admin",
      "/v1/visual-packs/session-bundle?x=1",
      "/v1/visual-packs/session-bundle-other",
      "/v1/visual-packs/session-bundle/a%2fb",
    ]) {
      await expect(getContext().apiGet(path), path).rejects.toThrow(
        /only GET session resources/,
      );
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("allows plain sub-paths of a session resource", () => {
    expect(() =>
      assertPluginGetPath("/v1/visual-packs/session-bundle/vp_1"),
    ).not.toThrow();
    expect(() =>
      assertPluginGetPath("/v1/visual-packs/session-bundle/vp_1/"),
    ).toThrow();
  });

  it("gives plugins the avatar audio track once subscribed", async () => {
    const { plugin, getContext } = makePlugin();
    const session = setupLiveAvatarSession({ sessionInfo: sessionInfoMock });
    session.use(plugin);
    expect(getContext().getAvatarAudioTrack()).toBeNull();
    const track = { id: "audio" } as unknown as MediaStreamTrack;
    (session as any)._remoteAudioTrack = { mediaStreamTrack: track };

    expect(getContext().getAvatarAudioTrack()).toBe(track);
  });

  it("detaches plugins once when the session stops", async () => {
    const session = setupLiveAvatarSession({ sessionInfo: sessionInfoMock });
    const { plugin } = makePlugin();
    session.use(plugin);
    await session.start();
    await session.stop();

    expect(plugin.detach).toHaveBeenCalledTimes(1);
  });

  it("detaches a plugin added after the session stopped right away", async () => {
    const session = setupLiveAvatarSession({ sessionInfo: sessionInfoMock });
    await session.start();
    await session.stop();
    const { plugin, received, getContext } = makePlugin();

    session.use(plugin);

    expect(plugin.attach).toHaveBeenCalledTimes(1);
    expect(plugin.detach).toHaveBeenCalledTimes(1);
    expect((session as any)._plugins).toEqual([]);
    expect((session as any)._pluginDataHandlers.size).toBe(0);
    await expect(
      getContext().sendData(VISUAL_TOPIC, { type: "visual.attach" }),
    ).rejects.toThrow(/not connected/);
    expect(received).toEqual([]);
  });
});
