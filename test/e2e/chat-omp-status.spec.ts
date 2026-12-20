import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { expect, test } from "@playwright/test";
import { loadOmpSdk } from "../../packages/server/src/production/load-sdk.ts";
import { activate, openRecent, revealByTouch } from "./chat-browser.ts";
import { e2ePaths } from "./runtime.ts";
import { expectSessionStatus, sessionStatusTrigger } from "./session-status-browser.ts";

const cachedPrompt = "Chat E2E restore anonymous conversation 01";
const nativeTitle = "Native OMP plan status";

async function seedNativeStatus({ omitCacheWrite = false } = {}) {
  const { workspace, configRoot, agentSessions } = e2ePaths("yellow");
  const cwd = await realpath(await mkdtemp(join(workspace, "status-")));
  const previous = process.env.OMP_CONFIG_ROOT;
  process.env.OMP_CONFIG_ROOT = configRoot;
  try {
    const sdk = await loadOmpSdk();
    if (resolve(sdk.getSessionsDir()) !== agentSessions)
      throw new Error("会话状态历史只能写入隔离的 OMP 目录。");
    const { session } = await sdk.createAgentSession({
      cwd,
      disableExtensionDiscovery: true,
      enableMCP: false,
      enableLsp: false,
    });
    try {
      expect(session.model).toMatchObject({ provider: "vidaimock-e2e", id: "zcode-chat" });
      await session.prompt(cachedPrompt, { throwOnDrop: true });
      await session.setSessionName(nativeTitle, "user");
      // The terminal writes this SDK journal entry when switching modes between turns.
      const manager = session.sessionManager as typeof session.sessionManager & {
        appendModeChange(mode: string): string;
        appendModelUsage(
          record: Record<string, unknown>,
          owner: { sessionId: string; parentId: string | null },
        ): string | undefined;
      };
      manager.appendModeChange("plan");
      if (omitCacheWrite) {
        // An incomplete auxiliary usage entry is still indexed by the native journal.
        expect(
          manager.appendModelUsage(
            {
              purpose: "e2e-cache-status",
              api: "openai-completions",
              provider: "vidaimock-e2e",
              model: "zcode-chat",
              stopReason: "stop",
              usage: {
                input: 30,
                output: 1,
                cacheRead: 7,
                totalTokens: 38,
                cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
              },
            },
            { sessionId: manager.getSessionId(), parentId: manager.getLeafId() },
          ),
        ).toBeDefined();
      }
      await manager.flush();
    } finally {
      await session.dispose();
    }
  } finally {
    if (previous === undefined) delete process.env.OMP_CONFIG_ROOT;
    else process.env.OMP_CONFIG_ROOT = previous;
  }
  return cwd;
}

test("技能目录不可读时仍能打开原生历史和补全内置命令", async ({ page, isMobile }) => {
  const workspace = await seedNativeStatus();
  const config = join(workspace, ".omp", "config.yml");
  await mkdir(config, { recursive: true });
  try {
    await page.goto("/chat");
    await openRecent(page, isMobile);
    const recent = page.getByRole("navigation", { name: "最近会话" });
    const target = recent
      .locator("section")
      .filter({ has: page.getByRole("heading", { name: workspace, exact: true }) })
      .getByRole("button", { name: nativeTitle, exact: true });
    if (isMobile) await revealByTouch(recent, target);
    await activate(target, isMobile);
    const main = page.getByRole("main");
    await expect(main.getByTestId("v4-timeline")).toContainText("VidaiMock E2E response.");
    await main.getByRole("textbox", { name: "消息内容" }).pressSequentially("/ren");
    await expect(page.getByRole("option", { name: /^\/rename(?:\s|$)/ })).toBeVisible();
    // 技能目录不可读不能误报模型不可用（aireq-tools-settings：读取不到技能目录不应提示检查模型配置）。
    await expect(main.getByText(/模型不可用|检查模型配置/)).toHaveCount(0);
  } finally {
    await rm(config, { recursive: true, force: true });
  }
});

test("重开 OMP 历史状态显示已保存的模式和低缓存命中率，不把未知上下文或耗时显示为零", async ({
  page,
  isMobile,
}) => {
  test.setTimeout(60_000);
  const workspace = await seedNativeStatus();
  await page.goto("/chat");
  const main = page.getByRole("main");
  const ring = sessionStatusTrigger(main);
  await expect(ring).toBeHidden();
  await openRecent(page, isMobile);
  const nav = page.getByRole("navigation", { name: "最近会话", exact: true });
  const group = nav.locator("section").filter({
    has: page.getByRole("heading", { name: workspace, level: 3, exact: true }),
  });
  const session = group.getByRole("button", { name: nativeTitle, exact: true });
  if (isMobile) await revealByTouch(nav, session);
  await activate(session, isMobile);
  await expect(
    main.getByTestId("v4-timeline").getByText("VidaiMock E2E response.", { exact: true }),
  ).toBeVisible();
  await expect(ring).toHaveAccessibleName("当前会话状态：上下文未知");
  if (isMobile) {
    await expect(ring).toBeInViewport({ ratio: 1 });
    await expect
      .poll(() =>
        ring.evaluate((button) => {
          const { left, top, width, height } = button.getBoundingClientRect();
          return {
            scale: visualViewport?.scale,
            wideEnough: width >= 48,
            tallEnough: height >= 48,
            hit: [
              [0.5, 0.5],
              [0.25, 0.25],
              [0.75, 0.25],
              [0.25, 0.75],
              [0.75, 0.75],
            ].every(([x, y]) =>
              button.contains(document.elementFromPoint(left + x! * width, top + y! * height)),
            ),
          };
        }),
      )
      .toEqual({ scale: 1, wideEnough: true, tallEnough: true, hit: true });
    await ring.tap();
  } else {
    await ring.hover();
  }
  const panel = page.locator('[data-slot="hover-card-content"]').filter({
    has: page.getByText("上下文容量", { exact: true }),
  });
  await expect(panel).toBeVisible();
  const detail = (name: string) =>
    panel.getByText(name, { exact: true }).locator("xpath=following-sibling::*[1]");
  await expect(detail("模型")).toHaveText("zcode-chat");
  await expect(detail("工作模式")).toHaveText("plan");
  await expect(detail("缓存命中率")).toHaveText("5.26%");
  await expect(panel.getByText("未知", { exact: true })).toBeVisible();
  await expect(panel.getByRole("progressbar")).toHaveCount(0);
  await expect(panel.getByText(/^(?:生成速率|首字耗时|总耗时)$/)).toHaveCount(0);
  await expect(panel.getByText("运行中的子代理", { exact: true })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(panel).toBeHidden();
});

test("重开 OMP 历史时，已读取缓存但分母缺失则明确显示命中率不可用", async ({ page, isMobile }) => {
  const workspace = await seedNativeStatus({ omitCacheWrite: true });
  await page.goto("/chat");
  await openRecent(page, isMobile);
  const recent = page.getByRole("navigation", { name: "最近会话" });
  const session = recent
    .locator("section")
    .filter({ has: page.getByRole("heading", { name: workspace, exact: true }) })
    .getByRole("button", { name: nativeTitle, exact: true });
  if (isMobile) await revealByTouch(recent, session);
  await activate(session, isMobile);
  await expectSessionStatus(page, page.getByRole("main"), isMobile, {
    context: "unknown",
    model: "zcode-chat",
    mode: "plan",
    cache: "不可用",
  });
});
