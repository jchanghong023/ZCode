import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { ServiceCollection } from "@zcode/services";
import { FREE_DISCUSSION_PROTOCOL } from "@zcode/services/zcode-agent";
import { createAIReqHttpServer } from "../../../packages/server/src/aireq/http.js";
import { createChatHttpServer } from "../../../packages/server/src/chat/http.js";

interface CapturedServeOptions {
  fetch: (request: Request, server: unknown) => Promise<Response> | Response;
  websocket: Record<string, unknown>;
  port?: number;
  hostname?: string;
}

const VALID_UUID = "123e4567-e89b-42d3-a456-426614174000";
// Built-in administrator identifier from the service contract; not a real person.
const ADMIN_EMPLOYEE = "g00000000";

let aireq: CapturedServeOptions;
let chat: CapturedServeOptions;
const upgradeMock = vi.fn((..._args: unknown[]) => false);
const download = vi.fn(
  async (id: string): Promise<Response | undefined> =>
    id === VALID_UUID ? new Response("file-bytes") : undefined,
);
const preview = vi.fn(
  async (id: string): Promise<Response | undefined> =>
    id === VALID_UUID
      ? new Response("preview-bytes", { headers: { "content-type": "image/png" } })
      : undefined,
);
const fakeServer = {
  requestIP: () => ({ address: "127.0.0.1" }),
  upgrade: (...args: unknown[]) => upgradeMock(...args),
};

function request(path: string, init?: RequestInit, listener = aireq): Promise<Response> {
  return Promise.resolve(listener.fetch(new Request(`http://127.0.0.1${path}`, init), fakeServer));
}

const originalServe = Bun.serve;
const bunMutable = Bun as unknown as { serve: unknown };

beforeAll(() => {
  const listeners: CapturedServeOptions[] = [];
  bunMutable.serve = (options: CapturedServeOptions) => {
    listeners.push(options);
    return { port: 4567 };
  };
  const options = {
    host: "127.0.0.1",
    port: 0,
    downloadPublishedFile: download,
    previewPublishedFile: preview,
  };
  createAIReqHttpServer(new ServiceCollection(), {
    ...options,
    discussionServices: new ServiceCollection(),
    discussionDirectory: "/nonexistent/discussion-fixture",
  });
  createChatHttpServer(new ServiceCollection(), options);
  aireq = listeners[0]!;
  chat = listeners[1]!;
});

afterAll(() => {
  bunMutable.serve = originalServe;
  vi.restoreAllMocks();
});

