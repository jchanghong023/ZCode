import { spawn } from "node:child_process";
import { mkdtemp, readFile, realpath, unlink, writeFile } from "node:fs/promises";
import { join, toNamespacedPath } from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import JSZip from "jszip";
import { developmentPaths } from "../../scripts/start-production.ts";
import { seedAnonymousAllowlist } from "../anonymous-allowlist.ts";
import { childExitCode, startLeaseDaemon, stopManagedChild } from "../st/launcher/backend.ts";
import { signIn } from "./aireq-discussion-browser.ts";
import { selectSessionModel } from "./aireq-session-model-browser.ts";
import { readNativeJournals } from "./native-journal.ts";
import { downloadFile, downloadName, fileCallCompleted, filePlainReply, publishPrompt } from "./published-file-browser.ts";
import { e2eRoot, e2eWebOrigin } from "./runtime.ts";

const exact = (name: string) => ({ name, exact: true });
const plainPrompt = "Chat file plain text";
const filename = "交付报告 完整客户验收记录 及回归测试附件 这是一个很长的中文文件名 需要在窄窗口保留下载操作.bin";
const zipName = "bundle.zip";
const imageName = "界面 预览.png";

// 单独重启文件交付夹具，不中断 Playwright 为其他用例启动的黄红两区。
async function restartableYellow() {
  const root = await realpath(await mkdtemp(join(e2eRoot(), "downloads-restart-")));
  const paths = developmentPaths(join(root, ".zcode-runtime/dev"), "yellow");
  seedAnonymousAllowlist(paths.data);
  const host = "127.0.0.1";
  const reserve = () => Bun.listen({ hostname: host, port: 0, socket: { data() {} } });
  const backend = reserve();
  const web = reserve();
  const origin = `http://${host}:${web.port}`;
  const config = join(root, "download fixture.yaml");
  try {
    await writeFile(config, JSON.stringify({ zone: "yellow", host, apiPort: backend.port, webPort: web.port }));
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
    data: paths.data,
    async restart() {
      await stop?.();
      const child = spawn(process.execPath, ["--no-env-file", "run", "dev", "--config", config], {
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

async function openDiscussion(page: Page, origin: string, employee: string, title?: string) {
  await page.goto(origin);
  await signIn(page, employee);
  await page.getByRole("navigation", exact("AIReq 工作台导航"))
    .getByRole("button", exact("自由讨论")).click();
  const main = page.locator("#aireq-main");
  const list = main.getByRole("navigation", exact("最近会话"));
  const timeline = main.getByTestId("v4-timeline");
  const composer = main.getByRole("textbox", exact("消息内容"));
  await expect(composer).toBeEditable();
  if (title !== undefined) {
    const row = list.getByRole("button", exact(title));
    await row.click();
    await expect(row).toHaveAttribute("aria-current", "true");
    await expect(timeline.getByText(fileCallCompleted, { exact: true }).last()).toBeVisible();
  }
  return {
    main, list, timeline, composer,
    buttons: timeline.getByRole("button", downloadName),
    async send(prompt: string) {
      await composer.fill(prompt);
      await composer.press("Enter");
    },
  };
}

async function expectPublications(root: string, workspace: string, count: number) {
  const journals = await readNativeJournals(root, [workspace]);
  expect(journals).toHaveLength(1);
  const rows = (await readFile(toNamespacedPath(journals[0]!.file), "utf8")).trim().split("\n");
  const results = rows.map((line) => JSON.parse(line) as { message?: { role?: string; toolName?: string } })
    .filter(({ message }) => message?.role === "toolResult" && message.toolName === "publish_file");
  expect(results).toHaveLength(count);
}

async function expectImage(image: Locator, origin: string) {
  await expect(image).toBeVisible();
  await expect.poll(() => image.evaluate((element) => (element as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
  const src = await image.getAttribute("src");
  expect(src).toBeTruthy();
  const url = new URL(src!, origin);
  expect(url.origin).toBe(origin);
  expect(url.pathname).toMatch(/^\/api\/v1\/chat\/files\/[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}\/preview$/u);
  return url;
}

test("自由讨论跨工号下载和预览，重启后仍保留同名文件各版本的原字节", async ({ page, browser }, info) => {
  test.setTimeout(180_000);
  const fixture = await restartableYellow();
  try {
    await fixture.restart();
    const workspace = await realpath(join(fixture.data, "discussion"));
    const journalRoot = join(fixture.data, "omp-sessions", "discussion");
    const source = join(workspace, filename);
    const oldBytes = Buffer.from([0x00, 0xff, 0x01, 0x41, 0x0d, 0x0a]);
    const newBytes = Buffer.from("新版字节\n");
    const zipMembers = { "说明.txt": Buffer.from("交付说明\n"), "结果 data.bin": oldBytes };
    const imageBytes = await readFile(new URL("../../packages/ui/src/assets/provider-icons/model-provider-openai.png", import.meta.url));
    // 模型调用真实 Bash 打包，只发布一个归档；不预制最终交付结果。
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

    await page.setViewportSize({ width: 1100, height: 700 });
    const first = await openDiscussion(page, fixture.origin, "a00000021");
    await selectSessionModel(first.main, "zcode-chat");
    const stop = first.main.getByRole("button", exact("停止当前任务"));
    const deliver = async (prompt: string, count: number) => {
      await first.send(prompt);
      await expect(first.timeline.getByText(fileCallCompleted, { exact: true })).toHaveCount(count, { timeout: 25_000 });
      await expect(first.buttons).toHaveCount(count);
      await expect(stop).toBeHidden();
    };
    await first.send(plainPrompt);
    await expect(first.timeline.getByText(filePlainReply, { exact: true })).toBeVisible({ timeout: 25_000 });
    await expect(first.buttons).toHaveCount(0);
    await expect(stop).toBeHidden();
    const selected = first.list.getByRole("button").and(first.list.locator('[aria-current="true"]'));
    await expect(selected).toHaveCount(1);
    const title = await selected.getAttribute("aria-label");
    expect(title).toBeTruthy();

    await deliver(publishPrompt(filename), 1);
    const shownName = first.timeline.getByText(filename, { exact: true });
    await expect(shownName).toBeVisible();
    await expect(first.timeline.getByText(/^6\s+B$/)).toBeVisible();
    const draft = "下载不会覆盖未发送的草稿。";
    await first.composer.fill(draft);
    await first.buttons.first().scrollIntoViewIfNeeded();
    await expect(shownName).toBeInViewport();
    await info.attach("长文件名及下载入口", { body: await page.screenshot(), contentType: "image/png" });
    const original = await downloadFile(first.buttons.first(), filename, oldBytes);
    await expect(first.composer).toHaveText(draft);
    await expect(shownName).toBeVisible();

    await writeFile(source, newBytes);
    await deliver(publishPrompt(filename), 2);
    await unlink(source);
    await deliver(publishPrompt(imageName), 3);
    await unlink(join(workspace, imageName));
    const image = first.timeline.getByRole("img", { name: imageName });
    const imageUrl = await expectImage(image, fixture.origin);
    await image.scrollIntoViewIfNeeded();
    await info.attach("发布图片内联预览", { body: await page.screenshot(), contentType: "image/png" });
    await first.timeline.getByRole("button", exact(`打开图片预览: ${imageName}`)).click();
    const preview = page.getByRole("dialog");
    await expect(preview.getByRole("img", { name: imageName })).toBeVisible();
    await preview.getByRole("button", exact("关闭")).click();
    await expect(preview).toBeHidden();

    const reviewer = await browser.newContext({ locale: "zh-CN" });
    try {
      const reader = await reviewer.newPage();
      const discussion = await openDiscussion(reader, fixture.origin, "a00000022", title!);
      await discussion.composer.fill(draft);
      const openImage = discussion.timeline.getByRole("button", exact(`打开图片预览: ${imageName}`));
      await openImage.click();
      const dialog = reader.getByRole("dialog", exact(imageName));
      const originalImage = dialog.getByRole("img", exact(imageName));
      await expect(originalImage).toBeVisible();
      await dialog.getByRole("button", exact("圈画")).click();
      await dialog.getByRole("button", exact("矩形")).click();
      const box = (await originalImage.boundingBox())!;
      await reader.mouse.move(box.x + box.width * 0.2, box.y + box.height * 0.2);
      await reader.mouse.down();
      await reader.mouse.move(box.x + box.width * 0.8, box.y + box.height * 0.8);
      await reader.mouse.up();

      // 另一成员发起下一轮，原图由常驻尾轮进入虚拟历史。等本页看到新交付再操作。
      await deliver(`Chat file zip: ${JSON.stringify({
        command: "bun --no-env-file make-bundle.ts",
        description: "打包两份交付文件",
      })}`, 4);
      await expect(discussion.timeline.getByText(zipName, { exact: true })).toBeVisible();
      await dialog.getByRole("button", exact("关闭")).click();
      const guard = reader.getByRole("alertdialog", exact("标注尚未保存"));
      await guard.getByRole("button", exact("继续编辑")).click();
      await expect(dialog.getByRole("button", exact("撤销"))).toBeEnabled();
      await dialog.getByRole("button", exact("添加到聊天")).click();
      await expect(dialog).toBeHidden();
      await expect(discussion.composer).toHaveText(draft);
      const remove = discussion.main.getByRole("button", exact("移除附件：界面 预览-edited.png"));
      await expect(remove).toBeVisible();
      await expect(first.timeline.getByText(draft, { exact: true })).toHaveCount(0);
      await openImage.click();
      await dialog.getByRole("button", exact("关闭")).click();
      await expect(dialog).toBeHidden();
      await discussion.main.getByRole("button", exact("新建会话")).click();
      await expect(discussion.main.getByRole("heading", exact("新会话"))).toBeVisible();
      await expect(remove).toHaveCount(0);
    } finally {
      await reviewer.close();
    }
    const zipBytes = await readFile(join(workspace, zipName));
    await expect(first.timeline.getByRole("img", { name: filename })).toHaveCount(0);
    await expect(first.timeline.getByRole("img", { name: zipName })).toHaveCount(0);
    await expectPublications(journalRoot, workspace, 4);

    const other = await browser.newContext({ locale: "zh-CN", viewport: { width: 1280, height: 800 } });
    try {
      const peer = await other.newPage();
      const history = await openDiscussion(peer, fixture.origin, "a00000022", title!);
      await expect(history.buttons).toHaveCount(4);
      expect((await expectImage(history.timeline.getByRole("img", { name: imageName }), fixture.origin)).href).toBe(imageUrl.href);
      const newer = await downloadFile(history.buttons.nth(1), filename, newBytes);
      expect(newer.id).not.toBe(original.id);
      const publishedImage = await downloadFile(history.buttons.nth(2), imageName, imageBytes);
      expect(imageUrl.href).toBe(`${publishedImage.url.href}/preview`);
      for (const url of [original.url, imageUrl]) {
        const response = await other.request.get(new URL(url.pathname, e2eWebOrigin("red")).href);
        expect(response.status()).toBe(404);
        expect(response.headers()["content-disposition"]).toBeUndefined();
      }

      await peer.close();
      await fixture.restart();
      const cold = await other.newPage();
      const recovered = await openDiscussion(cold, fixture.origin, "a00000022", title!);
      await expect(recovered.buttons).toHaveCount(4);
      await expect(recovered.timeline.getByText(filename, { exact: true })).toHaveCount(2);
      expect((await expectImage(recovered.timeline.getByRole("img", { name: imageName }), fixture.origin)).href).toBe(imageUrl.href);
      const recoveredPreview = await other.request.get(imageUrl.href);
      expect(recoveredPreview.status()).toBe(200);
      expect(await recoveredPreview.body()).toEqual(imageBytes);
      for (const [index, name, bytes, id] of [
        [0, filename, oldBytes, original.id],
        [1, filename, newBytes, newer.id],
        [0, filename, oldBytes, original.id],
        [2, imageName, imageBytes, publishedImage.id],
      ] as const) {
        expect((await downloadFile(recovered.buttons.nth(index), name, bytes)).id).toBe(id);
      }
      const archive = await downloadFile(recovered.buttons.last(), zipName, zipBytes);
      const extracted = await JSZip.loadAsync(archive.bytes, { checkCRC32: true });
      expect(Object.keys(extracted.files).sort()).toEqual(Object.keys(zipMembers).sort());
      for (const [name, bytes] of Object.entries(zipMembers)) {
        expect(await extracted.file(name)!.async("nodebuffer")).toEqual(bytes);
      }
      await expectPublications(journalRoot, workspace, 4);

      // 只移除 ZIP 的发布副本，保留原文件和历史；不能回退读取原文件，也不能丢草稿。
      await unlink(join(fixture.data, "published-files", archive.id, "content"));
      const recoveryDraft = "下载失败时也保留草稿。";
      await recovered.composer.fill(recoveryDraft);
      const [errorTab] = await Promise.all([
        other.waitForEvent("page", { timeout: 10_000 }),
        recovered.buttons.last().click(),
      ]);
      await expect(errorTab).toHaveURL(archive.url.href);
      await expect(errorTab.locator("body")).toContainText("文件不存在或已不可用");
      await errorTab.close();
      await expect(recovered.composer).toHaveText(recoveryDraft);
      await expectPublications(journalRoot, workspace, 4);

      await unlink(join(fixture.data, "published-files", publishedImage.id, "content"));
      const fallback = await openDiscussion(await other.newPage(), fixture.origin, "a00000022", title!);
      await expect(fallback.timeline.getByText(imageName, { exact: true })).toBeVisible();
      await expect(fallback.timeline.getByText("暂时无法显示这张图片。", { exact: true })).toBeVisible();
      await expect(fallback.timeline.getByRole("img", { name: imageName })).toHaveCount(0);
      await expect(fallback.buttons).toHaveCount(4);
    } finally {
      await other.close();
    }
  } finally {
    await fixture.close();
  }
});
