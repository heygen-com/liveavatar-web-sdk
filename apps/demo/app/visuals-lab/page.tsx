"use client";

/**
 * Visual Packs lab (LA-2565): runs the visuals plugin without a LiveAvatar session, so the
 * pack, the plugin and their timings can be checked on their own. "Client" buttons call
 * show() like a LITE customer would; "Agent" buttons replay what the FULL agent sends
 * (prepare as soon as the tag is seen, show when the anchor word plays).
 *
 * `?pack=/visual-packs/<name>/<version>/` loads another pack from this site; `?stress` adds
 * cards with over-long text to check text fitting.
 */
import { useEffect, useRef, useState } from "react";
import {
  HyperFramesVisuals,
  type PackCard,
  type PackCards,
  type VisualLogEntry,
} from "@heygen/liveavatar-visuals";
import { DEFAULT_PACK_URL } from "../../src/visuals/VisualsPanel";

// Typical gap between the LLM emitting a tag and its anchor word being heard.
const AGENT_HEAD_START_MS = 600;

const LONG =
  "An unusually long piece of text that keeps going well past what this template was designed to hold";

/** Cards with text at (or past) each prop's limit, for the text-fitting checks. */
const STRESS_CARDS: Record<string, PackCard> = {
  stress_product: {
    template: "product_card",
    when: "lab only",
    props: {
      eyebrow: "Enterprise add-on for regulated industries",
      name: "Brightline Compliance Suite for Healthcare Teams",
      price: "$1,299,999.99 per seat",
      period:
        "per user per month, billed annually with a three-year minimum commitment",
      features: [LONG, LONG, LONG, LONG, "dropped: past max_items"],
      badge: "Recommended for organisations over 500 seats",
    },
  },
  stress_steps: {
    template: "steps",
    when: "lab only",
    props: {
      title:
        "How to move every project, file and comment from your old workspace into Brightline",
      steps: [LONG, LONG, LONG, LONG, LONG, "dropped: past max_items"],
    },
  },
  stress_lower_third: {
    template: "lower_third",
    when: "lab only",
    props: {
      title:
        "Brightline enterprise support for customers in every time zone worldwide",
      subtitle: `${LONG}, and then some more words so that two lines are not enough either`,
    },
  },
};

function labPackUrl(params: URLSearchParams): string {
  const pack = params.get("pack");
  return pack && /^\/visual-packs\/[\w./-]+\/$/.test(pack)
    ? pack
    : DEFAULT_PACK_URL;
}

async function labCards(packUrl: string, stress: boolean): Promise<PackCards> {
  const cards = (await fetch(`${packUrl}cards.json`).then((r) =>
    r.json(),
  )) as PackCards;
  return stress
    ? { ...cards, cards: { ...cards.cards, ...STRESS_CARDS } }
    : cards;
}

export default function VisualsLab() {
  const stageRef = useRef<HTMLDivElement>(null);
  const visualsRef = useRef<HyperFramesVisuals | null>(null);
  const counter = useRef(0);
  const [cards, setCards] = useState<string[]>([]);
  const [status, setStatus] = useState("loading");
  const [log, setLog] = useState<VisualLogEntry[]>([]);
  const [packUrl, setPackUrl] = useState(DEFAULT_PACK_URL);

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) {
      return;
    }
    const params = new URLSearchParams(window.location.search);
    const url = labPackUrl(params);
    setPackUrl(url);
    let visuals: HyperFramesVisuals | null = null;
    let cancelled = false;
    const started = performance.now();
    labCards(url, params.has("stress"))
      .then((cards) => {
        if (cancelled) {
          return;
        }
        visuals = new HyperFramesVisuals({
          packUrl: url,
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
          {packUrl} · {status}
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
