import { fixtureEmployeeNumber } from "../anonymous-allowlist.ts";
import { expect, test, type Browser, type Page } from "@playwright/test";
import { holdAIReqReply } from "./aireq-navigation-transport.ts";
import { e2eWebOrigin } from "./runtime.ts";

const first = "a00000461";
const second = "a00000462";
const third = "a00000463";
const origin = e2eWebOrigin("yellow");
const employeeField = (page: Page) => page.getByRole("textbox", { name: "账号", exact: true });
const count = (page: Page, people: number) =>
  page.getByRole("button", { name: new RegExp(`^在线人数\\s*${people} 人$`) });
const roster = (page: Page) => page.getByRole("dialog", { name: /^当前在线/ });
const row = (page: Page, employee: string) =>
  roster(page)
    .getByRole("row")
    .filter({
      has: page.getByRole("cell", { name: fixtureEmployeeNumber(employee), exact: true }),
    });

function newContext(browser: Browser) {
  return browser.newContext({
    baseURL: origin,
    locale: "zh-CN",
    viewport: { width: 1440, height: 900 },
  });
}

async function signIn(page: Page, employee: string) {
  await employeeField(page).fill(employee);
  await page.getByRole("button", { name: "进入工作台", exact: true }).click();
  await expect(page.getByTestId("aireq-project-progress")).toBeVisible();
}

async function openRoster(page: Page, people: number) {
  await count(page, people).press("Enter");
  await expect(roster(page)).toBeVisible();
  await expect(roster(page).getByRole("columnheader")).toHaveText(["姓名", "工号", "访问 IP"]);
}

test("匿名页面不计入在线，在线名单跨浏览器实时去重且最后一个同工号标签才下线", async ({
  browser,
}) => {
  test.setTimeout(45_000);
  const left = await newContext(browser);
  const right = await newContext(browser);
  try {
    const a = await left.newPage();
    const b = await right.newPage();
    await Promise.all([a.goto("/"), b.goto("/")]);
    await expect(employeeField(a)).toBeVisible();
    await expect(employeeField(b)).toBeVisible();
    await signIn(a, first);
    await openRoster(a, 1);
    await expect(row(a, first)).toHaveCount(1);
    await expect(row(a, first).getByRole("cell").first()).toHaveText(
      `测试成员 ${Number(fixtureEmployeeNumber(first))}`,
    );
    await expect(row(a, first).getByRole("cell").last()).not.toHaveText("未知");
    await expect(roster(a).getByRole("row")).toHaveCount(2);

    await signIn(b, second);
    await expect(roster(a)).toHaveAccessibleName(/2 人/);
    await expect(row(a, second)).toHaveCount(1);
    await expect(row(a, second).getByRole("cell").first()).toHaveText(
      `测试成员 ${Number(fixtureEmployeeNumber(second))}`,
    );
    await openRoster(b, 2);
    await expect(row(b, first)).toHaveCount(1);
    await expect(row(b, second)).toHaveCount(1);
    await b.keyboard.press("Escape");
    await expect(count(b, 2)).toBeFocused();

    const duplicate = await right.newPage();
    await duplicate.goto("/");
    // Workbench entry is per browser page; if storage already identifies it, do not log in twice.
    await employeeField(duplicate).or(duplicate.getByTestId("aireq-project-progress")).waitFor();
    if (await employeeField(duplicate).isVisible()) await signIn(duplicate, second);
    await expect(count(duplicate, 2)).toBeVisible();
    await expect(roster(a).getByRole("row")).toHaveCount(3);
    await expect(row(a, second)).toHaveCount(1);
    await b.close();
    await expect(count(duplicate, 2)).toBeVisible();
    await expect(row(a, second)).toHaveCount(1);

    await duplicate
      .getByRole("button", {
        name: new RegExp(`^工号与界面菜单，.*${fixtureEmployeeNumber(second)}$`),
      })
      .click();
    await duplicate.getByRole("menuitem", { name: "切换账号", exact: true }).click();
    await expect(employeeField(duplicate)).toBeVisible();
    await expect(roster(a)).toHaveAccessibleName(/1 人/);
    await expect(row(a, second)).toHaveCount(0);
    await signIn(duplicate, third);
    await expect(row(a, third)).toHaveCount(1);
    await expect(row(a, second)).toHaveCount(0);
    await duplicate.close();
    await expect(roster(a)).toHaveAccessibleName(/1 人/);
    await expect(row(a, third)).toHaveCount(0);

    await a.keyboard.press("Escape");
    await expect(count(a, 1)).toBeFocused();
    await openRoster(a, 1);
    await roster(a)
      .getByRole("button", { name: /^(关闭|Close)$/ })
      .click();
    await expect(count(a, 1)).toBeFocused();
    await openRoster(a, 1);
    await a.mouse.click(8, 8);
    await expect(roster(a)).toBeHidden();
    await expect(count(a, 1)).toBeFocused();
  } finally {
    await Promise.all([left.close(), right.close()]);
  }
});

