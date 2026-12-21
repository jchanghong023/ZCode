import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ServiceCollection } from "@zcode/services";
import { setServiceLogWriter, type ServiceLogLevel } from "@zcode/services/logger";
import { AIREQ_ROLE_ADMINISTRATOR } from "@zcode/services/aireq";
import { createAIReqHttpServer } from "../../../packages/server/src/aireq/http.js";
import { createChatHttpServer } from "../../../packages/server/src/chat/http.js";
import { configureAIReqAdministrators } from "../../../packages/server/src/aireq/system-allowlist.js";

const page = "123e4567-e89b-42d3-a456-426614174000";
const client = "client-123e4567-e89b-42d3-a456-426614174001";
const rejected = "a12345678";
const address = "http://localhost";
const wsUrl = (employeeId: string) =>
  `${address}/ws?${new URLSearchParams({ employeeId, clientId: client, pageId: page })}`;

interface Peer {
  data: unknown;
  binaryType?: string;
  close(code: number, reason: string): void;
}
interface Upgrade {
  data: unknown;
  headers: Headers;
}
interface Listener {
  fetch(request: Request, server: unknown): Promise<Response> | Response;
  websocket: {
    open(peer: Peer): void;
    close(peer: Peer, code: number): void;
  };
}
let listener: Listener;
let chatListener: Listener;
const logs: { level: ServiceLogLevel; args: unknown[] }[] = [];

beforeEach(() => {
  const serve = Bun.serve;
  try {
    Object.assign(Bun, {
      serve(options: Listener) {
        listener = options;
        return { port: 0 };
      },
    });
    createAIReqHttpServer(new ServiceCollection(), {
      port: 0,
      discussionServices: new ServiceCollection(),
      discussionDirectory: "unused",
      downloadPublishedFile: async () => undefined,
      previewPublishedFile: async () => undefined,
      webProxyToken: "test-only-proxy-value",
    });
    const teamListener = listener;
    createChatHttpServer(new ServiceCollection(), {
      port: 0,
      downloadPublishedFile: async () => undefined,
      previewPublishedFile: async () => undefined,
    });
    chatListener = listener;
    listener = teamListener;
  } finally {
    Bun.serve = serve;
  }
  logs.length = 0;
  setServiceLogWriter((level, _, args) => logs.push({ level, args }));
});

afterEach(() => {
  configureAIReqAdministrators([]);
  setServiceLogWriter(undefined);
  vi.restoreAllMocks();
});

async function report(
  properties?: Record<string, unknown>,
  group = "web",
  name = "web_connection_diagnostic",
) {
  const response = await listener.fetch(
    new Request(`${address}/api/v1/telemetry/events`, {
      method: "POST",
      body: JSON.stringify({ kind: "arms", payload: { name, group, properties } }),
    }),
    {},
  );
  expect(response.status).toBe(202);
  expect(await response.text()).toBe("");
}

it("projects browser connection reports, dropping private properties and unrecognized versions", async () => {
  await report({
    surface: "discussion",
    phase: "close",
    status: "abnormal",
    closeCode: 1015,
    pageId: page,
    clientId: client,
    version: "1.2.3-rc.7",
    privateUrl: "private-marker",
  });
  await report({
    surface: "chat",
    phase: "initial",
    status: "denied",
    clientId: client,
    version: "private-marker",
  });
  await report({
    surface: "aireq",
    phase: "close",
    status: "abnormal",
    closeCode: "other",
    pageId: page,
  });
  expect(logs).toEqual([
    {
      level: "warn",
      args: [
        "Browser connection diagnostic",
        {
          surface: "discussion",
          phase: "close",
          status: "abnormal",
          closeCode: 1015,
          pageId: page,
          clientId: client,
          browserVersion: "1.2.3-rc.7",
        },
      ],
    },
    {
      level: "warn",
      args: [
        "Browser connection diagnostic",
        { surface: "chat", phase: "initial", status: "denied", clientId: client },
      ],
    },
    {
      level: "warn",
      args: [
        "Browser connection diagnostic",
        { surface: "aireq", phase: "close", status: "abnormal", closeCode: "other", pageId: page },
      ],
    },
  ]);
  expect(JSON.stringify(logs)).not.toContain("private-marker");
});

