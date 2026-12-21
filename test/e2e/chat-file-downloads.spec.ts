import { spawn } from "node:child_process";
import { mkdtemp, readFile, realpath, unlink, writeFile } from "node:fs/promises";
import { join, toNamespacedPath } from "node:path";
import { devices, expect, test, type Page } from "@playwright/test";
import JSZip from "jszip";
import { developmentPaths } from "../../scripts/start-production.ts";
import { childExitCode, startLeaseDaemon, stopManagedChild } from "../st/launcher/backend.ts";
import { activate, chooseWorkspace, newChatContext, openRecent, selectModel } from "./chat-browser.ts";
import {
  downloadFile,
  downloadName,
  downloadTimeline,
  fileCallCompleted,
  filePlainReply,
  publishPrompt,
} from "./chat-download-browser.ts";
import { readNativeJournals } from "./chat-native-terminal.ts";
import { e2eRoot } from "./runtime.ts";

const exact = (name: string) => ({ name, exact: true });
const plainPrompt = "Chat file plain text";
const longName = "交付报告 完整客户验收记录 及回归测试附件 这是一个很长的中文文件名 需要在窄屏上保留下载操作.bin";
const zipName = "bundle.zip";
const imageName = "界面 预览.png";

// 使用独立于 Playwright 全局服务的真实双端口实例，测试中途重启不会影响其他场景。
async function newRestartableChat() {
  const root = await realpath(await mkdtemp(join(e2eRoot(), "downloads-restart-")));
  const paths = developmentPaths(join(root, ".zcode-runtime/dev"), "chat");
  const host = "127.0.0.1";
  const reserve = () => Bun.listen({ hostname: host, port: 0, socket: { data() {} } });
  const backend = reserve();
  const web = reserve();
  const origin = `http://${host}:${web.port}`;
  const config = join(root, "download fixture.yaml");
  try {
    await writeFile(config, JSON.stringify({
      product: "omp-chat",
      host,
      apiPort: backend.port,
      webPort: web.port,
    }));
  } finally {
    backend.stop();
    web.stop();
  }
  const stopDaemon = process.platform === "win32"
    ? await startLeaseDaemon("test/st/free-discussion-sdk.ts", {
        ...process.env,
        HOME: paths.home,
        USERPROFILE: paths.home,
        OMP_CONFIG_ROOT: paths.configRoot,
        OMP_DAEMON_DIR: join(paths.configRoot, "run", "daemon"),
        OMP_DAEMON_IDLE_GRACE_MS: "3600000",
      })
    : undefined;
  let stop: (() => Promise<void>) | undefined;
  return {
    origin,
    paths,
    async restart() {
      await stop?.();
      const child = spawn(process.execPath, ["--no-env-file", "run", "dev:chat", "--config", config], {
        stdio: "inherit",
        detached: process.platform !== "win32",
        windowsHide: true,
      });
      const exited = childExitCode(child);
      void exited.catch(() => undefined);
      stop = () => stopManagedChild(child, exited);
      await expect.poll(async () => {
        if (child.exitCode !== null) throw new Error(`下载验收服务已退出（${child.exitCode}）。`);
        return fetch(`${origin}/api/v1/client/configs`, { signal: AbortSignal.timeout(500) })
          .then((response) => response.ok && response.headers.get("content-type")?.includes("application/json"), () => false);
      }, { timeout: 60_000 }).toBe(true);
    },
    async close() {
      try {
        await stop?.();
      } finally {
        await stopDaemon?.();
      }
    },
  };
}

async function startChat(page: Page, origin: string) {
  await page.goto(`${origin}/`);
  const main = page.getByRole("main");
  await expect(main.getByRole("textbox", exact("消息内容"))).toBeEditable();
}

async function openHistory(page: Page, isMobile: boolean) {
  await openRecent(page, isMobile);
  await activate(page.getByRole("navigation", exact("最近会话")).getByRole("button", exact(plainPrompt)), isMobile);
  await expect(downloadTimeline(page).getByText(fileCallCompleted, { exact: true }).last()).toBeVisible();
}

