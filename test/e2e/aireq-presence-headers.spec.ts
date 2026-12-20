import { randomBytes, randomUUID } from "node:crypto";
import { request } from "node:http";
import type { Duplex } from "node:stream";
import { fixtureEmployeeNumber } from "../anonymous-allowlist.ts";
import { expect, test, type Page } from "@playwright/test";
import { e2ePorts, e2eWebOrigin } from "./runtime.ts";

const origin = e2eWebOrigin("yellow");
const employee = "a00000471";
const remoteEmployee = "a00000472";

async function signIn(page: Page, webOrigin = origin) {
  await page.goto(webOrigin);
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

function connectFrom(sourceIP: string, webOrigin = origin, account = remoteEmployee) {
  const endpoint = new URL("/ws", webOrigin);
  endpoint.searchParams.set("employeeId", account);
  endpoint.searchParams.set("clientId", randomUUID());
  return new Promise<Duplex>((resolve, reject) => {
    // 从不同本机地址发起真实 TCP 连接，并经生产使用的 Vite WebSocket 代理转发。
    const connection = request(endpoint, {
      localAddress: sourceIP,
      headers: {
        Origin: webOrigin,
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

test("Vite 转发保留连接的对端 IP，同工号多来源分行但人数只计一次", async ({ page }) => {
  const sourceIP = e2ePorts("red").host;
  test.skip(sourceIP === e2ePorts("yellow").host, "系统没有第二个可用的回环地址");
  test.setTimeout(45_000);
  await signIn(page);
  await openRoster(page);
  const socket = await connectFrom(sourceIP, origin, employee);
  const employeeRows = roster(page)
    .getByRole("row")
    .filter({
      has: page.getByRole("cell", { name: fixtureEmployeeNumber(employee), exact: true }),
    });
  try {
    await expect(employeeRows).toHaveCount(2);
    await expect(roster(page)).toHaveAccessibleName(/1 人/);
    for (const ip of ["127.0.0.1", sourceIP])
      await expect(employeeRows.getByRole("cell", { name: ip, exact: true })).toBeVisible();
  } finally {
    socket.destroy();
  }
  await expect(employeeRows).toHaveCount(1);
  await expect(employeeRows.getByRole("cell", { name: "127.0.0.1", exact: true })).toBeVisible();
});

test("红区在线名单不采用 X-Forwarded-For", async ({ page }) => {
  test.setTimeout(45_000);
  const webOrigin = e2eWebOrigin("red");
  const sourceIP = e2ePorts("red").host;
  await signIn(page, webOrigin);
  await openRoster(page);
  const socket = await connectFrom(sourceIP, webOrigin);
  try {
    await expect(roster(page)).toHaveAccessibleName(/2 人/);
    const row = roster(page)
      .getByRole("row")
      .filter({
        has: page.getByRole("cell", { name: fixtureEmployeeNumber(remoteEmployee), exact: true }),
      });
    await expect(row.getByRole("cell").last()).toHaveText(sourceIP);
  } finally {
    socket.destroy();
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
