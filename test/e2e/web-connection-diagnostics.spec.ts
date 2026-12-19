import { expect, test, type Page, type WebSocketRoute } from "@playwright/test";
import { redAdministrator, signIn } from "./aireq-discussion-browser.ts";

function diagnosticResponse(page: Page, phase: string) {
  return page.waitForResponse((response) => {
    const request = response.request();
    if (new URL(request.url()).pathname !== "/api/v1/telemetry/events" || request.method() !== "POST")
      return false;
    const body = request.postDataJSON();
    return body?.kind === "arms" && body.payload?.name === "web_connection_diagnostic" &&
      body.payload.properties?.phase === phase;
  });
}

const uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
const version = /^\d+\.\d+\.\d+(?:-[a-z]+(?:\.\d+)?)?$/;
const privateCloseReason = "synthetic-private-close-reason";

test("工作台初连失败、异常关闭和重连失败通过同源无凭据诊断并可恢复", async ({ page, context }) => {
  let reject = true;
  let socket: WebSocketRoute | undefined;
  let handshake: URL | undefined;
  await page.routeWebSocket(/\/ws\?/, (route) => {
    handshake = new URL(route.url());
    if (reject) return route.close({ code: 1011, reason: privateCloseReason });
    socket = route;
    route.connectToServer();
  });

  await page.goto("/");
  await context.addCookies([{ name: "synthetic-private-cookie", value: "not-a-credential", url: page.url() }]);
  const initial = diagnosticResponse(page, "initial");
  await signIn(page, redAdministrator);
  await expect(page.getByRole("alert")).toContainText("暂时无法连接工作台");
  const first = await initial;
  expect(first.status()).toBe(202);
  expect(new URL(first.url()).origin).toBe(new URL(page.url()).origin);
  expect(await first.request().allHeaders()).not.toHaveProperty("cookie");
  const identity = {
    pageId: handshake?.searchParams.get("pageId"),
    clientId: handshake?.searchParams.get("clientId"),
    version: expect.stringMatching(version),
  };
  expect(identity.pageId).toMatch(uuid);
  expect(first.request().postDataJSON()).toEqual({
    kind: "arms",
    payload: {
      name: "web_connection_diagnostic",
      group: "web",
      properties: { ...identity, surface: "aireq", phase: "initial", status: "failed" },
    },
  });

  const menu = page.getByRole("button", { name: /^工号与界面菜单，/ });
  reject = false;
  await page.getByRole("button", { name: "重新连接", exact: true }).click();
  await expect(menu).toBeVisible();

  reject = true;
  const disconnected = diagnosticResponse(page, "close");
  const reconnect = diagnosticResponse(page, "reconnect");
  expect(socket).toBeDefined();
  await socket!.close({ code: 1011, reason: privateCloseReason });
  await expect(page.getByRole("alert").filter({ hasText: "连接中断" })).toBeVisible();
  for (const [response, properties] of [
    [await disconnected, { phase: "close", status: "abnormal", closeCode: 1011 }],
    [await reconnect, { phase: "reconnect", status: "failed" }],
  ] as const) {
    expect(response.status()).toBe(202);
    expect(response.request().postDataJSON().payload.properties).toEqual({
      ...identity,
      surface: "aireq",
      ...properties,
    });
  }
  reject = false;
  await expect(page.getByText(/^连接中断：/)).toHaveCount(0);
  await expect(menu).toBeVisible();
});

test("页面入口无法挂载时通过同源上报启动阶段", async ({ page }) => {
  const response = diagnosticResponse(page, "startup");
  await page.route((url) => url.pathname === "/", async (route) => {
    const original = await route.fetch();
    // 保留真实模块与 API，只模拟部署 HTML 缺少入口挂载节点。
    const html = await original.text();
    await route.fulfill({ response: original, body: html.replace('id="root"', 'id="broken-root"') });
  });
  await page.goto("/");
  const result = await response;
  expect(result.status()).toBe(202);
  expect(result.request().postDataJSON()).toEqual({
    kind: "arms",
    payload: {
      name: "web_connection_diagnostic",
      group: "web",
      properties: {
        surface: "aireq",
        phase: "startup",
        status: "failed",
        clientId: expect.stringMatching(/^client-/),
        pageId: expect.stringMatching(uuid),
        version: expect.stringMatching(version),
      },
    },
  });
});
