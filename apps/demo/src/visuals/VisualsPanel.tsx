"use client";

import { useEffect, useRef, useState } from "react";
import type { LiveAvatarSession } from "@heygen/liveavatar-web-sdk";
import {
  type Box,
  HyperFramesVisuals,
  type VisualLogEntry,
} from "@heygen/liveavatar-visuals";

function parseFace(value: string | null): Box | null {
  const parts = value?.split(",").map(Number) ?? [];
  if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n))) {
    return null;
  }
  const [x, y, w, h] = parts as [number, number, number, number];
  return { x, y, w, h };
}

export const DEFAULT_PACK_URL =
  process.env.NEXT_PUBLIC_VISUAL_PACK_URL ??
  "/visual-packs/brightline-support/1.1.0/";

const LOG_LIMIT = 50;

/**
 * Visual Packs prototype panel: preloads the pack, attaches the plugin to the session, and
 * offers a card palette (explicit triggers, as a LITE customer would use) plus a trigger log.
 */
export function VisualsPanel({
  sessionRef,
  height,
  packUrl = DEFAULT_PACK_URL,
  fromSession = false,
  avatarStageRef,
}: {
  sessionRef: React.RefObject<LiveAvatarSession | null>;
  height: number;
  packUrl?: string;
  /** Show the pack the session was started with instead of `packUrl`. */
  fromSession?: boolean;
  /** The element holding the avatar video: cards go on it and the plugin moves the avatar. */
  avatarStageRef?: React.RefObject<HTMLDivElement | null>;
}) {
  const stageRef = useRef<HTMLDivElement>(null);
  const visualsRef = useRef<HyperFramesVisuals | null>(null);
  const [cardIds, setCardIds] = useState<string[]>([]);
  const [status, setStatus] = useState<"loading" | "ready" | "error">(
    "loading",
  );
  const [log, setLog] = useState<VisualLogEntry[]>([]);

  useEffect(() => {
    const avatarStage = avatarStageRef?.current ?? null;
    const stage = stageRef.current;
    const session = sessionRef.current;
    if ((!avatarStage && !stage) || !session) {
      return;
    }
    const params = new URLSearchParams(window.location.search);
    const delay = params.get("visualDelay");
    const visuals = new HyperFramesVisuals({
      ...(fromSession ? {} : { packUrl }),
      // ?face=x,y,w,h: the avatar's face in its video, as fractions, so cards keep clear of it.
      ...(avatarStage
        ? { stage: { stage: avatarStage, face: parseFace(params.get("face")) } }
        : { container: stage! }),
      // Tuning knobs: ?visualTiming=fixed&visualDelay=250
      timing: params.get("visualTiming") === "fixed" ? "fixed" : "audio",
      ...(delay !== null && { showDelayMs: Number(delay) }),
      onLog: (entry) => {
        console.info("[visuals]", entry);
        setLog((prev) => [entry, ...prev].slice(0, LOG_LIMIT));
      },
    });
    visualsRef.current = visuals;
    session.use(visuals);
    if (fromSession) {
      // The plugin fetches the session's pack once the stream is ready.
      const timer = setInterval(() => {
        if (!visuals.loaded) return;
        clearInterval(timer);
        void visuals.loaded.then(() => {
          setCardIds(visuals.cardIds);
          setStatus(visuals.cardIds.length ? "ready" : "error");
        });
      }, 200);
      return () => {
        clearInterval(timer);
        visuals.destroy();
        visualsRef.current = null;
      };
    }
    visuals.load().then(
      () => {
        setCardIds(visuals.cardIds);
        setStatus("ready");
      },
      (error) => {
        console.error("[visuals] failed to load pack", error);
        setStatus("error");
      },
    );
    return () => {
      visuals.destroy();
      visualsRef.current = null;
    };
  }, [sessionRef, packUrl, fromSession, avatarStageRef]);

  return (
    <div
      className={`${avatarStageRef ? "w-[280px]" : "w-[360px]"} shrink-0 flex flex-col gap-2 rounded-lg bg-white/5 p-2`}
      style={avatarStageRef ? undefined : { height: height > 0 ? height : 400 }}
    >
      <div className="flex items-center justify-between text-xs text-gray-400">
        <span>Visuals · {status}</span>
        <button
          className="rounded px-2 py-0.5 bg-white/10 hover:bg-white/20"
          onClick={() => void visualsRef.current?.hide()}
        >
          Hide
        </button>
      </div>
      {!avatarStageRef && (
        <div
          ref={stageRef}
          className="relative w-full flex-1 min-h-0 overflow-hidden rounded-md bg-black/40"
        />
      )}
      <details className="shrink-0 text-xs text-gray-400">
        <summary className="cursor-pointer select-none">Show a card</summary>
        <div className="flex flex-wrap gap-1 pt-1">
          {cardIds.map((id) => (
            <button
              key={id}
              className="rounded px-1.5 py-0.5 text-[11px] bg-white/10 hover:bg-white/20 text-gray-200"
              onClick={() => void visualsRef.current?.show(id)}
            >
              {id}
            </button>
          ))}
        </div>
      </details>
      <div
        className={`${avatarStageRef ? "max-h-40" : "h-10"} shrink-0 overflow-y-auto font-mono text-[10px] leading-tight text-gray-400`}
      >
        {log.map((entry, i) => (
          <div key={i}>
            {entry.at_ms}ms {entry.source} {entry.event} {entry.card ?? ""}
            {entry.latency_ms !== undefined
              ? ` +${Math.round(entry.latency_ms)}ms`
              : ""}
            {entry.detail ? ` · ${entry.detail}` : ""}
          </div>
        ))}
      </div>
    </div>
  );
}