it("acknowledges but never logs malformed or misgrouped browser reports", async () => {
  const close = {
    surface: "chat",
    phase: "close",
    status: "abnormal",
    closeCode: 1002,
    pageId: page,
  };
  for (const overrides of [
    { surface: "unknown" },
    { phase: "unknown" },
    { phase: "startup", status: "denied" },
    { status: "failed" },
    { closeCode: 1001 },
    { closeCode: 1016 },
    { closeCode: 1002.5 },
    { closeCode: "1002" },
    { pageId: "private-marker", clientId: client },
    { pageId: undefined },
    { clientId: "private-marker" },
  ])
    await report({ ...close, ...overrides });
  await report(undefined);
  await report(close, "not-web");
  expect(logs).toEqual([]);
  await report(close);
  expect(logs).toHaveLength(1);
});

it("deduplicates by case-insensitive page, surface and phase within one window", async () => {
  const now = vi.spyOn(Date, "now").mockReturnValue(1000);
  const initial = {
    surface: "chat",
    phase: "initial",
    status: "failed",
    pageId: page,
    clientId: client,
  };
  await report(initial);
  await report({ ...initial, pageId: page.toUpperCase(), clientId: undefined, status: "denied" });
  await report({ ...initial, surface: "discussion" });
  await report({ ...initial, phase: "reconnect" });
  now.mockReturnValue(60_999);
  await report(initial);
  expect(logs.map(({ args }) => args[1])).toEqual([
    expect.objectContaining({ surface: "chat", phase: "initial", status: "failed" }),
    expect.objectContaining({ surface: "discussion", phase: "initial" }),
    expect.objectContaining({ surface: "chat", phase: "reconnect" }),
  ]);
  now.mockReturnValue(61_000);
  await report(initial);
  expect(logs).toHaveLength(4);
});

it("caps diagnostic logs across distinct pages and resumes after the window expires", async () => {
  const now = vi.spyOn(Date, "now").mockReturnValue(10_000);
  const makeReport = (n: number) => ({
    surface: "chat",
    phase: "startup",
    status: "failed",
    pageId: `00000000-0000-0000-0000-${n.toString(16).padStart(12, "0")}`,
  });
  for (let i = 0; i < 61; i++) await report(makeReport(i));
  expect(logs).toHaveLength(60);
  expect(logs.at(-1)?.args[1]).toMatchObject(makeReport(59));
  now.mockReturnValue(70_000);
  await report(makeReport(60));
  expect(logs.at(-1)?.args[1]).toMatchObject(makeReport(60));
});

it("redacts ordinary telemetry values before notifying the service log sink", async () => {
  await report({ password: "secret-fixture", attempts: 2, worked: false }, "web", "launch");
  expect(logs).toEqual([
    {
      level: "info",
      args: [
        "telemetry:accepted",
        {
          kind: "arms",
          payload: {
            name: "launch",
            group: "web",
            properties: { password: "[redacted]", attempts: 2, worked: false },
          },
        },
      ],
    },
  ]);
});

it("logs denied WebSocket handshakes without logging repeated HTTP admission probes or account names", async () => {
  const upgrade = vi.fn();
  const peer = { upgrade };
  const probe = await listener.fetch(new Request(wsUrl(rejected)), peer);
  expect(probe.status).toBe(403);
  expect(probe.headers.get("cache-control")).toBe("no-store");
  expect(logs).toEqual([]);
  const denied = await listener.fetch(
    new Request(wsUrl(rejected), { headers: { Upgrade: "WebSocket" } }),
    peer,
  );
  expect(denied.status).toBe(403);
  expect(upgrade).not.toHaveBeenCalled();
  expect(logs).toEqual([
    {
      level: "warn",
      args: [
        "WebSocket failure",
        expect.objectContaining({
          stage: "admission",
          surface: "aireq",
          reason: "not_allowlisted",
          status: 403,
          clientId: client,
          pageId: page,
        }),
      ],
    },
  ]);
  expect(JSON.stringify(logs)).not.toContain(rejected);
});

