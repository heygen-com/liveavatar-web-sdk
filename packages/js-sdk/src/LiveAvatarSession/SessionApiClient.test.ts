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

describe("SessionAPIClient credentials and GET paths", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("sends cookies on session calls, and a caller's params can't change that", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async () => okResponse());
    const client = new SessionAPIClient("token");
    await client.startSession();
    await (
      client as unknown as {
        request: (path: string, params: RequestInit) => Promise<unknown>;
      }
    ).request("/v1/sessions/keep-alive", {
      method: "POST",
      credentials: "omit",
    });

    expect((fetchSpy.mock.calls[0]![1] as RequestInit).credentials).toBe(
      "include",
    );
    expect((fetchSpy.mock.calls[1]![1] as RequestInit).credentials).toBe(
      "include",
    );
  });

  it("GETs with the Bearer token alone", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(okResponse());
    await new SessionAPIClient("token").get("/v1/visual-packs/session-bundle");

    expect(fetchSpy.mock.calls[0]![0]).toBe(
      `${API_URL}/v1/visual-packs/session-bundle`,
    );
    expect((fetchSpy.mock.calls[0]![1] as RequestInit).credentials).toBe(
      "omit",
    );
  });

  it("GETs under a custom API url's path", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(okResponse());
    await new SessionAPIClient("token", "https://proxy.example.com/la/").get(
      "/v1/visual-packs/session-bundle",
    );

    expect(fetchSpy.mock.calls[0]![0]).toBe(
      "https://proxy.example.com/la//v1/visual-packs/session-bundle",
    );
  });

  it.each([
    "https://evil.example/v1/x",
    "v1/x",
    "/v1/../internal/x",
    "/v1/%2e%2e/admin",
    "/v1/.%2e/admin",
    "/v1/./x",
  ])("refuses to GET %s, which leaves the API url", async (path) => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(okResponse());

    await expect(new SessionAPIClient("token").get(path)).rejects.toThrow(
      /outside the API url/,
    );
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
