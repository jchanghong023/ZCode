import { expect, test, type Locator, type Page } from "@playwright/test";
import { discussionControls, openProject, signIn } from "./aireq-discussion-browser.ts";

const exact = (name: string) => ({ name, exact: true });

async function openBoard(page: Page, workspace: Locator) {
  await workspace.getByRole("button", exact("画图")).click();
  const dialog = page.getByRole("dialog", exact("Sketch 画图"));
  const board = dialog.frameLocator('iframe[title="Sketch 画图"]');
  const canvas = board.getByLabel("绘图画布", { exact: true });
  await expect(board.getByRole("status").filter({ hasText: "可直接绘图" })).toBeVisible();
  return { dialog, board, canvas };
}

async function openComposer(page: Page) {
  await page.goto("/");
  await signIn(page, "a00000275");
  await openProject(page, "协作平台开发");
  await page.getByRole("button", exact("讨论需求 · 统一需求列表的空状态提示")).click();
  const chat = discussionControls(page, "需求");
  await expect(chat.composer).toBeEditable();
  return chat;
}

const drawing = (canvas: Locator) =>
  canvas.evaluate((element: HTMLCanvasElement) => element.toDataURL());

async function drawStroke(page: Page, canvas: Locator, y = 80) {
  await canvas.hover({ position: { x: 80, y } });
  await page.mouse.down();
  await canvas.hover({ position: { x: 140, y: y + 30 } });
  await page.mouse.up();
}

async function drawCanvasStroke(
  page: Page,
  canvas: Locator,
  from: { x: number; y: number },
  to: { x: number; y: number },
) {
  const box = (await canvas.boundingBox())!;
  const size = await canvas.evaluate((element: HTMLCanvasElement) => ({
    width: element.width,
    height: element.height,
  }));
  const toPagePoint = (point: { x: number; y: number }) => ({
    x: box.x + (point.x * box.width) / size.width,
    y: box.y + (point.y * box.height) / size.height,
  });
  const start = toPagePoint(from);
  const end = toPagePoint(to);
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(end.x, end.y);
  await page.mouse.up();
}

async function pasteSolidImage(
  canvas: Locator,
  width: number,
  height: number,
  color: string,
) {
  await canvas.evaluate(
    async (element: HTMLCanvasElement, options) => {
      const doc = element.ownerDocument;
      const win = doc.defaultView!;
      const source = doc.createElement("canvas");
      source.width = options.width;
      source.height = options.height;
      const sourceContext = source.getContext("2d")!;
      sourceContext.fillStyle = options.color;
      sourceContext.fillRect(0, 0, options.width, options.height);
      const blob = await new Promise<Blob>((resolve, reject) => {
        source.toBlob(
          (value) => (value ? resolve(value) : reject(new Error("无法生成背景图片"))),
          "image/png",
        );
      });
      const clipboard = new win.DataTransfer();
      clipboard.items.add(new win.File([blob], "background.png", { type: "image/png" }));
      doc.dispatchEvent(
        new win.ClipboardEvent("paste", {
          bubbles: true,
          cancelable: true,
          clipboardData: clipboard,
        }),
      );
    },
    { width, height, color },
  );
}

const pixelAt = (canvas: Locator, x: number, y: number) =>
  canvas.evaluate(
    (element: HTMLCanvasElement, point) =>
      Array.from(
        element.getContext("2d")!.getImageData(point.x, point.y, 1, 1).data,
      ),
    { x, y },
  );

