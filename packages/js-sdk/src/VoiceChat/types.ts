export interface VoiceChatConfig {
  /**
   * Whether the session starts voice chat when it connects. Defaults to true.
   * Pass false for a session that must not open the microphone until the app
   * calls `voiceChat.start()`, such as a text-only session.
   */
  autoStart?: boolean;
  defaultMuted?: boolean;
  deviceId?: ConstrainDOMString;
  mode?: SessionInteractivityMode;
}

export enum VoiceChatState {
  INACTIVE = "INACTIVE",
  STARTING = "STARTING",
  ACTIVE = "ACTIVE",
}

export enum SessionInteractivityMode {
  CONVERSATIONAL = "CONVERSATIONAL",
  PUSH_TO_TALK = "PUSH_TO_TALK",
}
