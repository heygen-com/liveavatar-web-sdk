"use client";

/**
 * Visual Packs lab (LA-2565): runs the visuals plugin without a LiveAvatar session, so the
 * pack, the plugin and their timings can be checked on their own. "Client" buttons call
 * show() like a LITE customer would; "Agent" buttons replay what the FULL agent sends
 * (prepare as soon as the tag is seen, show when the anchor word plays).
 */
import { useEffect, useRef, useState } from "react";
import {
  HyperFramesVisuals,
  VisualLogEntry,
} from "../../src/visuals/HyperFramesVisuals";
import { DEFAULT_PACK_URL } from "../../src/visuals/VisualsPanel";

// Typical gap between the LLM emitting a tag and its anchor word being heard.
const AGENT_HEAD_START_MS = 600;

export default function VisualsLab() {
  const stageRef = useRef<HTMLDivElement>(null);
  const visualsRef = useRef<HyperFramesVisuals | null>(null);
  const counter = useRef(0);
  const [cards, setCards] = useState<string[]>([]);
  const [status, setStatus] = useState("loading");
  const [log, setLog] = useState<VisualLogEntry[]>([]);

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) {
      return;
    }
    const visuals = new HyperFramesVisuals({
      packUrl: DEFAULT_PACK_URL,
      container: stage,
      onLog: (entry) => {
        console.info("[visuals]", JSON.stringify(entry));
        setLog((prev) => [entry, ...prev].slice(0, 80));
      },
    });
    visualsRef.current = visuals;
    const started = performance.now();
    visuals.load().then(
      () => {
        setCards(visuals.cardIds);
        setStatus(`ready in ${Math.round(performance.now() - started)} ms`);
        console.info("[visuals] ready");
      },
      (error) => setStatus(`error: ${String(error)}`),
    );
    return () => visuals.destroy();
  }, []);

  const agentShow = (card: string) => {
    const id = `lab-${++counter.current}`;
    visualsRef.current?.handleCommand({ type: "visual.prepare", id, card });
    setTimeout(
      () =>
        visualsRef.current?.handleCommand({ type: "visual.show", id, card }),
      AGENT_HEAD_START_MS,
    );
  };

  return (
    <div className="min-h-screen bg-zinc-900 text-gray-200 p-6 flex gap-6">
      <div className="flex flex-col gap-3 w-[420px]">
        <h1 className="text-lg font-medium">Visual Packs lab</h1>
        <p className="text-xs text-gray-400">
          {DEFAULT_PACK_URL} · {status}
        </p>
        <div
          ref={stageRef}
          id="stage"
          className="relative w-full overflow-hidden rounded-md"
          style={{
            aspectRatio: "3 / 4",
            background:
              "repeating-conic-gradient(#333 0 25%, #444 0 50%) 0 0 / 24px 24px",
          }}
        />
        <button
          id="hide"
          className="rounded px-2 py-1 bg-white/10 hover:bg-white/20 text-sm"
          onClick={() => void visualsRef.current?.hide()}
        >
          Hide
        </button>
      </div>
      <div className="flex flex-col gap-3 flex-1">
        <div className="grid grid-cols-[auto_auto_1fr] gap-x-2 gap-y-1 items-center text-xs">
          {cards.map((card) => (
            <div key={card} className="contents">
              <button
                data-client={card}
                className="rounded px-2 py-0.5 bg-white/10 hover:bg-white/20"
                onClick={() => void visualsRef.current?.show(card)}
              >
                client
              </button>
              <button
                data-agent={card}
                className="rounded px-2 py-0.5 bg-indigo-500/30 hover:bg-indigo-500/50"
                onClick={() => agentShow(card)}
              >
                agent
              </button>
              <span>{card}</span>
            </div>
          ))}
        </div>
        <div className="font-mono text-[11px] leading-tight text-gray-400">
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
    </div>
  );
}
