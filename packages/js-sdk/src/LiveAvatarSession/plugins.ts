import type { LiveAvatarSession } from "./LiveAvatarSession";

/**
 * Data-channel topics the SDK owns. Plugins can't publish or subscribe on them, so a plugin
 * can never send commands to the agent or spoof agent events.
 */
export const RESERVED_PLUGIN_TOPICS: readonly string[] = [
  "agent-control",
  "agent-response",
];

export type PluginDataHandler = (payload: unknown) => void;

/** What a plugin gets when it is attached to a session. */
export interface SessionPluginContext {
  /** The session, for its public methods and events (e.g. `AVATAR_SPEAK_STARTED`). */
  readonly session: LiveAvatarSession;
  /**
   * Receive JSON messages published on `topic` by the agent. Returns a function that removes
   * the handler. Messages that aren't valid JSON are dropped.
   */
  onData(topic: string, handler: PluginDataHandler): () => void;
  /**
   * Publish a JSON message on `topic`. The promise settles when LiveKit has sent the message:
   * it rejects if the room isn't connected, the topic is reserved, or the send itself fails.
   * Handle the rejection; a fire-and-forget call leaves an unhandled rejection on failure.
   */
  sendData(
    topic: string,
    payload: object,
    options?: { reliable?: boolean },
  ): Promise<void>;
  /**
   * GET a LiveAvatar API resource as this session (the session token the page started it with).
   * `path` must start with `/v1/`. Resolves with the response's `data`.
   */
  apiGet<T = unknown>(path: string): Promise<T>;
  /**
   * The avatar's audio track once it is subscribed (after `SESSION_STREAM_READY`), else null.
   * For measuring what the viewer hears; play the session through `session.attach()`.
   */
  getAvatarAudioTrack(): MediaStreamTrack | null;
}

/** An add-on that extends a session, such as on-screen visuals. */
export interface SessionPlugin {
  readonly name: string;
  attach(context: SessionPluginContext): void;
  /** Called once when the session stops. */
  detach?(): void;
}

export function assertPluginTopic(topic: string): void {
  if (!topic || RESERVED_PLUGIN_TOPICS.includes(topic)) {
    throw new Error(`Plugins can't use the data-channel topic "${topic}"`);
  }
}
