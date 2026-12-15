import {
  LIVEKIT_COMMAND_CHANNEL_TOPIC,
  LIVEKIT_SERVER_RESPONSE_CHANNEL_TOPIC,
} from "../const";
import type { LiveAvatarSession } from "./LiveAvatarSession";

/**
 * Data-channel topics the SDK owns. Plugins can't publish or subscribe on them, so a plugin
 * can never send commands to the agent or spoof agent events.
 */
export const RESERVED_PLUGIN_TOPICS: readonly string[] = [
  LIVEKIT_COMMAND_CHANNEL_TOPIC,
  LIVEKIT_SERVER_RESPONSE_CHANNEL_TOPIC,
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
   * `path` must be one of {@link PLUGIN_GET_PATHS} (or a plain sub-path of one). Resolves with the
   * response's `data`.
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

/** The session resources a plugin may GET with `apiGet`, and plain sub-paths of them. */
export const PLUGIN_GET_PATHS: readonly string[] = [
  "/v1/visual-packs/session-bundle",
];

const PLUGIN_GET_SEGMENT = /^[A-Za-z0-9_-]+$/;

/**
 * Throws unless `path` is a session resource a plugin may GET: an allowlisted path, or one
 * followed by plain segments (letters, digits, `_`, `-`). Paths with `..`, `%2e`, a backslash, a
 * query or a fragment are refused before anything resolves them.
 */
export function assertPluginGetPath(path: string): void {
  const allowed =
    !/\.\.|%2e|\\|[?#]/i.test(path) &&
    PLUGIN_GET_PATHS.some(
      (base) =>
        path === base ||
        (path.startsWith(`${base}/`) &&
          path
            .slice(base.length + 1)
            .split("/")
            .every((segment) => PLUGIN_GET_SEGMENT.test(segment))),
    );
  if (!allowed) {
    throw new Error(
      `Plugins can only GET session resources (${PLUGIN_GET_PATHS.join(", ")}), not "${path}"`,
    );
  }
}
