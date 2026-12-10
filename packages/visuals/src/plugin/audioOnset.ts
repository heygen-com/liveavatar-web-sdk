/**
 * Finds when the viewer starts hearing each avatar reply, so a card can be timed to a word
 * in that reply. The agent says where in the reply's audio the word falls (`anchor_s`);
 * the plugin adds that to the local onset found here.
 *
 * A reply is announced by the agent's `avatar.speak_started` event (`arm()`). Its onset is
 * the first rise of the avatar's audio level, after a stretch of silence, from shortly
 * before that event on. Pauses inside a reply don't move the onset: only `arm()` starts a
 * new reply.
 */

export interface AudioOnsetOptions {
  /** RMS level (0..1) that counts as sound. */
  threshold?: number;
  /** Quiet needed before a rise counts as a new start, in ms. */
  silenceMs?: number;
  /** How often the level is read, in ms. */
  pollMs?: number;
  /**
   * A rise up to this long before `arm()` still belongs to the reply: the event and the
   * audio take different paths and either can arrive first.
   */
  lookbackMs?: number;
  /**
   * A rise this long after `arm()` is too late to be the reply's start (it is more likely a
   * pause inside a reply whose start was missed); the onset stays unknown.
   */
  maxDelayMs?: number;
  /** Clock, for tests. */
  now?: () => number;
}

/** Reads the current level of a source, 0..1. */
export type LevelReader = () => number;

const DEFAULTS = {
  threshold: 0.01,
  silenceMs: 250,
  pollMs: 10,
  lookbackMs: 400,
  maxDelayMs: 1500,
} as const;

export class AudioOnsetTracker {
  private readonly threshold: number;
  private readonly silenceMs: number;
  private readonly pollMs: number;
  private readonly lookbackMs: number;
  private readonly maxDelayMs: number;
  private readonly now: () => number;

  private readLevel: LevelReader | null = null;
  private release: (() => void) | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private quietSince: number | null = null;
  private lastRise: number | null = null;
  private armedAt: number | null = null;
  private onset: number | null = null;
  private waiters: Array<(onset: number | null) => void> = [];

  constructor(options: AudioOnsetOptions = {}) {
    this.threshold = options.threshold ?? DEFAULTS.threshold;
    this.silenceMs = options.silenceMs ?? DEFAULTS.silenceMs;
    this.pollMs = options.pollMs ?? DEFAULTS.pollMs;
    this.lookbackMs = options.lookbackMs ?? DEFAULTS.lookbackMs;
    this.maxDelayMs = options.maxDelayMs ?? DEFAULTS.maxDelayMs;
    this.now = options.now ?? (() => performance.now());
  }

  /** Start reading `track`. Returns false when Web Audio isn't available. */
  listen(track: MediaStreamTrack): boolean {
    const reader = createTrackLevelReader(track);
    if (!reader) {
      return false;
    }
    this.start(reader.read, reader.close);
    return true;
  }

  /** Start reading levels from `read` (tests pass their own). */
  start(read: LevelReader, release: () => void = () => {}): void {
    this.stop();
    this.readLevel = read;
    this.release = release;
    this.quietSince = this.now();
    this.timer = setInterval(() => this.sample(), this.pollMs);
  }

  stop(): void {
    this.settle(null);
    if (this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.release?.();
    this.release = null;
    this.readLevel = null;
  }

  get listening(): boolean {
    return this.readLevel !== null;
  }

  /** A new reply began on the server (`avatar.speak_started`). */
  arm(): void {
    const now = this.now();
    this.settle(null); // waiters on the previous reply never get its onset now
    this.armedAt = now;
    this.onset =
      this.lastRise !== null && now - this.lastRise <= this.lookbackMs
        ? this.lastRise
        : null;
  }

  /** True between `arm()` and the next one, while the reply's onset can still be found. */
  get awaitingOnset(): boolean {
    return (
      this.listening &&
      this.armedAt !== null &&
      this.onset === null &&
      this.now() - this.armedAt <= this.maxDelayMs
    );
  }

  /**
   * The current reply's onset: at once if known, else when the viewer starts hearing it.
   * Resolves null after `timeoutMs`, or if another reply starts first.
   */
  whenOnset(timeoutMs: number): Promise<number | null> {
    if (this.onset !== null) {
      return Promise.resolve(this.onset);
    }
    if (!this.awaitingOnset) {
      return Promise.resolve(null);
    }
    return new Promise((resolve) => {
      const done = (onset: number | null): void => {
        clearTimeout(timer);
        resolve(onset);
      };
      const timer = setTimeout(() => {
        this.waiters = this.waiters.filter((w) => w !== done);
        resolve(null);
      }, timeoutMs);
      this.waiters.push(done);
    });
  }

  private settle(onset: number | null): void {
    const waiters = this.waiters;
    this.waiters = [];
    for (const waiter of waiters) {
      waiter(onset);
    }
  }

  /** When the viewer started hearing the current reply (same clock as `now`), if known. */
  get replyOnset(): number | null {
    return this.onset;
  }

  /** Read one level now; the poll timer calls this. Public for tests. */
  sample(): void {
    if (!this.readLevel) {
      return;
    }
    const now = this.now();
    if (this.readLevel() >= this.threshold) {
      if (this.quietSince !== null && now - this.quietSince >= this.silenceMs) {
        this.lastRise = now;
        if (
          this.armedAt !== null &&
          this.onset === null &&
          now - this.armedAt <= this.maxDelayMs
        ) {
          this.onset = now;
          this.settle(now);
        }
      }
      this.quietSince = null;
    } else if (this.quietSince === null) {
      this.quietSince = now;
    }
  }
}

/** RMS level of a live audio track through an AnalyserNode (not connected to the speakers). */
function createTrackLevelReader(
  track: MediaStreamTrack,
): { read: LevelReader; close: () => void } | null {
  const Ctx =
    globalThis.AudioContext ??
    (globalThis as unknown as { webkitAudioContext?: typeof AudioContext })
      .webkitAudioContext;
  if (!Ctx) {
    return null;
  }
  const context = new Ctx();
  const source = context.createMediaStreamSource(new MediaStream([track]));
  const analyser = context.createAnalyser();
  analyser.fftSize = 512;
  source.connect(analyser);
  const samples = new Float32Array(analyser.fftSize);
  // Started from a click, the context runs; if not, it resumes on the page's next gesture.
  void context.resume().catch(() => {});
  return {
    read: () => {
      if (context.state !== "running") {
        return 0;
      }
      analyser.getFloatTimeDomainData(samples);
      let sum = 0;
      for (const value of samples) {
        sum += value * value;
      }
      return Math.sqrt(sum / samples.length);
    },
    close: () => {
      source.disconnect();
      void context.close().catch(() => {});
    },
  };
}
