import {
  Room,
  RoomEvent,
  VideoPresets,
  RemoteVideoTrack,
  RemoteAudioTrack,
  supportsAdaptiveStream,
  supportsDynacast,
} from "livekit-client";
import { EventEmitter } from "events";
import TypedEmitter from "typed-emitter";
import {
  SessionEvent,
  SessionEventCallbacks,
  AgentEventCallbacks,
  AgentEvent,
  getAgentEventEmitArgs,
  CommandEvent,
  CommandEventsEnum,
  AgentEventsEnum,
} from "./events";
import {
  SessionState,
  SessionDisconnectReason,
  SessionConfig,
  SessionInfo,
  SessionMode,
  AgentType,
} from "./types";
import {
  ConnectionQualityIndicator,
  AbstractConnectionQualityIndicator,
  ConnectionQuality,
} from "../QualityIndicator";
import { VoiceChat } from "../VoiceChat";
import { VideoInput } from "../VideoInput";
import {
  LIVEKIT_COMMAND_CHANNEL_TOPIC,
  LIVEKIT_SERVER_RESPONSE_CHANNEL_TOPIC,
} from "../const";
import {
  assertPluginTopic,
  PluginDataHandler,
  SessionPlugin,
  SessionPluginContext,
} from "./plugins";
import { SessionAPIClient } from "./SessionApiClient";
import { splitPcm24kStringToChunks } from "../audio_utils";

const HEYGEN_PARTICIPANT_ID = "heygen";
const LIVEAVATAR_AGENT_PARTICIPANT_ID_PREFIX = "liveavatar-agent-";
const REQUIRED_PARTICIPANTS_TIMEOUT_MS = 30_000;
const AUTO_KEEP_ALIVE_INTERVAL_MS = 60_000;
// How long start() waits for the microphone and camera. A permission prompt the
// user leaves open would otherwise keep the session in CONNECTING indefinitely,
// with the server session already running.
const MEDIA_START_TIMEOUT_MS = 10_000;

function decodeSessionTokenPayload(token: string): any | null {
  try {
    const parts = token.split(".");
    if (parts.length < 2) {
      console.warn(
        "[decodeSessionTokenPayload] Token does not look like a JWT (parts.length =",
        parts.length,
        "). Raw token (first 40 chars):",
        token.slice(0, 40),
      );
      return null;
    }
    const payload = parts[1];
    const decoded = JSON.parse(
      atob(payload.replace(/-/g, "+").replace(/_/g, "/")),
    );
    return decoded;
  } catch (e) {
    console.warn(
      "[decodeSessionTokenPayload] Failed to decode session token payload. Raw token (first 40 chars):",
      token.slice(0, 40),
      "Error:",
      e,
    );
    return null;
  }
}

function parseSessionModeFromToken(token: string): SessionMode {
  const decoded = decodeSessionTokenPayload(token);
  const mode = decoded?.start_session_data?.mode;
  if (mode === SessionMode.LITE) return SessionMode.LITE;
  if (mode === SessionMode.FULL) return SessionMode.FULL;
  return SessionMode.FULL;
}

// TODO(LA-1410): replace heuristic once backend exposes explicit agent_type
// claim. Today we infer ELEVENLABS_AGENT from presence of
// elevenlabs_agent_config (and similar for other realtime providers).
export function parseAgentTypeFromToken(token: string): AgentType {
  const decoded = decodeSessionTokenPayload(token);
  if (!decoded) return AgentType.UNKNOWN;
  const data = decoded.start_session_data;
  if (!data) return AgentType.UNKNOWN;
  // Prefer explicit agent_type claim if backend exposes one.
  if (typeof data.agent_type === "string") {
    const explicit = data.agent_type.toUpperCase();
    if (explicit in AgentType) return explicit as AgentType;
  }
  if (data.elevenlabs_agent_config) return AgentType.ELEVENLABS_AGENT;
  if (data.openai_realtime_config) return AgentType.OPENAI_REALTIME;
  if (data.gemini_realtime_config) return AgentType.GEMINI_REALTIME;
  return AgentType.FULL;
}

/**
 * Applies defaults and migrates deprecated config values.
 * `voiceChat: true | false` was accepted before 0.0.19; callers still passing a
 * boolean at runtime (untyped JS) get a warning and the closest object form.
 * TODO: remove the boolean shim in a later release; it still warns in 0.0.21.
 */