test("实时名单不接受迟到旧快照，连接中断不把旧人数当实时并可回读恢复", async ({ browser }) => {
  test.setTimeout(50_000);
  const observed = await newContext(browser);
  const peer = await newContext(browser);
  try {
    const a = await observed.newPage();
    const hold = await holdAIReqReply(a);
    const initial = hold("readPresence");
    await a.goto("/");
    await signIn(a, first);
    const older = await initial;
    try {
      const b = await peer.newPage();
      await b.goto("/");
      await signIn(b, second);
      await openRoster(a, 2);
      await expect(row(a, second)).toHaveCount(1);
    } finally {
      older.release();
    }
    await expect(roster(a)).toHaveAccessibleName(/2 人/);
    await expect(row(a, second)).toBeVisible();
    await a.keyboard.press("Escape");

    // The polling read uses the original socket; closing it rejects the genuine in-flight call.
    const failed = await hold("readPresence");
    await expect(count(a, 2)).toBeVisible();
    const restore = await failed.disconnect();
    const unavailable = a.getByRole("button", { name: "在线状态暂不可用", exact: true });
    try {
      await expect(unavailable).toBeVisible();
      await expect(count(a, 2)).toHaveCount(0);
      await unavailable.press("Enter");
      await expect(roster(a).getByRole("status")).toHaveText("在线状态暂不可用");
      await expect(roster(a).getByRole("table")).toHaveCount(0);
      await a.keyboard.press("Escape");
      await expect(unavailable).toBeFocused();
    } finally {
      restore();
    }
    await expect(count(a, 2)).toBeVisible({ timeout: 15_000 });
    await openRoster(a, 2);
    await expect(row(a, first)).toHaveCount(1);
    await expect(row(a, second)).toHaveCount(1);
  } finally {
    await Promise.all([observed.close(), peer.close()]);
  }
});

test("真实长在线名单可键盘滚动、固定表头，在线变化不重置阅读位置", async ({ browser }) => {
  test.setTimeout(75_000);
  const observed = await newContext(browser);
  const peers: Awaited<ReturnType<typeof newContext>>[] = [];
  const employees = Array.from(
    { length: 16 },
    (_, index) => `a${String(470 + index).padStart(8, "0")}`,
  );
  try {
    const observer = await observed.newPage();
    await observer.setViewportSize({ width: 1100, height: 700 });
    await observer.goto("/");
    await signIn(observer, employees[0]);

    async function connect(employee: string) {
      // 同一个浏览器上下文的标签会同步登录账号；不同的在线人员必须隔离存储。
      const context = await newContext(browser);
      peers.push(context);
      const peer = await context.newPage();
      await peer.goto("/");
      await signIn(peer, employee);
    }
    // Limit simultaneous bootstrap traffic; each tab still owns a real, independent socket.
    for (let start = 1; start < employees.length - 1; start += 4) {
      await Promise.all(
        employees.slice(start, Math.min(start + 4, employees.length - 1)).map(connect),
      );
    }

    await openRoster(observer, employees.length - 1);
    const list = roster(observer).getByRole("region", { name: "在线人员列表", exact: true });
    // 弹窗入场可能还在移动；固定表头应相对滚动容器的内边缘不动。
    const headerOffset = () =>
      list.evaluate((element) =>
        element.querySelector("thead")!.getBoundingClientRect().top -
        element.getBoundingClientRect().top -
        element.clientTop,
      );
    const scroll = () => list.evaluate((element) => element.scrollTop);
    await expect(list).toBeFocused();
    await expect(row(observer, employees[0])).toBeInViewport();
    await expect(row(observer, employees.at(-2)!)).not.toBeInViewport();
    await observer.keyboard.press("PageDown");
    await expect.poll(scroll).toBeGreaterThan(0);
    await expect.poll(headerOffset).toBeCloseTo(0, 0);
    await expect(row(observer, employees[0])).not.toBeInViewport();
    await expect(list).toBeFocused();
    // End is a keyboard scroll to a stable anchor even while a lower-sorting row joins.
    await observer.keyboard.press("End");
    await expect(row(observer, employees.at(-2)!)).toBeInViewport();
    await expect
      .poll(() =>
        list.evaluate((element) => element.scrollHeight - element.clientHeight - element.scrollTop),
      )
      .toBeLessThan(2);
    const originalPosition = await scroll();
    const newcomer = employees.at(-1)!;
    await connect(newcomer);
    await expect(roster(observer)).toHaveAccessibleName(new RegExp(`${employees.length} 人`));
    await expect(row(observer, newcomer)).toHaveCount(1);
    // End 动画接近末尾时仍可能走完最后一个 CSS 像素；原有尾行不得被挤出视口。
    await expect.poll(async () => Math.abs((await scroll()) - originalPosition)).toBeLessThanOrEqual(1);
    await expect(row(observer, employees.at(-2)!)).toBeInViewport();
    await expect(list).toBeFocused();
    await observer.keyboard.press("End");
    await expect(row(observer, newcomer)).toBeInViewport();
    await expect.poll(headerOffset).toBeCloseTo(0, 0);
    await observer.keyboard.press("Home");
    await expect(row(observer, employees[0])).toBeInViewport();
    await observer.keyboard.press("Escape");
    await expect(roster(observer)).toBeHidden();
    await expect(count(observer, employees.length)).toBeFocused();
  } finally {
    await Promise.all([observed, ...peers].map((context) => context.close()));
  }
});
