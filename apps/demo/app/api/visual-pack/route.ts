import { NextRequest } from "next/server";
import { API_KEY, API_URL } from "../secrets";

/**
 * A published Visual Pack version from the LiveAvatar API, for the visuals lab: its CDN base
 * URL, manifest and cards. `?pack=vp_...` picks the pack; `&version=1.2.0` a version (default:
 * the newest published one). The API key stays on this server.
 */
interface PackVersion {
  version: string;
  status: string;
  base_url: string;
  manifest: unknown;
  cards: unknown;
}

const PACK_ID = /^vp_[A-Za-z0-9]{1,64}$/;
const VERSION = /^\d{1,4}\.\d{1,4}\.\d{1,4}$/;

export async function GET(request: NextRequest) {
  const pack = request.nextUrl.searchParams.get("pack") ?? "";
  const version = request.nextUrl.searchParams.get("version");
  if (!PACK_ID.test(pack) || (version !== null && !VERSION.test(version))) {
    return Response.json(
      { error: "pack must be vp_... and version like 1.2.0" },
      { status: 400 },
    );
  }
  const res = await fetch(`${API_URL}/v1/visual-packs/${pack}`, {
    headers: { "X-API-KEY": API_KEY },
    cache: "no-store",
  });
  if (!res.ok) {
    return Response.json(
      { error: `LiveAvatar API: HTTP ${res.status}` },
      { status: res.status },
    );
  }
  const body = (await res.json()) as { data?: { versions?: PackVersion[] } };
  // Newest first; a revoked version is never offered.
  const published = (body.data?.versions ?? []).filter(
    (v) => v.status === "published",
  );
  const chosen = version
    ? published.find((v) => v.version === version)
    : published[0];
  if (!chosen) {
    return Response.json(
      { error: "no such published version" },
      { status: 404 },
    );
  }
  return Response.json({
    pack,
    version: chosen.version,
    base_url: chosen.base_url,
    manifest: chosen.manifest,
    cards: chosen.cards,
  });
}