describe("createHttpServer routes (serve stubbed, no port bound)", () => {
  it("serves same-origin client config without caching and with referrer policy", async () => {
    const res = await request("/api/v1/client/configs");
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("referrer-policy")).toBe("no-referrer");
    const body = (await res.json()) as {
      code: number;
      data: { configs: { feedbackUrl: unknown } };
    };
    expect(body.code).toBe(0);
    expect(body.data.configs.feedbackUrl).toBeTypeOf("object");
  });

  it("validates published-file download ids and query strings before delegating", async () => {
    expect((await request("/api/v1/chat/files/not-a-uuid")).status).toBe(400);
    expect((await request(`/api/v1/chat/files/${VALID_UUID}?x=1`)).status).toBe(400);
    expect(download).not.toHaveBeenCalled();

    const missing = await request("/api/v1/chat/files/00000000-0000-0000-0000-000000000000");
    expect(missing.status).toBe(404);
    expect(await missing.text()).toBe("文件不存在或已不可用。");

    const hit = await request(`/api/v1/chat/files/${VALID_UUID}`);
    expect(hit.status).toBe(200);
    expect(await hit.text()).toBe("file-bytes");
    expect(download).toHaveBeenCalledWith(VALID_UUID);
  });

  it("validates published-file preview ids and query strings before delegating", async () => {
    expect((await request("/api/v1/chat/files/not-a-uuid/preview")).status).toBe(400);
    expect((await request(`/api/v1/chat/files/${VALID_UUID}/preview?x=1`)).status).toBe(400);
    const encoded = await request(`/api/v1/chat/files/${VALID_UUID}%2fcontent/preview`);
    expect(encoded.status).toBe(400);
    expect(await encoded.text()).toBe("预览地址无效。");
    expect(preview).not.toHaveBeenCalled();

    const missing = await request(
      "/api/v1/chat/files/00000000-0000-0000-0000-000000000000/preview",
    );
    expect(missing.status).toBe(404);
    expect(await missing.text()).toBe("文件不存在或已不可用。");

    const hit = await request(`/api/v1/chat/files/${VALID_UUID}/preview`);
    expect(hit.status).toBe(200);
    expect(hit.headers.get("content-type")).toBe("image/png");
    expect(await hit.text()).toBe("preview-bytes");
    expect(preview).toHaveBeenCalledWith(VALID_UUID);
  });

  it("accepts telemetry events and rejects malformed payloads", async () => {
    const badJson = await request("/api/v1/telemetry/events", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{not-json",
    });
    expect(badJson.status).toBe(400);
    expect(await badJson.json()).toMatchObject({ error: { code: "INVALID_ARGUMENT" } });

    const badSchema = await request("/api/v1/telemetry/events", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ kind: "arms", payload: { name: "x", group: "web", extra: 1 } }),
    });
    expect(badSchema.status).toBe(400);

    const arms = await request("/api/v1/telemetry/events", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        kind: "arms",
        payload: { name: "some_event", group: "web", properties: { phase: "startup" } },
      }),
    });
    expect(arms.status).toBe(202);

    const diagnostic = await request("/api/v1/telemetry/events", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        kind: "arms",
        payload: {
          name: "web_connection_diagnostic",
          group: "web",
          properties: {
            phase: "startup",
            status: "failed",
            surface: "chat",
            pageId: VALID_UUID,
            version: "1.2.3",
          },
        },
      }),
    });
    expect(diagnostic.status).toBe(202);

    const ui = await request("/api/v1/telemetry/events", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        kind: "ui",
        payload: {
          elementName: "button",
          eventRegion: "panel",
          eventType: "click",
          eventExtraDetail: {},
          context: {
            clientTimezone: "UTC",
            clientLanguage: "en",
            screenResolution: "800x600",
          },
        },
      }),
    });
    expect(ui.status).toBe(202);
  });

  it("returns a generic 500 without leaking internals when a handler throws", async () => {
    download.mockRejectedValueOnce(new Error("internal-secret-detail"));
    const res = await request(`/api/v1/chat/files/${VALID_UUID}`);
    expect(res.status).toBe(500);
    const text = await res.text();
    expect(text).not.toContain("internal-secret-detail");
    expect(JSON.parse(text)).toMatchObject({
      error: { code: "INTERNAL_ERROR", message: "请求未能完成，请稍后重试。" },
    });
  });

  it("validates /ws query keys, page id and identity before admission", async () => {
    const employee = encodeURIComponent(ADMIN_EMPLOYEE);
    const client = encodeURIComponent("client-1");
    expect((await request(`/ws?employeeId=${employee}&clientId=${client}&debug=1`)).status).toBe(
      400,
    );
    expect(
      (await request(`/ws?employeeId=${employee}&employeeId=${employee}&clientId=${client}`))
        .status,
    ).toBe(400);
    expect(
      (await request(`/ws?employeeId=${employee}&clientId=${client}&pageId=not-a-uuid`)).status,
    ).toBe(400);
    const badIdentity = await request(`/ws?employeeId=bad!&clientId=${client}`);
    expect(badIdentity.status).toBe(400);
    expect(await badIdentity.json()).toMatchObject({ error: { code: "INVALID_IDENTITY" } });
    expect(upgradeMock).not.toHaveBeenCalled();
  });

  it("denies a synthetic non-allowlisted employee with 403", async () => {
    const res = await request("/ws?employeeId=a12345678&clientId=client-1");
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ error: { code: "NOT_ALLOWLISTED" } });
  });

  it("attempts upgrade for an allowed employee and reports upgrade-required when refused", async () => {
    const res = await request(
      `/ws?employeeId=${ADMIN_EMPLOYEE}&clientId=client-1&pageId=${VALID_UUID}`,
    );
    expect(res.status).toBe(400);
    expect(await res.text()).toBe("WebSocket upgrade required");
    expect(upgradeMock).toHaveBeenCalledTimes(1);
    const upgradeCall = upgradeMock.mock.calls[0] as unknown[];
    expect(upgradeCall[1]).toMatchObject({
      data: {
        kind: "aireq",
        discussion: false,
        identity: { employeeId: ADMIN_EMPLOYEE, clientId: "client-1" },
      },
    });
  });

  it("marks discussion-protocol upgrades in the response headers", async () => {
    upgradeMock.mockClear();
    const res = await request(`/ws?employeeId=${ADMIN_EMPLOYEE}&clientId=client-1`, {
      headers: { "Sec-WebSocket-Protocol": FREE_DISCUSSION_PROTOCOL },
    });
    expect(res.status).toBe(400);
    expect(res.headers.get("sec-websocket-protocol")).toBe(FREE_DISCUSSION_PROTOCOL);
    const upgradeCall = upgradeMock.mock.calls[0] as unknown[];
    expect(upgradeCall[1]).toMatchObject({ data: { kind: "aireq", discussion: true } });
  });

  it("validates /ws/chat client ids and attempts upgrade only for opaque ids", async () => {
    expect((await request("/ws/chat?clientId=not-a-uuid", undefined, chat)).status).toBe(400);
    expect((await request(`/ws/chat?clientId=${VALID_UUID}&employeeId=${ADMIN_EMPLOYEE}`, undefined, chat)).status).toBe(400);
    expect((await request(`/ws/chat?clientId=${VALID_UUID}&clientId=${VALID_UUID}`, undefined, chat)).status).toBe(
      400,
    );
    upgradeMock.mockClear();
    const res = await request(`/ws/chat?clientId=${VALID_UUID}`, undefined, chat);
    expect(res.status).toBe(400);
    expect(await res.text()).toBe("WebSocket upgrade required");
    expect(upgradeMock).toHaveBeenCalledTimes(1);
    const upgradeCall = upgradeMock.mock.calls[0] as unknown[];
    expect(upgradeCall[1]).toMatchObject({ data: { kind: "chat", clientId: VALID_UUID } });
  });

  it("does not offer the other product's channel or the withdrawn page", async () => {
    upgradeMock.mockClear();
    const upgrade = { headers: { Upgrade: "websocket" } };
    expect((await request(`/ws/chat?clientId=${VALID_UUID}`, upgrade)).status).toBe(404);
    expect((await request(`/ws?employeeId=${ADMIN_EMPLOYEE}&clientId=${VALID_UUID}`, upgrade, chat)).status).toBe(404);
    for (const listener of [aireq, chat]) {
      expect((await request("/chat", undefined, listener)).status).toBe(404);
      expect((await request("/chat/", undefined, listener)).status).toBe(404);
    }
    expect(upgradeMock).not.toHaveBeenCalled();
  });

  it("falls through to 404 for unknown paths while keeping security headers", async () => {
    const res = await request("/definitely/not/here");
    expect(res.status).toBe(404);
    expect(res.headers.get("referrer-policy")).toBe("no-referrer");
  });
});
