import { expect, test, type Locator, type Page } from "@playwright/test";

const exact = (name: string) => ({ name, exact: true });
const administrator = "g00000000";

async function signIn(page: Page) {
  await page.goto("/");
  await page.getByRole("textbox", exact("账号")).fill(administrator);
  await page.getByRole("button", exact("进入工作台")).click();
}

async function openSettings(page: Page, section: string) {
  await page.getByRole("button", exact("设置")).click();
  const settings = page.getByTestId("aireq-settings");
  await settings.getByRole("button", exact(section)).click();
  return settings.getByRole("main");
}

async function headingOutline(main: Locator) {
  return main.locator("h1,h2,h3,h4").evaluateAll((nodes) =>
    nodes.map((node) => ({
      level: Number(node.tagName.slice(1)),
      text: (node.textContent ?? "").trim().replace(/\s+/g, " "),
    })),
  );
}

function expectNoSkippedLevels(outline: { level: number; text: string }[]) {
  expect(outline.length).toBeGreaterThan(0);
  expect(outline[0].level).toBe(1);
  for (let index = 1; index < outline.length; index += 1) {
    expect(outline[index].level, `标题 ${outline[index].text} 不得跳级`).toBeLessThanOrEqual(
      outline[index - 1].level + 1,
    );
  }
}

test("设置分区标题树一级、二级、三级不跳级", async ({ page }) => {
  await signIn(page);

  const appearance = await openSettings(page, "外观");
  await expect(appearance.getByRole("heading", { ...exact("外观"), level: 1 })).toBeVisible();
  await expect(appearance.getByRole("heading", { ...exact("界面设置"), level: 2 })).toBeVisible();
  await expect(appearance.getByRole("heading", { ...exact("代码设置"), level: 2 })).toBeVisible();
  await expect(appearance.getByRole("heading", { ...exact("代码预览"), level: 3 })).toBeVisible();
  const appearanceOutline = await headingOutline(appearance);
  expect(appearanceOutline.map(({ text }) => text)).toEqual([
    "外观",
    "界面设置",
    "代码设置",
    "代码预览",
  ]);
  expectNoSkippedLevels(appearanceOutline);

  const settings = page.getByTestId("aireq-settings");
  await settings.getByRole("button", exact("项目配置")).click();
  const projects = settings.getByRole("main");
  await expect(projects.getByRole("heading", { ...exact("项目配置"), level: 1 })).toBeVisible();
  const projectHeadings = projects.getByRole("heading", { level: 2 });
  expect(await projectHeadings.count()).toBeGreaterThan(0);
  expectNoSkippedLevels(await headingOutline(projects));

  await settings.getByRole("button", exact("AI 配置")).click();
  const instructions = settings.getByRole("main");
  await expect(instructions.getByRole("heading", { ...exact("AI 配置"), level: 1 })).toBeVisible();
  await expect(
    instructions.getByRole("heading", { ...exact("Agent 指令"), level: 2 }),
  ).toBeAttached();
  await expect(instructions.getByRole("textbox", exact("追加指令"))).toBeVisible();
  await expect(instructions.getByRole("tab")).toHaveCount(0);
  expectNoSkippedLevels(await headingOutline(instructions));
});

test("设置目录随窗口调整且紧凑布局保留分区导航", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await signIn(page);
  await openSettings(page, "外观");
  const settings = page.getByTestId("aireq-settings");
  const sidebar = settings.getByRole("complementary");
  const content = settings.locator("[data-settings-content-frame]");
  const navigation = settings.getByRole("navigation", exact("设置分区"));
  const sidebarWidth = () => sidebar.evaluate((node) => node.getBoundingClientRect().width);

  await expect.poll(sidebarWidth).toBe(256);
  await page.setViewportSize({ width: 900, height: 700 });
  await expect.poll(sidebarWidth).toBe(68);

  await page.setViewportSize({ width: 600, height: 700 });
  await expect.poll(sidebarWidth).toBe(600);
  await expect.poll(() => content.evaluate((node) => node.getBoundingClientRect().width)).toBe(600);
  await expect
    .poll(async () => (await navigation.boundingBox())!.y < (await content.boundingBox())!.y)
    .toBe(true);
  await navigation.getByRole("button", exact("项目配置")).click();
  await expect(settings.getByRole("heading", { ...exact("项目配置"), level: 1 })).toBeVisible();
});

test("项目总览的项目选择器保持页面标题字号", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await signIn(page);
  await page.getByRole("button", exact("项目总览")).click();
  const picker = page.getByRole("heading", { level: 1 }).getByRole("combobox", exact("项目"));
  for (const [width, size] of [[1280, "30px"], [900, "24px"]] as const) {
    await page.setViewportSize({ width, height: 800 });
    await expect(picker).toHaveCSS("font-size", size);
  }
});

test("设置搜索可选择目录分区，齿轮刷新后恢复最后选择", async ({ page }) => {
  await signIn(page);
  await openSettings(page, "外观");
  const settings = page.getByTestId("aireq-settings");
  const gear = page.getByRole("button", exact("设置"));

  await settings.getByRole("button", exact("返回工作区")).click();
  await gear.click();
  await expect(settings.getByRole("heading", { ...exact("外观"), level: 1 })).toBeVisible();

  await settings.getByTestId("settings-search-open").click();
  const search = page.getByTestId("settings-search-dialog");
  await search.getByTestId("settings-search-input").fill("项目配置");
  await search.getByRole("option").filter({ hasText: "项目配置" }).click();
  await expect(settings.getByRole("heading", { ...exact("项目配置"), level: 1 })).toBeVisible();

  await settings.getByRole("button", exact("AI 配置")).click();
  await settings.getByRole("button", exact("返回工作区")).click();
  await page.reload();
  await gear.click();
  await expect(settings.getByRole("heading", { ...exact("AI 配置"), level: 1 })).toBeVisible();
  await expect(settings.getByRole("button", exact("AI 配置"))).toHaveAttribute(
    "aria-current",
    "page",
  );
});