function normalizeSessionConfig(config?: SessionConfig): SessionConfig {
  const normalized: SessionConfig = { ...(config ?? {}) };
  const voiceChat: unknown = normalized.voiceChat;
  if (typeof voiceChat === "boolean") {
    console.warn(
      `[LiveAvatarSession] \`voiceChat: ${voiceChat}\` is deprecated. ` +
        "Voice chat is always configured with a VoiceChatConfig object. " +
        "Omit the field for microphone on, pass `{ defaultMuted: true }` to start it muted, " +
        "or `{ autoStart: false }` for a session that does not open the microphone.",
    );
    normalized.voiceChat = voiceChat ? {} : { defaultMuted: true };
  }
  normalized.voiceChat ??= {};
  return normalized;
}

export class LiveAvatarSession extends (EventEmitter as new () => TypedEmitter<
  SessionEventCallbacks & AgentEventCallbacks
>) {
  private readonly sessionClient: SessionAPIClient;

  // Additional session configurations that can be managed
  private readonly config: SessionConfig;

  private readonly room: Room;
  private readonly _voiceChat: VoiceChat;
  private readonly _videoInput: VideoInput;
  private readonly connectionQualityIndicator: AbstractConnectionQualityIndicator<Room> =
    new ConnectionQualityIndicator((quality) =>
      this.emit(SessionEvent.SESSION_CONNECTION_QUALITY_CHANGED, quality),
    );

  protected _sessionInfo: SessionInfo | null = null;
  protected _sessionEventSocket: WebSocket | null = null;

  private _state: SessionState = SessionState.INACTIVE;
  // True while start() waits for the microphone and camera.
  private configuring = false;
  private _remoteAudioTrack: RemoteAudioTrack | null = null;
  private _remoteVideoTrack: RemoteVideoTrack | null = null;
  private _keepAliveTimer: ReturnType<typeof setInterval> | null = null;
  private readonly _mode: SessionMode;
  private readonly _agentType: AgentType;
  private readonly _plugins: SessionPlugin[] = [];
  private readonly _pluginDataHandlers = new Map<
    string,
    Set<PluginDataHandler>
  >();

  constructor(sessionAccessToken: string, config?: SessionConfig) {
    super();

    this._mode = parseSessionModeFromToken(sessionAccessToken);
    this._agentType = parseAgentTypeFromToken(sessionAccessToken);

    // Required to construct the room
    this.config = normalizeSessionConfig(config);
    this.sessionClient = new SessionAPIClient(
      sessionAccessToken,
      this.config.apiUrl,
    );

    this.room = new Room({
      adaptiveStream: supportsAdaptiveStream()
        ? {
            pauseVideoInBackground: false,
          }
        : false,
      dynacast: supportsDynacast(),
      videoCaptureDefaults: {
        resolution: VideoPresets.h720.resolution,
      },
    });
    this._voiceChat = new VoiceChat(this.room);
    if (this.config.voiceChat?.mode) {
      this._voiceChat.setMode(this.config.voiceChat.mode);
    }
    this._videoInput = new VideoInput(this.room, this.config.video);
  }

  public get state(): SessionState {
    return this._state;
  }

  public get mode(): SessionMode {
    return this._mode;
  }

  public get agentType(): AgentType {
    return this._agentType;
  }

  public get sessionId(): string | null {
    return this._sessionInfo?.session_id ?? null;
  }

  public get connectionQuality(): ConnectionQuality {
    return this.connectionQualityIndicator.connectionQuality;
  }

  public get voiceChat(): VoiceChat {
    return this._voiceChat;
  }

  /** The user's camera and screen share, sent to the avatar. */
  public get videoInput(): VideoInput {
    return this._videoInput;
  }

  public get maxSessionDuration(): number | null {
    return this._sessionInfo?.max_session_duration ?? null;
  }

  public async start(): Promise<void> {
    if (this.state !== SessionState.INACTIVE) {
      console.warn("Session is already started");
      return;
    }

    try {
      this.state = SessionState.CONNECTING;

      this._sessionInfo = await this.sessionClient.startSession();
      const livekitRoomUrl = this._sessionInfo.livekit_url;
      const livekitClientToken = this._sessionInfo.livekit_client_token;
      const websocketUrl = this._sessionInfo.ws_url;

      // Connect to LiveKit room if provided
      if (livekitRoomUrl && livekitClientToken) {
        // Track the different events from the room, server, and websocket
        this.trackEvents();
        await this.room.connect(livekitRoomUrl, livekitClientToken, {
          rtcConfig: this.config.rtcConfig,
        });
        await this.waitForRequiredParticipants();
        this.connectionQualityIndicator.start(this.room);
      }

      // Connect to WebSocket if provided
      if (websocketUrl) {
        await this.connectWebSocket(websocketUrl);
        this.setupWebSocketManagement();
      }

      // Run configurations as needed. The microphone and camera may wait on
      // a permission prompt, during which the session can end or be stopped.
      this.configuring = true;
      await this.configureSessionWithin(MEDIA_START_TIMEOUT_MS);
      if (this.hasEnded) {
        throw new Error("The session ended while it was starting");
      }
      this.state = SessionState.CONNECTED;
      this.startAutoKeepAlive();
    } catch (error) {
      // The room or the server closed the session while the microphone or
      // camera was starting: it has cleaned up and reported why, so don't
      // report it again. Earlier failures, including a room connect that
      // failed, are reported as SESSION_START_FAILED.
      if (!(this.configuring && this.hasEnded)) {
        console.error("Session start failed:", error);
        this.cleanup();
        this.postStop(SessionDisconnectReason.SESSION_START_FAILED);
      }
      throw error;
    } finally {
      this.configuring = false;
    }
  }

  private get hasEnded(): boolean {
    return (
      this._state === SessionState.DISCONNECTING ||
      this._state === SessionState.DISCONNECTED
    );
  }

  /**
   * Ends the session. Also works while `start()` waits for the microphone or
   * camera; that `start()` then rejects.
   */
  public async stop(): Promise<void> {
    const startingMedia =
      this.state === SessionState.CONNECTING && this.configuring;
    if (!startingMedia && !this.assertConnected()) {
      return;
    }

    this.state = SessionState.DISCONNECTING;
    this.cleanup();
    this.postStop(SessionDisconnectReason.CLIENT_INITIATED);
  }

  public async keepAlive(): Promise<void> {
    if (!this.assertConnected()) {
      return;
    }

    try {
      await this.sessionClient.keepAlive();
    } catch (error) {
      console.error("Session keep alive error on server:", error);
      throw error;
    }
  }

  /**
   * Add a plugin, such as on-screen visuals. Plugins can be added before or after `start()`.
   * They receive JSON messages on their own data-channel topics and are detached when the
   * session stops. A plugin added after the session has stopped is attached and then detached
   * right away, since the session can't start again.
   */
  public use(plugin: SessionPlugin): this {
    const context: SessionPluginContext = {
      session: this,
      onData: (topic, handler) => {
        assertPluginTopic(topic);
        if (this.hasEnded) {
          return () => {};
        }
        let handlers = this._pluginDataHandlers.get(topic);
        if (!handlers) {
          handlers = new Set();
          this._pluginDataHandlers.set(topic, handlers);
        }
        handlers.add(handler);
        return () => {
          handlers.delete(handler);
        };
      },
      sendData: async (topic, payload, options) => {
        assertPluginTopic(topic);
        if (this.room.state !== "connected") {
          throw new Error(
            `LiveKit room not connected — cannot publish on "${topic}"`,
          );
        }
        await this.room.localParticipant.publishData(
          new TextEncoder().encode(JSON.stringify(payload)),
          { reliable: options?.reliable ?? true, topic },
        );
      },
      apiGet: <T>(path: string) => {
        if (!path.startsWith("/v1/")) {
          return Promise.reject(
            new Error(`Plugins can only GET /v1/ paths, not "${path}"`),
          );
        }
        return this.sessionClient.get<T>(path);
      },
      getAvatarAudioTrack: () =>
        this._remoteAudioTrack?.mediaStreamTrack ?? null,
    };
    plugin.attach(context);
    if (this.hasEnded) {
      this.detachPlugin(plugin);
      return this;
    }
    this._plugins.push(plugin);
    return this;
  }

  public attach(element: HTMLMediaElement): void {
    if (!this._remoteVideoTrack || !this._remoteAudioTrack) {
      console.warn("Stream is not yet ready");
      return;
    }
    this._remoteVideoTrack.attach(element);
    this._remoteAudioTrack.attach(element);
  }

  public message(message: string): string {
    if (!this.assertConnected()) {
      throw new Error("Session needs to be connected to send command event");
    }
    const event_id = this.generateEventId();
    const data = {
      event_id: event_id,
      event_type: CommandEventsEnum.AVATAR_SPEAK_RESPONSE,
      text: message,
    };
    this.sendCommandEvent(data as CommandEvent);

    return event_id;
  }

  public repeat(message: string): string {
    if (!this.assertConnected()) {
      throw new Error("Session needs to be connected to send command event");
    }

    const event_id = this.generateEventId();
    const data = {
      event_id: event_id,
      event_type: CommandEventsEnum.AVATAR_SPEAK_TEXT,
      text: message,
    };

    console.warn("sending repeat command event", data);
    this.sendCommandEvent(data as CommandEvent);

    return event_id;
  }

  public repeatAudio(audio: string): string {
    if (!this.assertConnected()) {
      throw new Error("Session needs to be connected to send command event");
    }
    if (!this._sessionEventSocket) {
      console.warn(
        "Cannot repeat audio. Please check you're using a supported mode.",
      );
      throw new Error("Session needs to be connected to send command event");
    }

    const event_id = this.generateEventId();
    const data = {
      event_id: event_id,
      event_type: CommandEventsEnum.AVATAR_SPEAK_AUDIO,
      audio: audio,
    };
    this.sendCommandEvent(data as CommandEvent);

    return event_id;
  }

  public startListening(): string {
    if (!this.assertConnected()) {
      throw new Error("Session needs to be connected to send command event");
    }

    const event_id = this.generateEventId();
    const data = {
      event_id: event_id,
      event_type: CommandEventsEnum.AVATAR_START_LISTENING,
    };
    this.sendCommandEvent(data as CommandEvent);
    return event_id;
  }

  public stopListening(): string {
    if (!this.assertConnected()) {
      throw new Error("Session needs to be connected to send command event");
    }

    const event_id = this.generateEventId();
    const data = {
      event_type: CommandEventsEnum.AVATAR_STOP_LISTENING,
      event_id: event_id,
    };
    this.sendCommandEvent(data as CommandEvent);

    return event_id;
  }

  public interrupt(): void {
    if (!this.assertConnected()) {
      throw new Error("Session needs to be connected to send command event");
    }

    const data = {
      event_type: CommandEventsEnum.AVATAR_INTERRUPT,
    };
    this.sendCommandEvent(data as CommandEvent);
  }

  private trackEvents(): void {
    const mediaStream = new MediaStream();
    this.room.on(
      RoomEvent.TrackSubscribed,
      (track, _publication, participant) => {
        // We need to actively track the HeyGen participant's tracks
        if (participant.identity !== HEYGEN_PARTICIPANT_ID) {
          return;
        }

        if (track.kind === "video" || track.kind === "audio") {
          if (track.kind === "video") {
            this._remoteVideoTrack = track as RemoteVideoTrack;
          } else {
            this._remoteAudioTrack = track as RemoteAudioTrack;
          }
          mediaStream.addTrack(track.mediaStreamTrack);

          const hasVideoTrack = mediaStream.getVideoTracks().length > 0;
          const hasAudioTrack = mediaStream.getAudioTracks().length > 0;
          if (hasVideoTrack && hasAudioTrack) {
            this.emit(SessionEvent.SESSION_STREAM_READY);
          }
        }
      },
    );

    this.room.on(RoomEvent.DataReceived, (roomMessage, _, __, topic) => {
      const pluginHandlers = topic
        ? this._pluginDataHandlers.get(topic)
        : undefined;
      if (pluginHandlers?.size) {
        this.dispatchPluginData(roomMessage, pluginHandlers);
        return;
      }
      if (topic !== LIVEKIT_SERVER_RESPONSE_CHANNEL_TOPIC) {
        return;
      }

      let eventMsg: AgentEvent | null = null;
      try {
        const messageString = new TextDecoder().decode(roomMessage);
        eventMsg = JSON.parse(messageString);
      } catch (e) {
        console.error(e);
      }
      if (!eventMsg) {
        return;
      }
      const emitArgs = getAgentEventEmitArgs(eventMsg);
      if (emitArgs) {
        const [event_type, ...event_data] = emitArgs;
        this.emit(event_type, ...event_data);
      }
    });

    this.on(AgentEventsEnum.SESSION_STOPPED, (event) => {
      console.warn(
        "[SDK:SESSION_STOPPED] Server stopped session, reason:",
        event.stop_reason,
      );
      this.cleanup();
      this.postStop(SessionDisconnectReason.SERVER_INITIATED);
    });

    this.room.on(RoomEvent.ParticipantConnected, (participant) => {
      console.warn("participantConnected", participant.identity);
    });

    this.room.on(RoomEvent.TrackUnsubscribed, (track) => {
      console.warn("trackUnsubscribed", track);
      const mediaTrack = track.mediaStreamTrack;
      if (mediaTrack) {
        mediaStream.removeTrack(mediaTrack);
      }
    });

    this.room.on(RoomEvent.Disconnected, (reason) => {
      console.warn("Room disconnected, reason:", reason);
      this.handleRoomDisconnect();
    });

    this.room.on(RoomEvent.TrackPublished, (track) => {
      console.warn("trackPublished", track);
    });
  }

  private waitForRequiredParticipants(): Promise<void> {
    if (this._mode !== SessionMode.FULL) {
      return Promise.resolve();
    }
    const sessionId = this._sessionInfo?.session_id;
    if (!sessionId) {
      return Promise.resolve();
    }
    const agentId = `${LIVEAVATAR_AGENT_PARTICIPANT_ID_PREFIX}${sessionId}`;
    const required = new Set<string>([HEYGEN_PARTICIPANT_ID, agentId]);
    for (const p of this.room.remoteParticipants.values()) {
      required.delete(p.identity);
    }
    if (required.size === 0) {
      return Promise.resolve();
    }

    return new Promise<void>((resolve, reject) => {
      const onConnected = (participant: { identity: string }): void => {
        required.delete(participant.identity);
        if (required.size === 0) {
          cleanup();
          resolve();
        }
      };
      const timeout = setTimeout(() => {
        cleanup();
        reject(
          new Error(
            `Timed out waiting for required participants: ${Array.from(required).join(", ")}`,
          ),
        );
      }, REQUIRED_PARTICIPANTS_TIMEOUT_MS);
      const cleanup = (): void => {
        clearTimeout(timeout);
        this.room.off(RoomEvent.ParticipantConnected, onConnected);
      };
      this.room.on(RoomEvent.ParticipantConnected, onConnected);
    });
  }

  private async connectWebSocket(websocketUrl: string): Promise<void> {
    return new Promise((resolve, _reject) => {
      this._sessionEventSocket = new WebSocket(websocketUrl);
      this._sessionEventSocket.onopen = () => {
        resolve();
      };
    });
  }

  private setupWebSocketManagement(): void {
    if (!this._sessionEventSocket) {
      return;
    }

    this._sessionEventSocket.onmessage = (event: MessageEvent) => {
      this.handleWebSocketMessage(event);
    };

    this._sessionEventSocket.onerror = (error) => {
      console.error("WebSocket error:", error);
    };

    this._sessionEventSocket.onclose = (event) => {
      console.warn(
        "WebSocket closed - code:",
        event.code,
        "reason:",
        event.reason,
        "wasClean:",
        event.wasClean,
      );
      this.handleWebSocketDisconnect();
    };
  }

  private handleWebSocketMessage(event: MessageEvent): void {
    let eventData: any = null;
    try {
      eventData = JSON.parse(event.data);
    } catch (e) {
      console.error("Failed to parse WebSocket message:", e);
      return;
    }

    if (!eventData) {
      return;
    }

    const { type, event_id } = eventData;
    if (type === "agent.speak_started") {
      this.emit(AgentEventsEnum.AVATAR_SPEAK_STARTED, {
        event_type: AgentEventsEnum.AVATAR_SPEAK_STARTED,
        event_id: event_id,
      });
    } else if (type === "agent.speak_ended") {
      this.emit(AgentEventsEnum.AVATAR_SPEAK_ENDED, {
        event_type: AgentEventsEnum.AVATAR_SPEAK_ENDED,
        event_id: event_id,
      });
    }
  }

  private handleWebSocketDisconnect(): void {
    if (
      this.state === SessionState.DISCONNECTING ||
      this.state === SessionState.DISCONNECTED
    ) {
      return;
    }

    if (
      this._sessionEventSocket &&
      this._sessionEventSocket.readyState === WebSocket.OPEN
    ) {
      this._sessionEventSocket.close();
    }

    this._sessionEventSocket = null;
    this.cleanup();
    this.postStop(SessionDisconnectReason.UNKNOWN_REASON);
  }

  /**
   * Starts the microphone and camera, waiting at most `timeoutMs`. After that
   * the session continues and they finish starting in the background.
   */
  private async configureSessionWithin(timeoutMs: number): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timedOut = new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(true), timeoutMs);
    });
    const stillStarting = await Promise.race([
      this.configureSession().then(() => false),
      timedOut,
    ]);
    clearTimeout(timer);
    if (stillStarting) {
      console.warn(
        "The microphone or camera is still starting (a permission prompt may be open); " +
          "the session continues without waiting for it.",
      );
    }
  }

  private async configureSession(): Promise<void> {
    if (this.config.voiceChat?.autoStart !== false) {
      try {
        await this.voiceChat.start(this.config.voiceChat);
      } catch (error) {
        console.warn(
          "Failed to start voice chat (microphone may be unavailable):",
          error,
        );
      }
    }
    if (this.config.video?.defaultCameraEnabled) {
      try {
        await this.videoInput.enableCamera();
      } catch (error) {
        console.warn(
          "Failed to turn the camera on (it may be unavailable or blocked):",
          error,
        );
      }
    }
  }

  private startAutoKeepAlive(): void {
    if (this.config.autoKeepAlive !== true || this._keepAliveTimer) {
      return;
    }
    this._keepAliveTimer = setInterval(() => {
      this.keepAlive().catch(() => {
        // Error already logged in keepAlive; swallow to avoid unhandled rejection
      });
    }, AUTO_KEEP_ALIVE_INTERVAL_MS);
  }

  private stopAutoKeepAlive(): void {
    if (this._keepAliveTimer) {
      clearInterval(this._keepAliveTimer);
      this._keepAliveTimer = null;
    }
  }

  private set state(state: SessionState) {
    if (this._state === state) {
      return;
    }
    this._state = state;
    this.emit(SessionEvent.SESSION_STATE_CHANGED, state);
  }

  private dispatchPluginData(
    roomMessage: Uint8Array,
    handlers: Set<PluginDataHandler>,
  ): void {
    let payload: unknown;
    try {
      payload = JSON.parse(new TextDecoder().decode(roomMessage));
    } catch {
      return;
    }
    for (const handler of handlers) {
      try {
        handler(payload);
      } catch (e) {
        console.error("Session plugin data handler failed:", e);
      }
    }
  }

  private detachPlugins(): void {
    const plugins = this._plugins.splice(0);
    this._pluginDataHandlers.clear();
    for (const plugin of plugins) {
      this.detachPlugin(plugin);
    }
  }

  private detachPlugin(plugin: SessionPlugin): void {
    try {
      plugin.detach?.();
    } catch (e) {
      console.error(`Session plugin "${plugin.name}" failed to detach:`, e);
    }
  }

  private async cleanup(): Promise<void> {
    this.detachPlugins();
    this.stopAutoKeepAlive();
    this.connectionQualityIndicator.stop();
    this.voiceChat.stop();
    this.videoInput.stopTracks();
    if (this._remoteAudioTrack) {
      this._remoteAudioTrack.stop();
    }
    if (this._remoteVideoTrack) {
      this._remoteVideoTrack.stop();
    }
    this._remoteAudioTrack = null;
    this._remoteVideoTrack = null;
    this.room.localParticipant.removeAllListeners();
    this.room.removeAllListeners();

    // Clean up WebSocket
    if (this._sessionEventSocket) {
      // Remove event listeners to prevent callbacks during cleanup
      this._sessionEventSocket.onopen = null;
      this._sessionEventSocket.onmessage = null;
      this._sessionEventSocket.onerror = null;
      this._sessionEventSocket.onclose = null;

      if (
        this._sessionEventSocket.readyState === WebSocket.OPEN ||
        this._sessionEventSocket.readyState === WebSocket.CONNECTING
      ) {
        this._sessionEventSocket.close();
      }
      this._sessionEventSocket = null;
    }
    // Disconnect from room if connected
    if (this.room.state === "connected") {
      this.room.disconnect();
    }
    // Kill the session on the server
    await this.sessionClient.stopSession();
  }

  private postStop(reason: SessionDisconnectReason): void {
    this.state = SessionState.DISCONNECTED;
    this.emit(SessionEvent.SESSION_DISCONNECTED, reason);
  }

  private handleRoomDisconnect(): void {
    this.cleanup();
    this.postStop(SessionDisconnectReason.UNKNOWN_REASON);
  }

  private sendCommandEvent(commandEvent: CommandEvent): void {
    // Use WebSocket if available, otherwise use LiveKit data channel
    if (
      this._sessionEventSocket &&
      this._sessionEventSocket.readyState === WebSocket.OPEN
    ) {
      this.sendCommandEventToWebSocket(commandEvent);
    } else if (this.room.state === "connected") {
      this.publishAgentControl(commandEvent);
    } else {
      console.warn("No active connection to send command event");
    }
  }

  protected publishAgentControl(payload: object): void {
    if (this.room.state !== "connected") {
      throw new Error(
        "LiveKit room not connected — cannot publish agent-control payload",
      );
    }
    const data = new TextEncoder().encode(JSON.stringify(payload));
    this.room.localParticipant.publishData(data, {
      reliable: true,
      topic: LIVEKIT_COMMAND_CHANNEL_TOPIC,
    });
  }

  protected generateEventId(): string {
    // Use native browser crypto API
    if (typeof crypto !== "undefined" && crypto.randomUUID) {
      return crypto.randomUUID();
    }
    // Fallback for older browsers
    return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
      const r = (Math.random() * 16) | 0;
      const v = c === "x" ? r : (r & 0x3) | 0x8;
      return v.toString(16);
    });
  }

  private sendCommandEventToWebSocket(commandEvent: CommandEvent): void {
    if (
      !this._sessionEventSocket ||
      this._sessionEventSocket.readyState !== WebSocket.OPEN
    ) {
      console.warn("WebSocket not open to send command event");
      return;
    }

    const event_type = commandEvent.event_type;
    const event_id = this.generateEventId();
    let audioChunks: string[] = [];
    switch (event_type) {
      case CommandEventsEnum.AVATAR_SPEAK_AUDIO:
        audioChunks = splitPcm24kStringToChunks(commandEvent.audio);
        for (const audioChunk of audioChunks) {
          this._sessionEventSocket.send(
            JSON.stringify({
              type: "agent.speak",
              event_id: event_id,
              audio: audioChunk,
            }),
          );
        }
        this._sessionEventSocket.send(
          JSON.stringify({
            type: "agent.speak_end",
            event_id: event_id,
          }),
        );
        return;
      case CommandEventsEnum.AVATAR_SPEAK_TEXT:
      case CommandEventsEnum.AVATAR_SPEAK_RESPONSE:
        throw new Error("Not permitted in LITE mode");
      case CommandEventsEnum.AVATAR_INTERRUPT:
        this._sessionEventSocket.send(
          JSON.stringify({
            type: "agent.interrupt",
            event_id: event_id,
          }),
        );
        return;
      case CommandEventsEnum.AVATAR_START_LISTENING:
        this._sessionEventSocket.send(
          JSON.stringify({
            type: "agent.start_listening",
            event_id: event_id,
          }),
        );
        return;
      case CommandEventsEnum.AVATAR_STOP_LISTENING:
        this._sessionEventSocket.send(
          JSON.stringify({
            type: "agent.stop_listening",
            event_id: event_id,
          }),
        );
        return;
      default:
        console.warn("Unsupported command event type:", event_type);
        break;
    }
  }

  protected assertConnected(): boolean {
    if (this.state !== SessionState.CONNECTED) {
      console.warn("Session is not connected");
      return false;
    }
    return true;
  }
}
