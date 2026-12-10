import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { API_URL, SDK_VERSION, SDK_VERSION_HEADER } from "../const";
import { SessionAPIClient } from "./SessionApiClient";

const okResponse = () =>
  new Response(JSON.stringify({ code: 1000, data: {} }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });

const sentHeaders = (fetchSpy: ReturnType<typeof vi.spyOn>) =>
  (fetchSpy.mock.calls[0]![1] as RequestInit).headers as Record<string, string>;

describe("SessionAPIClient SDK version header", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("matches the package.json version", () => {
    const pkg = JSON.parse(
      readFileSync(resolve(__dirname, "../../package.json"), "utf8"),
    );
    expect(SDK_VERSION).toBe(pkg.version);
  });

  it("sends the SDK version to the LiveAvatar API", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(okResponse());
    await new SessionAPIClient("token").startSession();

    expect(fetchSpy.mock.calls[0]![0]).toBe(`${API_URL}/v1/sessions/start`);
    expect(sentHeaders(fetchSpy)[SDK_VERSION_HEADER]).toBe(SDK_VERSION);
  });

  it("does not send it to a custom API url", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(okResponse());
    await new SessionAPIClient(
      "token",
      "https://proxy.example.com",
    ).startSession();

    expect(sentHeaders(fetchSpy)).not.toHaveProperty(SDK_VERSION_HEADER);
  });
});
