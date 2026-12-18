import {
  expect,
  type Browser,
  type BrowserContextOptions,
  type Locator,
  type Page,
  type TestInfo,
} from "@playwright/test";

/** CSSOM 的 clientWidth 末端取整，仅差亚像素却仍完整可操作的目标会被误判为未露出。 */
async function fullyVisibleToDevicePixel(control: Locator): Promise<boolean> {
  return control.evaluate(
    (element) =>
      new Promise<boolean>((resolve) => {
        const observer = new IntersectionObserver(([entry]) => {
          observer.disconnect();
          const hit = entry!;
          const box = hit.boundingClientRect;
          const visible = hit.intersectionRect;
          const dpr = window.devicePixelRatio;
          const px = (edge: number) => Math.round(edge * dpr);
          resolve(
            hit.isIntersecting &&
              px(box.left) === px(visible.left) &&
              px(box.right) === px(visible.right) &&
              px(box.top) === px(visible.top) &&
              px(box.bottom) === px(visible.bottom),
          );
        });
        observer.observe(element);
      }),
  );
}

/** Return a stable, unobstructed touch point without letting Playwright scroll to it. */
export async function expectTouchTarget(
  control: Locator,
  minSize = 0,
  viewportRatio = 1,
): Promise<{ x: number; y: number }> {
  if (viewportRatio === 1) {
    await expect
      .poll(() => fullyVisibleToDevicePixel(control), {
        message: "The control is fully visible to the device pixel",
      })
      .toBe(true);
  } else {
    await expect(control).toBeInViewport({ ratio: viewportRatio });
  }
  let point: { x: number; y: number } | null = null;
  await expect
    .poll(
      async () => {
        point = await control.evaluate(async (element, minSize) => {
          const before = element.getBoundingClientRect();
          await new Promise(requestAnimationFrame);
          const box = element.getBoundingClientRect();
          if (
            before.x !== box.x ||
            before.y !== box.y ||
            before.width !== box.width ||
            before.height !== box.height ||
            box.width < minSize ||
            box.height < minSize
          ) {
            return null;
          }
          const x = box.left + box.width / 2;
          const y = box.top + box.height / 2;
          const edge = minSize / 2 - 1;
          // Probe both axes; rounded controls need not accept touches at the corners.
          const points = minSize
            ? [
                [x, y],
                [x - edge, y],
                [x + edge, y],
                [x, y - edge],
                [x, y + edge],
              ]
            : [[x, y]];
          return points.every(([left, top]) =>
            element.contains(document.elementFromPoint(left!, top!)),
          )
            ? { x, y }
            : null;
        }, minSize);
        return point !== null;
      },
      {
        message: `The control is stable and receives touch${minSize ? ` across ${minSize}×${minSize} CSS px` : ""}`,
      },
    )
    .toBe(true);
  return point!;
}

export async function activate(
  control: Locator,
  isMobile: boolean,
  minSize = 0,
  viewportRatio = 1,
): Promise<void> {
  if (!isMobile) return control.click();
  await expect(control).toBeEnabled();
  const { x, y } = await expectTouchTarget(control, minSize, viewportRatio);
  await control.page().touchscreen.tap(x, y);
}

