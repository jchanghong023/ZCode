import { expect, test, type Page } from "@playwright/test";
import { activate, selectModel } from "./chat-browser.ts";

// 本文件全部用例使用 Chromium 自带的假摄像头与自动授权，不注入任何页面夹具。
// launchOptions 只能在文件顶层配置，describe 内配置会强制新 worker 而报错。
test.use({
  launchOptions: {
    args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"],
  },
});

const defaultModel = "zcode-chat";
const defaultReply = "VidaiMock E2E response.";

function controls(page: Page, isMobile: boolean) {
  const main = page.getByRole("main");
  const timeline = main.getByTestId("v4-timeline");
  const turns = timeline.locator("[data-v4-turn-unit]");
  return {
    page,
    isMobile,
    main,
    timeline,
    turns,
    composer: main.getByRole("textbox", { name: "消息内容", exact: true }),
    send: main.getByRole("button", { name: "发送消息", exact: true }),
    model: main.getByRole("button", { name: "模型", exact: true }),
    turn: (prompt: string) => turns.filter({ has: page.getByText(prompt, { exact: true }) }),
  };
}

type Chat = ReturnType<typeof controls>;

async function chooseModel(chat: Chat, id: string) {
  await selectModel(chat.page, chat.isMobile, id);
  await expect(chat.model).toContainText(id);
  await expect(chat.model).toBeEnabled();
}

async function startChat(page: Page, isMobile: boolean) {
  await page.goto("/chat");
  const chat = controls(page, isMobile);
  await expect(chat.main.getByRole("heading", { name: "新会话", exact: true })).toBeVisible();
  await chooseModel(chat, defaultModel);
  return chat;
}

async function send(chat: Chat, text: string) {
  await chat.composer.fill(text);
  await expect(chat.send).toBeEnabled();
  await activate(chat.send, chat.isMobile);
}

test("加号选择拍照、上传照片和上传文件，附件首发及续发", async ({ page, isMobile }) => {
  const chat = await startChat(page, isMobile);
  const add = chat.main.getByRole("button", { name: "添加", exact: true });
  const choose = async (name: string) => {
    await activate(add, isMobile, 48);
    const [chooser] = await Promise.all([
      page.waitForEvent("filechooser"),
      activate(page.getByRole("button", { name, exact: true }), isMobile),
    ]);
    expect(chooser.isMultiple()).toBe(name !== "拍照");
    expect(await chooser.element().getAttribute("capture")).toBe(
      name === "拍照" ? "environment" : null,
    );
    expect(await chooser.element().getAttribute("accept")).toBe(
      name === "上传文件" ? "" : "image/*",
    );
    return chooser;
  };
  if (isMobile) {
    // 手机继续走系统相机选择器，不用网页预览替代。
    await (await choose("拍照")).setFiles([]);
  } else {
    const camera = page.getByRole("dialog", { name: "拍照", exact: true });
    const preview = camera.getByLabel("相机预览", { exact: true });
    const openCamera = async () => {
      await activate(add, isMobile, 48);
      await expect(page.getByRole("button", { name: "拍照", exact: true })).toBeVisible();
      await page.getByRole("button", { name: "拍照", exact: true }).click();
      await expect(preview).toBeVisible();
      await expect
        .poll(() => preview.evaluate((video: HTMLVideoElement) => video.videoWidth))
        .toBeGreaterThan(0);
    };
    await openCamera();
    await camera.getByRole("button", { name: "取消", exact: true }).click();
    await expect(camera).toBeHidden();
    await expect(chat.send).toBeDisabled();
    await openCamera();
    await camera.getByRole("button", { name: "拍摄", exact: true }).click();
    await expect(camera).toBeHidden();
    const captured = chat.main.getByRole("button", { name: /^移除附件：camera-\d+\.png$/ });
    await expect(captured).toBeVisible();
    await activate(captured, isMobile);
  }
  await expect(chat.send).toBeDisabled();
  const photo = {
    name: "photo.png",
    mimeType: "image/png",
    buffer: Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNgYAAAAAMAASsJTYQAAAAASUVORK5CYII=",
      "base64",
    ),
  };
  await (await choose("上传照片")).setFiles(photo);
  await activate(chat.main.getByRole("button", { name: "移除附件：photo.png" }), isMobile);
  await expect(chat.send).toBeDisabled();
  await (
    await choose("上传文件")
  ).setFiles({
    name: "notes.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("chat attachment"),
  });
  await expect(chat.turns).toHaveCount(0);
  await activate(chat.send, isMobile);
  await expect(chat.timeline.getByText(defaultReply, { exact: true })).toBeVisible({
    timeout: 30000,
  });
  await expect(chat.main.getByRole("button", { name: "移除附件：notes.txt" })).toBeHidden();
  await expect(chat.model).toBeEnabled();
  await (await choose("上传照片")).setFiles(photo);
  await send(chat, "Chat photo follow-up");
  await expect(chat.timeline.getByText(defaultReply, { exact: true })).toHaveCount(2, {
    timeout: 30000,
  });
});
