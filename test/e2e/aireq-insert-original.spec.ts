import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";
import { openDiscussion, startDiscussionProject } from "./aireq-discussion-browser.ts";
import { e2eOriginalImageOrigin, e2ePaths } from "./runtime.ts";

const project = "工作台开发";
const ir = { id: "IR20990101000010", title: "定位版图差异" };
const other = { id: "IR20990101000004", title: "展示最近访问的项目" };
const projectId = "gmockdev02";
const cli = fileURLToPath(new URL("../../scripts/mock-clouddragon/cli.mjs", import.meta.url));
const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);
const draft = "AIReq E2E insert original draft";
const title = "版图定位的云龙原文。";
const body = "原文的第二段说明。";
const label = "插入云龙原文";

function offlineIr(action: "show" | "update", target: string, domain: string, ...args: string[]) {
  const value = execFileSync(
    process.execPath,
    [
      "--no-env-file",
      cli,
      "ir",
      action,
      target,
      "--project",
      projectId,
      "--domain",
      domain,
      ...args,
    ],
    {
      encoding: "utf8",
      env: { ...process.env, ZCODE_CLOUDDRAGON_MOCK_DB: e2ePaths("yellow").cloudDragonDb },
    },
  );
  return JSON.parse(value).data as { ir: { description: string } };
}