for (const [width, height] of [
  [1100, 700],
  [1440, 900],
] as const) {
  test(`Sketch ${width}×${height}：Esc 保留笔迹和缩放，键盘平移及改尺寸不发送附件，放弃后重开为空`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height });
    const { workspace, composer } = await openComposer(page);
    const draft = "保留工作台里的原草稿。";
    await composer.fill(draft);
    const first = await openBoard(page, workspace);
    const shortcuts = first.board.getByText("快捷键", { exact: true });
    // 正则定位匹配包含换行缩进的原始文本；字符串定位会归一化空白。
    const resizeHint = first.board.getByText("聚焦尺寸手柄后：");
    await expect(resizeHint).toHaveCount(1);
    await expect(resizeHint).toBeHidden();
    await shortcuts.focus();
    await expect(shortcuts).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(resizeHint).toBeVisible();
    await expect(first.dialog).toBeVisible();
    await expect(shortcuts).toBeFocused();
    await page.keyboard.press("Space");
    await expect(resizeHint).toBeHidden();
    const empty = await drawing(first.canvas);
    const color = first.board.getByRole("button", exact("红色"));
    const wide = first.board.getByRole("button", exact("粗画笔"));
    await color.press("Space");
    await wide.press("Space");
    await expect(color).toHaveAttribute("aria-pressed", "true");
    await expect(wide).toHaveAttribute("aria-pressed", "true");
    await drawStroke(page, first.canvas);
    const inked = await drawing(first.canvas);
    expect(inked).not.toBe(empty);
    const left = async () => (await first.canvas.boundingBox())!.x;
    const beforeTemporaryPan = await left();
    await expect(first.board.getByRole("main", exact("绘图工作区"))).toBeFocused();
    await page.keyboard.down("Space");
    try {
      await drawStroke(page, first.canvas);
    } finally {
      await page.keyboard.up("Space");
    }
    await expect.poll(left).toBeGreaterThan(beforeTemporaryPan);
    expect(await drawing(first.canvas)).toBe(inked);
    const zoom = first.board.getByLabel("缩放比例", { exact: true });
    const enlarge = first.board.getByRole("button", exact("放大"));
    await enlarge.press("Enter");
    await enlarge.press("Enter");
    await expect(zoom).not.toHaveText("100%");
    const zoomed = await zoom.innerText();
    const pan = first.board.getByRole("button", exact("平移"));
    await pan.press("Space");
    await expect(pan).toHaveAttribute("aria-pressed", "true");
    const originalX = await left();
    await pan.press("ArrowRight");
    await expect.poll(left).toBeLessThan(originalX);
    const afterPan = await left();
    expect(await drawing(first.canvas)).toBe(inked);

    const discard = first.board.getByRole("alertdialog", exact("放弃当前绘图？"));
    const keep = discard.getByRole("button", exact("继续绘图"));
    await pan.press("Escape");
    await expect(keep).toBeFocused();
    await keep.press("Escape");
    await expect(discard).toBeHidden();
    await expect(pan).toBeFocused();
    await expect(zoom).toHaveText(zoomed);
    await expect.poll(left).toBe(afterPan);
    expect(await drawing(first.canvas)).toBe(inked);

    const cancel = first.board.getByRole("button", exact("取消"));
    const handle = first.board.getByRole("button", { name: /^调整画布尺寸，当前宽/ });
    await cancel.press("Tab");
    await expect(handle).toBeFocused();
    const [originalWidth, originalHeight, sample] = await first.canvas.evaluate(
      (canvas: HTMLCanvasElement) =>
        [
          canvas.width,
          canvas.height,
          [...canvas.getContext("2d")!.getImageData(80, 80, 1, 1).data],
        ] as const,
    );
    expect(sample[1]).toBeLessThan(255);
    await handle.press("ArrowRight");
    await handle.press("Shift+ArrowDown");
    await expect(handle).toHaveAccessibleName(
      `调整画布尺寸，当前宽 ${originalWidth + 10}、高 ${originalHeight + 50} 像素`,
    );
    expect(
      await first.canvas.evaluate((canvas: HTMLCanvasElement) => [
        ...canvas.getContext("2d")!.getImageData(80, 80, 1, 1).data,
      ]),
    ).toEqual(sample);
    expect(
      await handle.evaluate((element) => {
        const grip = element.getBoundingClientRect();
        const viewport = element.closest("main")!.getBoundingClientRect();
        return (
          grip.left >= viewport.left &&
          grip.right <= viewport.right &&
          grip.top >= viewport.top &&
          grip.bottom <= viewport.bottom
        );
      }),
    ).toBe(true);
    await handle.press("Enter");
    await expect(first.dialog).toBeVisible();
    await handle.press("Escape");
    await discard.getByRole("button", exact("放弃绘图")).press("Enter");
    await expect(first.dialog).toBeHidden();
    await expect(composer).toBeFocused();
    await expect(composer).toHaveText(draft);
    await expect(workspace.getByRole("button", exact("移除附件"))).toHaveCount(0);

    const reopened = await openBoard(page, workspace);
    expect(await drawing(reopened.canvas)).toBe(empty);
    await reopened.board.getByRole("button", exact("取消")).press("Escape");
    await expect(reopened.dialog).toBeHidden();
  });
}