async function expectPublications(root: string, workspace: string, count: number) {
  const journals = await readNativeJournals(root, [workspace]);
  expect(journals).toHaveLength(1);
  const rows = (await readFile(toNamespacedPath(journals[0]!.file), "utf8")).trim().split("\n");
  const results = rows.map((line) => JSON.parse(line) as { message?: { role?: string; toolName?: string } })
    .filter(({ message }) => message?.role === "toolResult" && message.toolName === "publish_file");
  expect(results).toHaveLength(count);
}

test("跨浏览器下载与内联预览发布版本；重启保留原字节，取消删除保留链接，确认删除后旧链接立即失效", async ({ page, browser, isMobile }, info) => {
  test.setTimeout(180_000);
  const fixture = await newRestartableChat();
  try {
    await fixture.restart();
    const workspace = await realpath(await mkdtemp(join(fixture.paths.workspace, "downloads-")));
    const journalRoot = join(fixture.paths.configRoot, "agent", "sessions");
    const source = join(workspace, longName);
    const oldBytes = Buffer.from([0x00, 0xff, 0x01, 0x41, 0x0d, 0x0a]);
    const newBytes = Buffer.from("新版字节\n");
    const zipMembers = { "说明.txt": Buffer.from("交付说明\n"), "结果 data.bin": oldBytes };
    const imageBytes = await readFile(
      new URL("../../packages/ui/src/assets/provider-icons/model-provider-openai.png", import.meta.url),
    );
    // 模型调用真实 Bash 生成归档，再调用一次 publish_file；测试不预制成功结果。
    const zipScript = `
      import JSZip from ${JSON.stringify(import.meta.resolve("jszip"))};
      const zip = new JSZip();
      for (const name of ${JSON.stringify(Object.keys(zipMembers))}) {
        zip.file(name, await Bun.file(name).arrayBuffer());
      }
      await Bun.write(${JSON.stringify(zipName)}, await zip.generateAsync({ type: "uint8array" }));
    `;
    await Promise.all([
      writeFile(source, oldBytes),
      writeFile(join(workspace, imageName), imageBytes),
      writeFile(join(workspace, "make-bundle.ts"), zipScript),
      ...Object.entries(zipMembers).map(([name, bytes]) => writeFile(join(workspace, name), bytes)),
    ]);

    await startChat(page, fixture.origin);
    await chooseWorkspace(page, isMobile, workspace);
    await selectModel(page, isMobile, "zcode-chat");
    const timeline = downloadTimeline(page);
    const buttons = timeline.getByRole("button", downloadName);
    const composer = page.getByRole("main").getByRole("textbox", exact("消息内容"));
    const send = async (prompt: string) => {
      await composer.fill(prompt);
      await activate(page.getByRole("main").getByRole("button", exact("发送消息")), isMobile);
    };
    const deliver = async (prompt: string, count: number) => {
      await send(prompt);
      await expect(timeline.getByText(fileCallCompleted, { exact: true })).toHaveCount(count, { timeout: 20_000 });
      await expect(buttons).toHaveCount(count);
      await expect(page.getByRole("main").getByRole("button", exact("停止当前任务"))).toBeHidden();
    };

    await send(plainPrompt);
    await expect(timeline.getByText(filePlainReply, { exact: true })).toBeVisible({ timeout: 20_000 });
    await expect(buttons).toHaveCount(0);
    await deliver(publishPrompt(longName), 1);
    const shownName = timeline.getByText(longName, { exact: true });
    await expect(shownName).toBeVisible();
    await expect(timeline.getByText(/^6\s+B$/)).toBeVisible();
    const draft = "下载不会覆盖未发送的草稿。";
    await composer.fill(draft);
    await buttons.first().scrollIntoViewIfNeeded();
    await expect(shownName).toBeInViewport();
    const screenshot = info.outputPath("long-file-download.png");
    await page.screenshot({ path: screenshot, animations: "disabled" });
    await info.attach("长文件名及下载入口", { path: screenshot, contentType: "image/png" });
    const original = await downloadFile(buttons.first(), isMobile, longName, oldBytes);
    await expect(composer).toHaveText(draft);
    await expect(shownName).toBeVisible();

    await writeFile(source, newBytes);
    await deliver(publishPrompt(longName), 2);
    await unlink(source);
    await deliver(publishPrompt(imageName), 3);
    await unlink(join(workspace, imageName));
    const image = timeline.getByRole("img", { name: imageName });
    await expect(image).toBeVisible();
    await expect
      .poll(() => image.evaluate((element) => (element as HTMLImageElement).naturalWidth))
      .toBeGreaterThan(0);
    const imageSrc = await image.getAttribute("src");
    expect(imageSrc).toBeTruthy();
    const imageUrl = new URL(imageSrc!, fixture.origin);
    expect(imageUrl.origin).toBe(fixture.origin);
    expect(imageUrl.pathname).toMatch(
      /^\/api\/v1\/chat\/files\/[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}\/preview$/u,
    );
    const imageShot = info.outputPath("published-image.png");
    await image.scrollIntoViewIfNeeded();
    await page.screenshot({ path: imageShot, animations: "disabled" });
    await info.attach("发布图片内联预览", { path: imageShot, contentType: "image/png" });

    const previewTrigger = timeline.getByRole("button", {
      name: `打开图片预览: ${imageName}`,
      exact: true,
    });
    await activate(previewTrigger, isMobile, 48);
    const previewDialog = page.getByRole("dialog");
    await expect(previewDialog).toBeVisible();
    await expect(previewDialog.getByRole("img", { name: imageName })).toBeVisible();
    await previewDialog.getByRole("button", { name: "关闭", exact: true }).click();
    await expect(previewDialog).toBeHidden();

    await deliver(`Chat file zip: ${JSON.stringify({
      command: "bun --no-env-file make-bundle.ts",
      description: "打包两份交付文件",
    })}`, 4);
    const zipBytes = await readFile(join(workspace, zipName));
    await expect(timeline.getByRole("img", { name: longName })).toHaveCount(0);
    await expect(timeline.getByRole("img", { name: zipName })).toHaveCount(0);
    await expectPublications(journalRoot, workspace, 4);

    const otherIsMobile = !isMobile;
    const phone = devices["Galaxy S9+"];
    const independent = await newChatContext(browser, info, {
      baseURL: fixture.origin,
      isMobile: otherIsMobile,
      hasTouch: otherIsMobile,
      viewport: otherIsMobile ? phone.viewport : { width: 1440, height: 900 },
      deviceScaleFactor: otherIsMobile ? phone.deviceScaleFactor : 1,
      userAgent: otherIsMobile ? phone.userAgent : undefined,
    });
    try {
      const second = await independent.newPage();
      await startChat(second, fixture.origin);
      await openHistory(second, otherIsMobile);
      const history = downloadTimeline(second);
      const downloads = history.getByRole("button", downloadName);
      await expect(downloads).toHaveCount(4);
      const historyImage = history.getByRole("img", { name: imageName });
      await expect(historyImage).toBeVisible();
      await expect
        .poll(() => historyImage.evaluate((element) => (element as HTMLImageElement).naturalWidth))
        .toBeGreaterThan(0);
      const historyImageSrc = await historyImage.getAttribute("src");
      const historyImageUrl = new URL(historyImageSrc!, fixture.origin);
      expect(historyImageUrl.origin).toBe(fixture.origin);
      expect(historyImageUrl.pathname).toBe(imageUrl.pathname);
      const beforeRestart = await downloadFile(downloads.nth(1), otherIsMobile, longName, newBytes);
      expect(beforeRestart.id).not.toBe(original.id);
      const beforeRestartImage = await downloadFile(
        downloads.nth(2),
        otherIsMobile,
        imageName,
        imageBytes,
      );

      await second.close();
      await fixture.restart();
      await startChat(page, fixture.origin);
      await openHistory(page, isMobile);
      const cold = await independent.newPage();
      await startChat(cold, fixture.origin);
      await openHistory(cold, otherIsMobile);
      const recovered = downloadTimeline(cold);
      const recoveredButtons = recovered.getByRole("button", downloadName);
      await expect(recoveredButtons).toHaveCount(4);
      await expect(recovered.getByText(longName, { exact: true })).toHaveCount(2);
      const recoveredImage = recovered.getByRole("img", { name: imageName });
      await expect(recoveredImage).toBeVisible();
      await expect
        .poll(() => recoveredImage.evaluate((element) => (element as HTMLImageElement).naturalWidth))
        .toBeGreaterThan(0);
      for (const [index, name, bytes, id] of [
        [0, longName, oldBytes, original.id],
        [1, longName, newBytes, beforeRestart.id],
        [0, longName, oldBytes, original.id],
      ] as const) {
        expect((await downloadFile(recoveredButtons.nth(index), otherIsMobile, name, bytes)).id).toBe(id);
      }
      const archive = await downloadFile(recoveredButtons.last(), otherIsMobile, zipName, zipBytes);
      const extracted = await JSZip.loadAsync(archive.bytes, { checkCRC32: true });
      expect(Object.keys(extracted.files).sort()).toEqual(Object.keys(zipMembers).sort());
      for (const [name, contents] of Object.entries(zipMembers)) {
        expect(await extracted.file(name)!.async("nodebuffer")).toEqual(contents);
      }

      const remove = page.getByRole("button", exact("删除会话"));
      await activate(remove, isMobile);
      const dialog = page.getByRole("alertdialog");
      await activate(dialog.getByRole("button", exact("取消")), isMobile, 48);
      expect((await downloadFile(buttons.first(), isMobile, longName, oldBytes)).id).toBe(original.id);
      const beforeDeletePreview = await independent.request.get(historyImageUrl.href);
      expect(beforeDeletePreview.status()).toBe(200);
      expect(Buffer.from(await beforeDeletePreview.body())).toEqual(imageBytes);
      await expectPublications(journalRoot, workspace, 4);

      // 只破坏 ZIP 发布副本，不修改活着的发布记录或原文件。
      await unlink(join(fixture.paths.data, "published-files", archive.id, "content"));
      const coldDraft = "下载失败时也保留草稿。";
      const coldComposer = cold.getByRole("main").getByRole("textbox", exact("消息内容"));
      await coldComposer.fill(coldDraft);
      await recoveredButtons.last().scrollIntoViewIfNeeded();
      const [errorTab] = await Promise.all([
        independent.waitForEvent("page", { timeout: 10_000 }),
        activate(recoveredButtons.last(), otherIsMobile, 48),
      ]);
      await expect(errorTab).toHaveURL(archive.url.href);
      await expect(errorTab.locator("body")).toContainText("文件不存在或已不可用");
      await errorTab.close();
      await expect(coldComposer).toHaveText(coldDraft);
      await expectPublications(journalRoot, workspace, 4);

      // 图片副本丢失后，刷新历史仍显示文件名和下载，但不保留损坏的图片占位。
      await unlink(join(fixture.paths.data, "published-files", beforeRestartImage.id, "content"));
      const fallback = await independent.newPage();
      try {
        await startChat(fallback, fixture.origin);
        await openHistory(fallback, otherIsMobile);
        const fallbackTimeline = downloadTimeline(fallback);
        await expect(fallbackTimeline.getByText(imageName, { exact: true })).toBeVisible();
        await expect(
          fallbackTimeline.getByText("暂时无法显示这张图片。", { exact: true }),
        ).toBeVisible();
        await expect(fallbackTimeline.getByRole("img", { name: imageName })).toHaveCount(0);
        await expect(fallbackTimeline.getByRole("button", downloadName)).toHaveCount(4);
      } finally {
        await fallback.close();
      }

      await activate(remove, isMobile);
      await activate(dialog.getByRole("button", exact("确认删除")), isMobile, 48);
      await expect(page.getByRole("heading", exact("新会话"))).toBeVisible();
      for (const { url } of [original, beforeRestart, beforeRestartImage, archive]) {
        const response = await independent.request.get(url.href);
        expect(response.status()).toBe(404);
        expect(response.headers()["content-disposition"]).toBeUndefined();
        expect(await response.text()).toContain("文件不存在或已不可用");
        const previewResponse = await independent.request.get(
          `${url.origin}${url.pathname}/preview`,
        );
        expect(previewResponse.status()).toBe(404);
        expect(previewResponse.headers()["content-disposition"]).toBeUndefined();
        expect(await previewResponse.text()).toContain("文件不存在或已不可用");
      }
    } finally {
      await independent.close();
    }
  } finally {
    await fixture.close();
  }
});
