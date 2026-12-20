import { expect, test, type JSHandle } from "@playwright/test";
import { openDiscussion, startDiscussionProject } from "./aireq-discussion-browser.ts";

// 本文件全部用例使用 Chromium 自带的假摄像头与自动授权，不注入任何页面夹具。
// launchOptions 只能在文件顶层配置，describe 内配置会强制新 worker 而报错。
test.use({
  launchOptions: {
    args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"],
  },
});

const project = "工作台开发";
const commandIR = { id: "IR20990101000004", title: "展示最近访问的项目" };

// 弹窗关闭后 <video> 会被卸载，用 Playwright 句柄持有原生媒体流，不向页面注入任何全局属性。
function cameraTrackStates(stream: JSHandle<MediaStream>) {
  return stream.evaluate((media) => media.getTracks().map((track) => track.readyState));
}

for (const [zone, agent] of [
  ["yellow", "需求"],
  ["red", "方案"],
] as const) {
  test(`${zone} ${agent}讨论：真实相机预览、取消释放、拍摄只进当前草稿且不自动发送`, async ({
    page,
  }) => {
    await startDiscussionProject(page, zone, project, {
      requirements: zone === "red" ? [commandIR] : undefined,
    });
    const chat = await openDiscussion(page, agent, commandIR);
    const messages = chat.timeline.locator("[data-v4-user-input-bubble]");
    await chat.composer.fill("拍照正文");
    const camera = page.getByRole("dialog", { name: "拍照", exact: true });
    const preview = camera.getByLabel("相机预览", { exact: true });

    await chat.workspace.getByRole("button", { name: "添加", exact: true }).click();
    await expect(page.getByRole("button", { name: "拍照", exact: true })).toBeVisible();
    await page.getByRole("button", { name: "拍照", exact: true }).click();
    await expect(preview).toBeVisible();
    await expect
      .poll(() => preview.evaluate((video: HTMLVideoElement) => video.videoWidth))
      .toBeGreaterThan(0);
    const cancelledStream = await preview.evaluateHandle(
      (video: HTMLVideoElement) => video.srcObject as MediaStream,
    );
    await camera.getByRole("button", { name: "取消", exact: true }).click();
    await expect(camera).toBeHidden();
    // 只隐藏弹窗不停止采集时 track 仍是 live；相机占用类回归必须在这里失败。
    await expect.poll(() => cameraTrackStates(cancelledStream)).toEqual(["ended"]);
    await cancelledStream.dispose();
    await expect(chat.composerGroup.getByAltText(/^camera-\d+\.png$/)).toHaveCount(0);
    await expect(chat.composer).toHaveText("拍照正文");

    await chat.workspace.getByRole("button", { name: "添加", exact: true }).click();
    await page.getByRole("button", { name: "拍照", exact: true }).click();
    await expect
      .poll(() => preview.evaluate((video: HTMLVideoElement) => video.videoWidth))
      .toBeGreaterThan(0);
    const capturedStream = await preview.evaluateHandle(
      (video: HTMLVideoElement) => video.srcObject as MediaStream,
    );
    await camera.getByRole("button", { name: "拍摄", exact: true }).click();
    await expect(camera).toBeHidden();
    await expect.poll(() => cameraTrackStates(capturedStream)).toEqual(["ended"]);
    await capturedStream.dispose();
    const captured = chat.composerGroup.getByAltText(/^camera-\d+\.png$/);
    await expect(captured).toBeVisible();
    await expect(chat.composer).toHaveText("拍照正文");
    await expect(chat.stop).toBeHidden();
    // 正文与照片都只能留在草稿里，不能出现在已发送的用户消息中。
    await expect(messages.getByText("拍照正文", { exact: true })).toHaveCount(0);
    await expect(chat.timeline.getByAltText(/^camera-\d+\.png$/)).toHaveCount(0);
  });
}
