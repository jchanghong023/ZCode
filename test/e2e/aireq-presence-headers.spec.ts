import { randomBytes, randomUUID } from "node:crypto";
import { request } from "node:http";
import type { Duplex } from "node:stream";
import { fixtureEmployeeNumber } from "../anonymous-allowlist.ts";
import { expect, test, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { e2ePorts, e2eWebOrigin } from "./runtime.ts";

const origin = e2eWebOrigin("yellow");
const employee = "a00000471";
const remoteEmployee = "a00000472";

function newContext(browser: Browser, headers?: Record<string, string>) {
  return browser.newContext({
    baseURL: origin,
    locale: "zh-CN",
    viewport: { width: 1440, height: 900 },
    ...(headers ? { extraHTTPHeaders: headers } : {}),
  });
}

async function signIn(page: Page) {
  await page.goto("/");
  await page.getByRole("textbox", { name: "账号", exact: true }).fill(employee);
  await page.getByRole("button", { name: "进入工作台", exact: true }).click();
  await expect(page.getByTestId("aireq-project-progress")).toBeVisible();
}

const presence = (page: Page) => page.getByRole("button", { name: /^在线人数\s*1 人$/ });
const roster = (page: Page) => page.getByRole("dialog", { name: /^当前在线/ });

async function openRoster(page: Page) {
  await presence(page).press("Enter");
  await expect(roster(page)).toBeVisible();
  await expect(roster(page).getByRole("columnheader")).toHaveText(["姓名", "工号", "访问 IP"]);
}

async function closeContext(context: BrowserContext | undefined) {
  await context?.close();
}

function connectFrom(sourceIP: string) {
  const endpoint = new URL("/ws", origin);
  endpoint.searchParams.set("employeeId", remoteEmployee);
  endpoint.searchParams.set("clientId", randomUUID());
  return new Promise<Duplex>((resolve, reject) => {
    // 从不同本机地址发起真实 TCP 连接，并经生产使用的 Vite WebSocket 代理转发。
    const connection = request(endpoint, {
      localAddress: sourceIP,
      headers: {
        Origin: origin,
        Connection: "Upgrade",
        Upgrade: "websocket",
        "Sec-WebSocket-Version": "13",
        "Sec-WebSocket-Key": randomBytes(16).toString("base64"),
        "X-Forwarded-For": "203.0.113.77",
        "X-ZCode-Proxy-Peer": "203.0.113.78",
        "X-ZCode-Proxy-Token": "untrusted-client",
      },
    });
    connection.once("error", reject);
    connection.once("upgrade", (_, socket) => resolve(socket));
    connection.once("response", (response) => {
      response.resume();
      reject(new Error(`WebSocket upgrade returned ${response.statusCode}`));
    });
    connection.end();
  });
}

test("Vite 转发保留连接的对端 IP，在线名单区分不同来源", async ({ page }) => {
  const sourceIP = e2ePorts("red").host;
  test.skip(sourceIP === e2ePorts("yellow").host, "系统没有第二个可用的回环地址");
  test.setTimeout(45_000);
  await signIn(page);
  await openRoster(page);
  const socket = await connectFrom(sourceIP);
  try {
    await expect(roster(page)).toHaveAccessibleName(/2 人/);
    for (const [account, ip] of [
      [employee, "127.0.0.1"],
      [remoteEmployee, sourceIP],
    ] as const) {
      const row = roster(page)
        .getByRole("row")
        .filter({
          has: page.getByRole("cell", { name: fixtureEmployeeNumber(account), exact: true }),
        });
      await expect(row.getByRole("cell").last()).toHaveText(ip);
    }
  } finally {
    socket.destroy();
  }
});

test("伪造的 X-Forwarded-For 不影响在线名单访问 IP", async ({ browser }) => {
  test.setTimeout(45_000);
  let context: BrowserContext | undefined;
  try {
    context = await newContext(browser, { "x-forwarded-for": "203.0.113.77" });
    const page = await context.newPage();
    await signIn(page);
    await openRoster(page);
    const cells = roster(page)
      .getByRole("row")
      .filter({
        has: page.getByRole("cell", { name: fixtureEmployeeNumber(employee), exact: true }),
      })
      .getByRole("cell");
    await expect(cells).toHaveCount(3);
    await expect(cells.last()).toHaveText("127.0.0.1");
    await expect(cells.last()).not.toHaveText("203.0.113.77");
  } finally {
    await closeContext(context);
  }
});

test("深浅主题下在线名单可打开并读出工号与直连 IP", async ({ page }) => {
  test.setTimeout(45_000);
  await signIn(page);
  const theme = page.getByRole("switch", { name: "动效主题", exact: true });
  await expect(theme).not.toBeChecked();

  await openRoster(page);
  const light = roster(page)
    .getByRole("row")
    .filter({
      has: page.getByRole("cell", { name: fixtureEmployeeNumber(employee), exact: true }),
    });
  await expect(light.getByRole("cell").last()).toHaveText("127.0.0.1");
  await page.keyboard.press("Escape");
  await expect(roster(page)).toBeHidden();
  await expect(presence(page)).toBeFocused();

  await theme.click();
  await expect(theme).toBeChecked();
  await expect(page.locator("html")).toHaveClass(/dark/);
  await openRoster(page);
  const dark = roster(page)
    .getByRole("row")
    .filter({
      has: page.getByRole("cell", { name: fixtureEmployeeNumber(employee), exact: true }),
    });
  await expect(dark.getByRole("cell").last()).toHaveText("127.0.0.1");
  await expect(roster(page).getByRole("columnheader")).toHaveText(["姓名", "工号", "访问 IP"]);
  await page.keyboard.press("Escape");
  await expect(roster(page)).toBeHidden();
  await expect(presence(page)).toBeFocused();
});
