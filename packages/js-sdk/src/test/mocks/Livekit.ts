import { EventEmitter } from "events";
import { vi } from "vitest";
import {
  ConnectionQuality,
  ConnectionState,
  ParticipantEvent,
  RoomEvent,
  TrackEvent,
  TrackPublication,
} from "livekit-client";
import { testContext } from "../utils/testContext";
import { LIVEKIT_SERVER_RESPONSE_CHANNEL_TOPIC } from "../../const";

export class LocalAudioTrackMock extends EventEmitter {
  isMuted = false;

  constructor() {
    super();
  }

  async mute() {
    this.isMuted = true;
    this.emit(TrackEvent.Muted);
  }

  async unmute() {
    this.isMuted = false;
    this.emit(TrackEvent.Unmuted);
  }

  setDeviceId = vi.fn(async () => {
    return true;
  });

  stop = vi.fn(async () => {
    return true;
  });
}

export class LocalVideoTrackMock extends EventEmitter {
  kind = "video";
  mediaStreamTrack: { kind: string; contentHint: string; readyState: string } =
    { kind: "video", contentHint: "", readyState: "live" };

  constructor(public readonly captureOptions?: unknown) {
    super();
  }

  // Like LiveKit, switching devices restarts the track with a new
  // MediaStreamTrack and emits Restarted.
  setDeviceId = vi.fn(async () => {
    this.mediaStreamTrack = {
      kind: "video",
      contentHint: "",
      readyState: "live",
    };
    this.emit(TrackEvent.Restarted, this);
    return true;
  });

  stop = vi.fn(() => {});

  _triggerEnded() {
    this.emit(TrackEvent.Ended, this);
  }
}

export class LocalParticipantMock extends EventEmitter {
  trackPublications: TrackPublication[] = [];

  constructor() {
    super();
  }
  publishTrack = vi.fn(
    async (
      track: LocalAudioTrackMock | LocalVideoTrackMock,
      options?: unknown,
    ) => {
      this.trackPublications.push({
        track,
        options,
      } as unknown as TrackPublication);
    },
  );
  unpublishTrack = vi.fn(async (track: unknown) => {
    this.trackPublications = this.trackPublications.filter(
      (publication) => publication.track !== track,
    );
  });
  getTrackPublications() {
    return this.trackPublications;
  }
  publishData = vi.fn(() => {});

  _triggerConnectionQualityChanged = (quality: ConnectionQuality) => {
    this.emit(ParticipantEvent.ConnectionQualityChanged, quality);
  };
}

export class RoomMock extends EventEmitter {
  constructor() {
    super();
    testContext.roomInstance = this;
  }

  name = "mock-room";
  sid = "mock-room-sid";
  remoteParticipants = new Map();
  localParticipant = new LocalParticipantMock();
  participants = new Map();
  state = "disconnected";
  connect = vi.fn(async (_url?: string, token?: string) => {
    this.state = "connecting";
    await new Promise((resolve) => setTimeout(resolve, 10));
    this.state = "connected";
    this.emit(RoomEvent.Connected);
    this.emit(RoomEvent.ActiveSpeakersChanged, [this.localParticipant]);
    this.emit(RoomEvent.ConnectionStateChanged, ConnectionState.Connected);
    this._emitRequiredParticipants(token);
    return this;
  });

  _emitRequiredParticipants(_token?: string) {
    const sessionId = testContext.sessionId ?? "mock-session-id";
    const identities = ["heygen", `liveavatar-agent-${sessionId}`];
    for (const identity of identities) {
      const participant = { identity };
      this.remoteParticipants.set(identity, participant);
      this.emit(RoomEvent.ParticipantConnected, participant);
    }
  }
  prepareConnection = vi.fn(async () => {
    return Promise.resolve();
  });
  disconnect = vi.fn(async () => {
    this.state = "disconnected";
    this.emit(RoomEvent.Disconnected);
    return Promise.resolve();
  });
  engine = {
    // livekit-client's default since 2.17: one peer connection, held as the publisher.
    pcManager: { subscriber: undefined, publisher: { _pc: {} } },
  };

  _triggerTrackSubscribed(kind: string) {
    this.emit(
      RoomEvent.TrackSubscribed,
      { kind, mediaStreamTrack: { kind } },
      null,
      {
        identity: "heygen",
      },
    );
  }

  _triggerDataReceived(data: any) {
    const message = new TextEncoder().encode(JSON.stringify(data));
    this.emit(
      RoomEvent.DataReceived,
      message,
      null,
      null,
      LIVEKIT_SERVER_RESPONSE_CHANNEL_TOPIC,
    );
  }

  _triggerConnectionStateChanged(state: ConnectionState) {
    this.emit(RoomEvent.ConnectionStateChanged, state);
  }

  _triggerConnectionQualityChanged(quality: ConnectionQuality) {
    this.localParticipant._triggerConnectionQualityChanged(quality);
  }

  _triggerDisconnected() {
    this.emit(RoomEvent.Disconnected);
  }
}

export const createLocalAudioTrack = vi.fn(async (_options?: unknown) => {
  return new LocalAudioTrackMock();
});

export const createLocalVideoTrack = vi.fn(async (options?: unknown) => {
  return new LocalVideoTrackMock(options);
});

export const createLocalScreenTracks = vi.fn(async (options?: unknown) => {
  return [new LocalVideoTrackMock(options)];
});

// export const Room = vi.fn(RoomMock);