test("Sketch 粘贴图片后擦除仅移除标注，撤销恢复标注，导出保留底图", async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 700 });
  const { workspace } = await openComposer(page);
  const { dialog, board, canvas } = await openBoard(page, workspace);
  const background = [20, 140, 90, 255];
  const red = [239, 68, 68, 255];
  await pasteSolidImage(canvas, 600, 360, "rgb(20, 140, 90)");
  await expect
    .poll(() => canvas.evaluate((element: HTMLCanvasElement) => [element.width, element.height]))
    .toEqual([600, 360]);
  expect(await pixelAt(canvas, 140, 150)).toEqual(background);

  await board.getByRole("button", exact("红色")).click();
  await board.getByRole("button", exact("粗画笔")).click();
  await drawCanvasStroke(page, canvas, { x: 100, y: 150 }, { x: 260, y: 150 });
  expect(await pixelAt(canvas, 140, 150)).toEqual(red);
  expect(await pixelAt(canvas, 240, 150)).toEqual(red);

  const eraser = board.getByRole("button", exact("白色橡皮擦"));
  await eraser.click();
  await expect(eraser).toHaveAttribute("aria-pressed", "true");
  await drawCanvasStroke(page, canvas, { x: 100, y: 150 }, { x: 180, y: 150 });
  expect(await pixelAt(canvas, 140, 150)).toEqual(background);
  expect(await pixelAt(canvas, 240, 150)).toEqual(red);

  await board.getByRole("button", exact("撤销")).click();
  await expect.poll(() => pixelAt(canvas, 140, 150)).toEqual(red);
  expect(await pixelAt(canvas, 240, 150)).toEqual(red);

  await drawCanvasStroke(page, canvas, { x: 100, y: 150 }, { x: 180, y: 150 });
  expect(await pixelAt(canvas, 140, 150)).toEqual(background);
  expect(await pixelAt(canvas, 240, 150)).toEqual(red);

  await board.getByRole("button", exact("添加附件")).click();
  await expect(dialog).toBeHidden();
  const attachment = workspace.getByAltText(/^sketch-\d+\.png$/);
  await expect(attachment).toHaveCount(1);
  const exported = await attachment.evaluate(async (image: HTMLImageElement) => {
    await image.decode();
    const copy = document.createElement("canvas");
    copy.width = image.naturalWidth;
    copy.height = image.naturalHeight;
    const copyContext = copy.getContext("2d")!;
    copyContext.drawImage(image, 0, 0);
    return {
      width: copy.width,
      height: copy.height,
      erased: Array.from(copyContext.getImageData(140, 150, 1, 1).data),
      annotation: Array.from(copyContext.getImageData(240, 150, 1, 1).data),
    };
  });
  expect(exported).toEqual({
    width: 600,
    height: 360,
    erased: background,
    annotation: red,
  });

  // 点击图片正中应打开预览，不能命中移除按钮而丢失未发送的手绘图。
  await attachment.click();
  const preview = page.getByRole("dialog", { name: /^sketch-\d+\.png$/ });
  await expect(preview).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(preview).toBeHidden();
  await expect(attachment).toBeVisible();
  const remove = workspace.getByRole("button", exact("移除附件"));
  await remove.hover();
  await expect(page.getByRole("tooltip")).toContainText((await attachment.getAttribute("alt"))!);
  await remove.click();
  await expect(attachment).toHaveCount(0);
});

test("Sketch 附件槽已满时真实添加被拒，原笔迹可继续编辑", async ({ page }) => {
  const { workspace, composer } = await openComposer(page);
  const draft = "附件满了也不清空输入。";
  await composer.fill(draft);
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aMWQAAAAASUVORK5CYII=",
    "base64",
  );
  const remove = workspace.getByRole("button", exact("移除附件"));
  await workspace.locator('input[type="file"]').setInputFiles(
    Array.from({ length: 8 }, (_, index) => ({
      name: `occupied-sketch-slot-${index}.png`,
      mimeType: "image/png",
      buffer: png,
    })),
  );
  await expect(remove).toHaveCount(8);
  const { dialog, canvas, board } = await openBoard(page, workspace);
  const empty = await drawing(canvas);
  await drawStroke(page, canvas);
  const inked = await drawing(canvas);
  expect(inked).not.toBe(empty);
  const add = board.getByRole("button", exact("添加附件"));
  await add.press("Enter");
  // 满槽由实际附件数量确定；画布提示列出的是可能原因，不是精确诊断。
  await expect(
    board.getByRole("status").filter({
      hasText: /^画图结果无法添加为附件，.*绘图已保留，请重试。$/,
    }),
  ).toBeVisible();
  await expect(add).toBeEnabled();
  expect(await drawing(canvas)).toBe(inked);
  await drawStroke(page, canvas, 160);
  expect(await drawing(canvas)).not.toBe(inked);
  await board.getByRole("button", exact("取消")).press("Enter");
  await board
    .getByRole("alertdialog", exact("放弃当前绘图？"))
    .getByRole("button", exact("放弃绘图"))
    .press("Enter");
  await expect(dialog).toBeHidden();
  await expect(composer).toHaveText(draft);
  await expect(remove).toHaveCount(8);
  await expect(workspace.getByAltText(/^sketch-\d+\.png$/)).toHaveCount(0);
});