/** Only for intentional navigation inside a scrollable list, not pinned controls. */
export async function revealByTouch(
  container: Locator,
  target: Locator,
  axis: "vertical" | "horizontal" = "vertical",
): Promise<void> {
  await expect(target).toBeAttached();
  // A portalled list may slide into place independently of the drawer beneath it.
  // Sample swipe coordinates only after the list's final geometry reaches hit testing.
  await container.evaluate(async (element) => {
    const animations = element
      .getAnimations()
      .filter(({ effect }) => effect && Number.isFinite(effect.getComputedTiming().endTime));
    if (!animations.length) return;
    await Promise.all(animations.map((animation) => animation.finished));
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
    );
  });
  const page = container.page();
  const scrollPosition = () =>
    container.evaluate(
      (element, axis) => (axis === "vertical" ? element.scrollTop : element.scrollLeft),
      axis,
    );
  const clip = () =>
    container.evaluate(
      (element) =>
        new Promise<{
          top: number;
          bottom: number;
          left: number;
          right: number;
        }>((resolve) => {
          const observer = new IntersectionObserver(([entry]) => {
            observer.disconnect();
            const { top, bottom, left, right } = entry!.intersectionRect;
            const box = entry!.boundingClientRect;
            const contentTop = box.top + element.clientTop;
            const contentLeft = box.left + element.clientLeft;
            resolve({
              top: Math.max(top, contentTop),
              bottom: Math.min(bottom, contentTop + element.clientHeight),
              left: Math.max(left, contentLeft),
              right: Math.min(right, contentLeft + element.clientWidth),
            });
          });
          observer.observe(element);
        }),
    );

  let cdp: Awaited<ReturnType<ReturnType<Page["context"]>["newCDPSession"]>> | undefined;
  try {
    for (let gesture = 0; gesture < 24; gesture++) {
      const item = await target.boundingBox();
      if (!item) throw new Error("The list item is not rendered.");
      const region = await clip();
      const vertical = axis === "vertical";
      const lower = vertical ? region.top : region.left;
      const upper = vertical ? region.bottom : region.right;
      const start = vertical ? item.y : item.x;
      const end = start + (vertical ? item.height : item.width);
      if ((start >= lower && end <= upper) || (await fullyVisibleToDevicePixel(target))) return;
      if (end - start > upper - lower)
        throw new Error("The list cannot expose a full touch target.");
      const forward = end > upper;
      const inset = Math.min(12, (upper - lower) / 4);
      const origin = forward ? upper - inset : lower + inset;
      const overlap = forward ? end - upper : lower - start;
      const travel = Math.min(140, upper - lower - 2 * inset, overlap + 32);
      const drag = await container.evaluate(
        (element, { region, vertical, forward, origin, travel }) => {
          const oppositeLow = vertical ? region.left : region.top;
          const oppositeHigh = vertical ? region.right : region.bottom;
          for (const fraction of [0.5, 0.25, 0.75]) {
            const cross = oppositeLow + (oppositeHigh - oppositeLow) * fraction;
            const at = (offset: number) =>
              vertical ? { x: cross, y: origin + offset } : { x: origin + offset, y: cross };
            const from = at(0);
            if (element.contains(document.elementFromPoint(from.x, from.y))) {
              return { from, to: at(forward ? -travel : travel) };
            }
          }
          return null;
        },
        { region, vertical, forward, origin, travel },
      );
      if (!drag) throw new Error("The scrolling list has no exposed touch surface.");
      const previous = await scrollPosition();
      cdp ??= await page.context().newCDPSession(page);
      const began = Date.now() / 1000 - 1;
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchStart",
        timestamp: began,
        touchPoints: [drag.from],
      });
      try {
        for (let step = 1; step <= 5; step++) {
          await cdp.send("Input.dispatchTouchEvent", {
            type: "touchMove",
            timestamp: began + step * 0.05,
            touchPoints: [
              {
                x: drag.from.x + ((drag.to.x - drag.from.x) * step) / 5,
                y: drag.from.y + ((drag.to.y - drag.from.y) * step) / 5,
              },
            ],
          });
        }
        await expect
          .poll(scrollPosition, { message: "Touch drag scrolls the requested list" })
          .not.toBe(previous);
      } finally {
        await cdp.send("Input.dispatchTouchEvent", {
          type: "touchEnd",
          timestamp: began + 0.45,
          touchPoints: [],
        });
      }
    }
    throw new Error("The list did not expose the target after touch scrolling.");
  } finally {
    await cdp?.detach();
  }
}

function sidebar(page: Page) {
  return page.getByRole("complementary", { name: "会话列表", exact: true });
}

export async function openRecent(page: Page, isMobile: boolean): Promise<void> {
  if (!isMobile) return;
  const open = page.getByRole("button", { name: "打开会话列表", exact: true });
  const back = sidebar(page).getByRole("button", { name: "返回聊天", exact: true });
  // 有原生历史的页面也可能直接落在最近会话，不再要求重复打开已经显示的侧栏。
  await expect(open.or(back).first()).toBeVisible();
  if (!(await back.isVisible())) await activate(open, true);
}

