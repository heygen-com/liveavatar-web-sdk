import { describe, expect, it } from "vitest";
import { Room } from "livekit-client";
import { getPeerConnection } from "./peerConnection";

const roomWith = (pcManager: unknown) =>
  ({ engine: { pcManager } }) as unknown as Room;

describe("getPeerConnection", () => {
  it("uses the subscriber when the room has one", () => {
    const subscriber = {} as RTCPeerConnection;
    const room = roomWith({
      subscriber: { _pc: subscriber },
      publisher: { _pc: {} },
    });
    expect(getPeerConnection(room)).toBe(subscriber);
  });

  it("uses the publisher in single peer connection mode", () => {
    const publisher = {} as RTCPeerConnection;
    const room = roomWith({
      subscriber: undefined,
      publisher: { _pc: publisher },
    });
    expect(getPeerConnection(room)).toBe(publisher);
  });

  it("is undefined before the room has a peer connection", () => {
    expect(getPeerConnection(roomWith(undefined))).toBeUndefined();
    expect(getPeerConnection({} as Room)).toBeUndefined();
  });
});
