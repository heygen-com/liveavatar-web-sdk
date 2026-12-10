import WebRTCIssueDetector, { NetworkScores } from "webrtc-issue-detector";
import { AbstractConnectionQualityIndicator } from "./base";
import { ConnectionQuality } from "./types";

export class WebRTCConnectionQualityIndicator extends AbstractConnectionQualityIndicator<
  globalThis.RTCPeerConnection | undefined
> {
  private issueDetector: WebRTCIssueDetector | null = null;
  private mosScores: NetworkScores | null = null;

  protected _start(
    peerConnection: globalThis.RTCPeerConnection | undefined,
  ): void {
    // Without a peer connection there is nothing to measure; the quality stays UNKNOWN.
    if (!peerConnection) return;
    this.issueDetector = new WebRTCIssueDetector({
      autoAddPeerConnections: false,
      getStatsInterval: 3000,
      onNetworkScoresUpdated: (scores) => {
        this.mosScores = scores;
        this.handleStatsChanged();
      },
    });
    this.issueDetector.handleNewPeerConnection(peerConnection);
  }

  protected _stop(): void {
    if (this.issueDetector) {
      this.issueDetector.stopWatchingNewPeerConnections();
      this.issueDetector = null;
    }
    this.mosScores = null;
  }

  protected calculateConnectionQuality(): ConnectionQuality {
    if (
      !this.mosScores ||
      (!this.mosScores.inbound && !this.mosScores.outbound)
    ) {
      return ConnectionQuality.UNKNOWN;
    }

    if (
      (this.mosScores.inbound && this.mosScores.inbound < 3) ||
      (this.mosScores.outbound && this.mosScores.outbound < 3)
    ) {
      return ConnectionQuality.BAD;
    }

    return ConnectionQuality.GOOD;
  }
}
