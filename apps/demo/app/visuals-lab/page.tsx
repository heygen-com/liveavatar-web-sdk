"use client";

/**
 * Visual Packs lab (LA-2565): runs the visuals plugin without a LiveAvatar session, so a
 * published pack, the plugin and their timings can be checked on their own. "Client" buttons
 * call show() like a LITE customer would; "Agent" buttons replay what the FULL agent sends
 * (prepare as soon as the tag is seen, show when the anchor word plays).
 *
 * `?pack=vp_...` loads that pack's newest published version from the LiveAvatar API (through
 * this demo's server, which holds the API key); `&version=1.2.0` picks a version. Templates come
 * from the pack CDN. `?stress` adds a copy of every card with over-long text, to check text
 * fitting.
 */
import { useEffect, useRef, useState } from "react";
import {
  HyperFramesVisuals,
  type HostedManifest,
  type PackCard,
  type PackCards,
  type VisualLogEntry,
} from "@heygen/liveavatar-visuals";

// Typical gap between the LLM emitting a tag and its anchor word being heard.
const AGENT_HEAD_START_MS = 600;

const LONG =
  "An unusually long piece of text that keeps going well past what this template was designed to hold";

interface LabPack {
  pack: string;
  version: string;
  base_url: string;
  manifest: HostedManifest;
  cards: Record<string, PackCard>;
}

/** Each card again with every text prop over-long and every list one item past full. */
function stressCards(
  cards: Record<string, PackCard>,
): Record<string, PackCard> {
  const stressed: Record<string, PackCard> = {};
  for (const [id, card] of Object.entries(cards)) {
    const props: Record<string, unknown> = {};
    for (const [name, value] of Object.entries(card.props ?? {})) {
      props[name] = Array.isArray(value)
        ? [...value.map(() => LONG), "dropped: past max_items"]
        : typeof value === "string"
          ? `${LONG}, ${value}`
          : value;
    }
    stressed[`stress_${id}`] = { ...card, when: "lab only", props } as PackCard;
  }
  return stressed;
}

async function loadLabPack(params: URLSearchParams): Promise<LabPack> {
  const pack = params.get("pack");
  if (!pack) {
    throw new Error("add ?pack=vp_... to the URL");
  }
  const query = new URLSearchParams({ pack });
  const version = params.get("version");
  if (version) {
    query.set("version", version);
  }
  const res = await fetch(`/api/visual-pack?${query}`);
  const body = (await res.json()) as LabPack | { error: string };
  if (!res.ok || "error" in body) {
    throw new Error("error" in body ? body.error : `HTTP ${res.status}`);
  }
  return body;
}

export default function VisualsLab() {
  const stageRef = useRef<HTMLDivElement>(null);
  const visualsRef = useRef<HyperFramesVisuals | null>(null);
  const counter = useRef(0);
  const [cards, setCards] = useState<string[]>([]);
  const [status, setStatus] = useState("loading");
  const [log, setLog] = useState<VisualLogEntry[]>([]);
  const [label, setLabel] = useState("");

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) {
      return;
    }
    const params = new URLSearchParams(window.location.search);
    let visuals: HyperFramesVisuals | null = null;
    let cancelled = false;
    const started = performance.now();
    loadLabPack(params)
      .then((pack) => {
        if (cancelled) {
          return;
        }
        setLabel(`${pack.pack}@${pack.version}`);
        const cards: PackCards = {
          pack: pack.pack,
          version: pack.version,
          cards: params.has("stress")
            ? { ...pack.cards, ...stressCards(pack.cards) }
            : pack.cards,
        };
        visuals = new HyperFramesVisuals({
          packUrl: pack.base_url,
          manifest: pack.manifest,
          cards,
          container: stage,
          onLog: (entry) => {
            console.info("[visuals]", JSON.stringify(entry));
            setLog((prev) => [entry, ...prev].slice(0, 80));
          },
        });
        visualsRef.current = visuals;
        return visuals.load().then(() => {
          setCards(visuals?.cardIds ?? []);
          setStatus(`ready in ${Math.round(performance.now() - started)} ms`);
          console.info("[visuals] ready");
        });
      })
      .catch((error) => setStatus(`error: ${String(error)}`));
    return () => {
      cancelled = true;
      visuals?.destroy();
      visualsRef.current = null;
    };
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
          {label || "no pack"} · {status}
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
