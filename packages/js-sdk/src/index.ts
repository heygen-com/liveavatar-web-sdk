// classes
export { LiveAvatarSession } from "./LiveAvatarSession";
export {
  ElevenLabsAgentSession,
  ElevenLabsAgentSessionError,
} from "./LiveAvatarSession";
export { parseAgentTypeFromToken } from "./LiveAvatarSession";

// types
export type {
  SessionConfig,
  SessionInfo,
  SessionApiError,
  SessionPlugin,
  SessionPluginContext,
  PluginDataHandler,
} from "./LiveAvatarSession";
export { RESERVED_PLUGIN_TOPICS } from "./LiveAvatarSession";
export type { VoiceChat, VoiceChatConfig } from "./VoiceChat";
export type {
  CameraConfig,
  ScreenShareConfig,
  VideoInput,
  VideoInputConfig,
  VideoInputResolution,
} from "./VideoInput";

// enums
export { ConnectionQuality } from "./QualityIndicator";
export {
  SessionEvent,
  SessionState,
  SessionMode,
  AgentType,
  Language,
  SessionDisconnectReason,
  AgentEventsEnum,
  AgentEvent,
  CommandEventsEnum,
  ElevenLabsAgentCommandType,
} from "./LiveAvatarSession";
export type {
  ElevenLabsAgentEventPayload,
  ElevenLabsAgentCommandPayload,
  ElevenLabsAgentCommandEvent,
} from "./LiveAvatarSession";
export {
  VoiceChatState,
  VoiceChatEvent,
  SessionInteractivityMode,
} from "./VoiceChat";
export {
  VideoInputEvent,
  VideoInputSource,
  VideoInputStopReason,
} from "./VideoInput";
