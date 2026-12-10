import { Room } from "livekit-client";

/**
 * The room's peer connection that carries the avatar's media, which livekit-client keeps private.
 * From livekit-client 2.17 one peer connection carries both directions and is held as the
 * publisher, so there is no subscriber. Undefined when neither exists yet.
 */
export const getPeerConnection = (
  room: Room,
): globalThis.RTCPeerConnection | undefined => {
  const pcManager = room.engine?.pcManager;
  const transport = pcManager?.subscriber ?? pcManager?.publisher;
  return (transport as any)?._pc;
};
