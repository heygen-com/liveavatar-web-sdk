"use client";

import { useEffect, useRef, useState } from "react";
import type { LiveAvatarSession } from "@heygen/liveavatar-web-sdk";
import {
  HyperFramesVisuals,
  type VisualLogEntry,
} from "@heygen/liveavatar-visuals";

export const DEFAULT_PACK_URL =
  process.env.NEXT_PUBLIC_VISUAL_PACK_URL ??
  "/visual-packs/brightline-support/1.0.0/";

const LOG_LIMIT = 50;

/**
 * Visual Packs prototype panel: preloads the pack, attaches the plugin to the session, and
 * offers a card palette (explicit triggers, as a LITE customer would use) plus a trigger log.
 */
export function VisualsPanel({
  sessionRef,
  height,
  packUrl = DEFAULT_PACK_URL,
}: {
  sessionRef: React.RefObject<LiveAvatarSession | null>;
  height: number;
  packUrl?: string;
}) {
  const stageRef = useRef<HTMLDivElement>(null);
  const visualsRef = useRef<HyperFramesVisuals | null>(null);
  const [cardIds, setCardIds] = useState<string[]>([]);
  const [status, setStatus] = useState<"loading" | "ready" | "error">(
    "loading",
  );
  const [log, setLog] = useState<VisualLogEntry[]>([]);

  useEffect(() => {
    const stage = stageRef.current;
    const session = sessionRef.current;
    if (!stage || !session) {
      return;
    }
    const visuals = new HyperFramesVisuals({
      packUrl,
      container: stage,
      // Prototype tuning knob: ?visuals&visualDelay=250
      showDelayMs: Number(
        new URLSearchParams(window.location.search).get("visualDelay") ?? 0,
      ),
      onLog: (entry) => {
        console.info("[visuals]", entry);
        setLog((prev) => [entry, ...prev].slice(0, LOG_LIMIT));
      },
    });
    visualsRef.current = visuals;
    session.use(visuals);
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
  }, [sessionRef, packUrl]);

  return (
    <div
      className="w-[360px] shrink-0 flex flex-col gap-2 rounded-lg bg-white/5 p-2"
      style={{ height: height > 0 ? height : 400 }}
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
      <div
        ref={stageRef}
        className="relative w-full flex-1 min-h-0 overflow-hidden rounded-md bg-black/40"
      />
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
      <div className="h-10 shrink-0 overflow-y-auto font-mono text-[10px] leading-tight text-gray-400">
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