it.each([
  ["opaque", "192.0.2.17", "wrong-length", "127.0.0.1"],
  ["absent", "192.0.2.17", undefined, "127.0.0.1"],
  ["same-length wrong", "192.0.2.17", "fake-only-proxy-value", "127.0.0.1"],
  ["valid token and invalid address", "not-an-address", "test-only-proxy-value", "127.0.0.1"],
  [
    "valid token and IPv6 address",
    "2001:0DB8:0:0:0:0:0:23",
    "test-only-proxy-value",
    "2001:db8::23",
  ],
] as const)(
  "attributes accepted upgrades to the correct source: %s",
  async (_label, proxyPeer, token, ip) => {
    const headers = new Headers({ "x-zcode-proxy-peer": proxyPeer });
    if (token !== undefined) headers.set("x-zcode-proxy-token", token);
    const upgrade = vi.fn((_request: Request, _upgrade: Upgrade) => true);
    const response = await listener.fetch(
      new Request(wsUrl(AIREQ_ROLE_ADMINISTRATOR), { headers }),
      {
        requestIP: () => ({ address: "::ffff:127.0.0.1" }),
        upgrade,
      },
    );
    expect(response.body).toBeNull();
    expect(upgrade.mock.calls[0]?.[1].data).toMatchObject({ ip });
  },
);

it.each([
  { url: wsUrl(AIREQ_ROLE_ADMINISTRATOR), surface: "aireq" },
  { url: `${address}/ws/chat?clientId=${page}`, surface: "chat" },
])(
  "logs unsuccessful $surface upgrade attempts but not ordinary HTTP requests",
  async ({ url, surface }) => {
    const server = surface === "chat" ? chatListener : listener;
    const peer = { requestIP: () => undefined, upgrade: () => false };
    const plain = await server.fetch(new Request(url), peer);
    expect(plain.status).toBe(400);
    expect(logs).toEqual([]);
    const response = await server.fetch(
      new Request(url, { headers: { Upgrade: "websocket" } }),
      peer,
    );
    expect(response.status).toBe(400);
    expect(await response.text()).toBe("WebSocket upgrade required");
    expect(logs).toEqual([
      {
        level: "warn",
        args: [
          "WebSocket failure",
          expect.objectContaining({ stage: "upgrade", surface, reason: "upgrade_rejected" }),
        ],
      },
    ]);
  },
);

it("rejects an account that loses admission in between the upgrade and socket opening", async () => {
  configureAIReqAdministrators([rejected]);
  const peer: Peer = { data: undefined, close: vi.fn() };
  await listener.fetch(new Request(wsUrl(rejected)), {
    requestIP: () => undefined,
    upgrade(_request: Request, { data }: Upgrade) {
      peer.data = data;
      return true;
    },
  });
  configureAIReqAdministrators([]);
  listener.websocket.open(peer);
  expect(peer.close).toHaveBeenCalledExactlyOnceWith(4003, "AIReq allowlist");
  listener.websocket.close(peer, 4003);
  expect(logs).toEqual([
    {
      level: "warn",
      args: [
        "WebSocket failure",
        expect.objectContaining({
          stage: "admission",
          reason: "admission_revoked",
          closeCode: 4003,
        }),
      ],
    },
  ]);
});

it("closes an accepted chat socket when required services are missing and logs abnormal closures", async () => {
  const peer: Peer = { data: undefined, close: vi.fn() };
  await chatListener.fetch(new Request(`${address}/ws/chat?clientId=${page}`), {
    upgrade(_request: Request, { data }: Upgrade) {
      peer.data = data;
      return true;
    },
  });
  chatListener.websocket.open(peer);
  expect(peer.close).toHaveBeenCalledExactlyOnceWith(1011, "Connection setup failed");
  chatListener.websocket.close(peer, 1011);
  expect(logs).toEqual([
    {
      level: "error",
      args: [
        "WebSocket failure",
        expect.objectContaining({
          surface: "chat",
          stage: "setup",
          reason: "service_not_registered",
        }),
      ],
    },
    {
      level: "warn",
      args: [
        "WebSocket failure",
        expect.objectContaining({ surface: "chat", stage: "close", closeCode: 1011 }),
      ],
    },
  ]);
});