export async function closeRecent(page: Page, isMobile: boolean): Promise<void> {
  if (isMobile) {
    await activate(sidebar(page).getByRole("button", { name: "返回聊天", exact: true }), isMobile);
  }
}

export function projectPicker(page: Page, isMobile: boolean): Locator {
  const container = isMobile ? sidebar(page) : page.getByRole("main");
  return container.getByRole("button", { name: /^选择项目(?:：|$)/ });
}

export async function activateProjectOption(dialog: Locator, option: Locator, isMobile: boolean) {
  if (!isMobile) return option.click();
  // 最近项目异步载入后会推移列表末尾；同一次尝试里完成滑动和真实点按。
  await expect(async () => {
    await revealByTouch(dialog, option);
    await activate(option, true, 48);
  }).toPass({ timeout: 12_000 });
}

export async function chooseWorkspace(
  page: Page,
  isMobile: boolean,
  workspace: string,
): Promise<void> {
  await openRecent(page, isMobile);
  await activate(projectPicker(page, isMobile), isMobile);
  const dialog = page.getByRole("dialog", { name: "选择项目", exact: true });
  const otherDirectory = dialog.getByRole("button", { name: "选择其他目录…", exact: true });
  await activateProjectOption(dialog, otherDirectory, isMobile);
  await dialog.getByRole("textbox", { name: "工作目录路径", exact: true }).fill(workspace);
  await activate(dialog.getByRole("button", { name: "应用", exact: true }), isMobile);
  await closeRecent(page, isMobile);
}

export const chatModelRoles = ["default", "smol", "slow", "task"] as const;

export function sessionModelButton(page: Page) {
  return page.getByRole("main").getByRole("button", { name: "模型", exact: true });
}

export function sessionModels(page: Page) {
  return page.getByRole("dialog", { name: "会话模型", exact: true });
}

export function modelRow(panel: Locator, role: string) {
  return panel.getByRole("button", { name: role, exact: true });
}

export async function openModelRow(panel: Locator, isMobile: boolean, role: string) {
  await activate(modelRow(panel, role), isMobile);
  return panel.page().getByRole("dialog", { name: `${role}模型`, exact: true });
}

export async function openSessionModelRow(page: Page, isMobile: boolean, role = "default") {
  await activate(sessionModelButton(page), isMobile);
  return openModelRow(sessionModels(page), isMobile, role);
}

export async function pickModel(
  picker: Locator,
  isMobile: boolean,
  model: string,
  provider = "vidaimock-e2e",
) {
  const id = `${provider}/${model}`;
  await picker.getByRole("searchbox", { name: "搜索模型或供应商" }).fill(id);
  const option = picker.getByRole("button", { name: id, exact: true });
  await activate(option, isMobile);
  await expect(option).toHaveAttribute("aria-pressed", "true");
}

export async function closeSessionModelRow(picker: Locator, isMobile: boolean) {
  await activate(picker.getByRole("button", { name: "返回", exact: true }), isMobile);
  await expect(picker).toBeHidden();
  const panel = sessionModels(picker.page());
  await activate(panel.getByRole("button", { name: "关闭", exact: true }), isMobile);
  await expect(panel).toBeHidden();
}

export async function selectModel(
  page: Page,
  isMobile: boolean,
  model: string,
  provider = "vidaimock-e2e",
): Promise<void> {
  const picker = await openSessionModelRow(page, isMobile);
  await pickModel(picker, isMobile, model, provider);
  await closeSessionModelRow(picker, isMobile);
}

export function newChatContext(
  browser: Browser,
  testInfo: TestInfo,
  overrides?: BrowserContextOptions,
) {
  const { baseURL, locale, viewport, isMobile, hasTouch, deviceScaleFactor, userAgent } =
    testInfo.project.use;
  return browser.newContext({
    baseURL,
    locale,
    viewport,
    isMobile,
    hasTouch,
    deviceScaleFactor,
    userAgent,
    ...overrides,
  });
}