test("黄区需求讨论：插入云龙原文和可读图片，保留草稿并只在显式发送后提交", async ({ page }) => {
  test.setTimeout(90_000);
  const delayedRequest = Promise.withResolvers<void>();
  const releaseImages = Promise.withResolvers<void>();
  let delayImages = false;
  const imageOrigin = new URL(e2eOriginalImageOrigin());
  const images = Bun.serve({
    hostname: imageOrigin.hostname,
    port: Number(imageOrigin.port),
    async fetch(request) {
      const path = new URL(request.url).pathname;
      const cors = { "Access-Control-Allow-Origin": "*" };
      if (path.endsWith("/missing.png")) return new Response(null, { status: 404, headers: cors });
      if (delayImages) {
        delayedRequest.resolve();
        await releaseImages.promise;
      }
      // 云龙原图允许 img 显示，但不向网页脚本开放图片字节。
      const headers = path.endsWith("/area.png")
        ? { "Content-Type": "application/octet-stream" }
        : { ...cors, "Content-Type": "image/png" };
      return new Response(png, { headers });
    },
  });
  const origin = `${images.url.origin}/cd-cloud-cloudreq-obp/images`;
  const original = offlineIr("show", ir.id, "900004").ir.description;
  const otherOriginal = offlineIr("show", other.id, "900002").ir.description;

  try {
    offlineIr(
      "update",
      ir.id,
      "900004",
      "--description",
      [
        `<p>${title}</p>`,
        `**${body}**`,
        "![版图示意][layout]",
        `<p><img alt="区域示意" src="${origin}/area.png"></p>`,
        `![重复的版图示意](${origin}/layout.png)`,
        `![缺失的图片](${origin}/missing.png)`,
        `[layout]: ${origin}/layout.png`,
      ].join("\n\n"),
    );
    offlineIr("update", other.id, "900002", "--description", "");

    await page.setViewportSize({ width: 1100, height: 700 });
    await startDiscussionProject(page, "yellow", project);
    // 本例直接修改了离线云龙；刷新项目后再打开讨论，避免复用上个用例读取的原文快照。
    const refresh = page.getByRole("button", { name: "刷新项目", exact: true });
    await refresh.click();
    await expect(page.getByText("已更新项目和需求。", { exact: true })).toBeVisible();
    const chat = await openDiscussion(page, "需求", ir);
    const insert = chat.composerGroup.getByRole("button", { name: label, exact: true });
    const review = chat.composerGroup.getByTestId("aireq-review-documents");
    const bubbles = chat.timeline.locator("[data-v4-user-input-bubble]");
    const submitted = bubbles.filter({ hasText: title });
    const firstImage = chat.composerGroup.getByAltText("yunlong-image-1.png", { exact: true });
    const secondImage = chat.composerGroup.getByAltText("yunlong-image-2.png", { exact: true });
    const previousImage = chat.composerGroup.getByAltText("original-draft.png", { exact: true });
    await expect(insert).toBeEnabled();
    expect((await insert.boundingBox())!.x).toBeLessThan((await review.boundingBox())!.x);
    await chat.workspace.getByRole("button", { name: "查看云龙原文", exact: true }).click();
    const pane = page.getByRole("complementary", { name: "右侧工作区" });
    const originalImage = pane.locator('img[alt="区域示意"]');
    await expect(originalImage).toBeVisible();
    await expect
      .poll(() => originalImage.evaluate((img: HTMLImageElement) => img.naturalWidth))
      .toBe(1);
    expect(
      await page.evaluate(async (url) => {
        try {
          await fetch(url);
          return true;
        } catch {
          return false;
        }
      }, `${origin}/area.png`),
    ).toBe(false);
    await chat.composer.fill(draft);
    await chat.composerGroup.getByRole("button", { name: "添加", exact: true }).click();
    const [chooser] = await Promise.all([
      page.waitForEvent("filechooser"),
      page.getByRole("button", { name: "上传文件", exact: true }).press("Enter"),
    ]);
    await chooser.setFiles({ name: "original-draft.png", mimeType: "image/png", buffer: png });
    await expect(previousImage).toBeVisible();

    await insert.click();
    await expect(page.getByText("1 张云龙原图未能加入草稿。", { exact: true })).toBeVisible();
    await expect(chat.composer).toHaveText(
      new RegExp(`^${draft}\\s*${ir.id} · ${ir.title}\\s*${title}`),
    );
    await expect(chat.composer).toContainText(body);
    await expect(chat.composer).not.toContainText("<p>");
    await expect(chat.composer).not.toContainText(origin);
    await expect(chat.composer).toBeFocused();
    await expect(previousImage).toBeVisible();
    await expect(firstImage).toBeVisible();
    await expect(secondImage).toBeVisible();
    await expect(chat.composerGroup.locator('img[alt^="yunlong-image-"]')).toHaveCount(2);
    await expect(submitted).toHaveCount(0);

    await chat.send.click();
    await expect(submitted).toHaveCount(1);
    await expect(submitted).toContainText(`${ir.id} · ${ir.title}`);
    await expect(
      chat.timeline.getByText("已收到云龙原文和三张图片。", { exact: true }),
    ).toBeVisible({
      timeout: 30_000,
    });
    await expect(chat.stop).toBeHidden();
    await expect(chat.composer).toBeEmpty();

    delayImages = true;
    await chat.composer.fill("原需求的草稿");
    await insert.click();
    await delayedRequest.promise;
    await expect(insert).toBeDisabled();
    await chat.back.click();
    const otherChat = await openDiscussion(page, "需求", other);
    await otherChat.composer.fill("另一个需求的草稿");
    releaseImages.resolve();
    await otherChat.composerGroup.getByRole("button", { name: label, exact: true }).click();
    await expect(
      page.getByText("已插入 IR 信息。云龙原文暂无正文。", { exact: true }),
    ).toBeVisible();
    await expect(otherChat.composer).toHaveText(
      new RegExp(`^另一个需求的草稿\\s*${other.id} · ${other.title}$`),
    );
    await expect(firstImage).toHaveCount(0);
    await otherChat.back.click();
    await openDiscussion(page, "需求", ir);
    await expect(chat.composer).toHaveText("原需求的草稿");
    await expect(firstImage).toHaveCount(0);
    await expect(secondImage).toHaveCount(0);
  } finally {
    releaseImages.resolve();
    images.stop(true);
    offlineIr("update", ir.id, "900004", "--description", original);
    offlineIr("update", other.id, "900002", "--description", otherOriginal);
  }
});
