import { expect, test, type Locator, type Page } from "@playwright/test";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { BufferReader, deserialize, ProtocolMessageType, VSBuffer } from "@zcode/rpc";
import { RequestType, ResponseType } from "../../packages/rpc/src/channels.shared.ts";
import { HEADER_SIZE } from "../../packages/rpc/src/protocol.ts";
import {
  discussionModelRoles,
  discussionModels,
  discussionWorkDirectory,
  openDiscussion,
  openProject,
  redAdministrator,
  requirementsModelId,
  showAllProjectRequirements,
  signIn,
  startDiscussionProject,
} from "./aireq-discussion-browser.ts";
import { e2ePaths, e2eWebOrigin } from "./runtime.ts";
import { sessionStatusTrigger } from "./session-status-browser.ts";

const project = "工作台开发";
const projectId = "gmockdev02";
const skillName = "aireq-command-proof";
const skillProof = "AIREQ_SKILL_PROOF";
const commandIR = { id: "IR20990101000004", title: "展示最近访问的项目" };
const imageIR = { id: "IR20990101000010", title: "定位版图差异" };
// 红区附件用例使用独立的已有需求，保留“定位版图差异”给未定版负例。
const redImageIR = { id: "IR20990101000009", title: "LVS 差异归类" };
const imageFor = (zone: "yellow" | "red") => (zone === "red" ? redImageIR : imageIR);
const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNgYAAAAAMAASsJTYQAAAAASUVORK5CYII=",
  "base64",
);
// 最小的单页 PDF；验证附件仍能发送，但不再承诺没有阅读器的预览。
const pdf = Buffer.from(
  "JVBERi0xLjQKMSAwIG9iago8PCAvVHlwZSAvQ2F0YWxvZyAvUGFnZXMgMiAwIFIgPj4KZW5kb2JqCjIgMCBvYmoKPDwgL1R5cGUgL1BhZ2VzIC9LaWRzIFszIDAgUl0gL0NvdW50IDEgPj4KZW5kb2JqCjMgMCBvYmoKPDwgL1R5cGUgL1BhZ2UgL1BhcmVudCAyIDAgUiAvTWVkaWFCb3ggWzAgMCAxMDAgMTAwXSA+PgplbmRvYmoKeHJlZgowIDQKMDAwMDAwMDAwMCA2NTUzNSBmCjAwMDAwMDAwMDkgMDAwMDAgbiAKMDAwMDAwMDA1OCAwMDAwMCBuIAowMDAwMDAwMTE1IDAwMDAwIG4gCnRyYWlsZXIKPDwgL1NpemUgNCAvUm9vdCAxIDAgUiA+PgpzdGFydHhyZWYKMTg2CiUlRU9GCg==",
  "base64",
);
const largePng = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAYAAACqaXHeAAAAl0lEQVR4nO3QMREAIBDAsPeFO0SzgowMdMje66x97s9GB2gN0AFaA3SA1gAdoDVAB2gN0AFaA3SA1gAdoDVAB2gN0AFaA3SA1gAdoDVAB2gN0AFaA3SA1gAdoDVAB2gN0AFaA3SA1gAdoDVAB2gN0AFaA3SA1gAdoD1wkSKGOtOOZgAAAABJRU5ErkJggg==",
  "base64",
);

async function imageBytes(locator: Locator) {
  await expect(locator).toBeVisible();
  return locator.evaluate(async (image: HTMLImageElement) => {
    await image.decode();
    const response = await fetch(image.currentSrc);
    if (!response.ok) throw new Error(`Cannot open image: ${response.status}`);
    return [...new Uint8Array(await response.arrayBuffer())];
  });
}

function readRegularRpcFrame(message: string | Buffer) {
  if (
    typeof message === "string" ||
    message.length <= HEADER_SIZE ||
    message[0] !== ProtocolMessageType.Regular ||
    message.readUInt32BE(9) !== message.length - HEADER_SIZE
  )
    return;
  return new BufferReader(VSBuffer.wrap(message.subarray(HEADER_SIZE)));
}

// 本轮独占传输：只在显式布防后让一条真实 attachmentReadV4 所在连接断开；帧内容原样转发。
async function disconnectOneAttachmentRead(page: Page) {
  type ReadRequest = { sessionId?: string; ref?: string };
  const reconnected = Promise.withResolvers<void>();
  const resubscribed = Promise.withResolvers<void>();
  let armed = false;
  let faulted = false;
  let faultedRequest: ReadRequest | undefined;
  const oldRefs = new Set<string>();
  let oldSessionId: string | undefined;
  const retriedRequests: ReadRequest[] = [];
  const closeReason = { code: 1011, reason: "E2E attachment read disconnect" };
  await page.routeWebSocket(
    (url) => url.pathname === "/ws",
    (browser) => {
      const server = browser.connectToServer();
      if (faulted) reconnected.resolve();
      // 显式 close 监听会关掉 Playwright 的自动联动关闭；两端由本例自己收口。
      browser.onClose(() => {});
      server.onClose(() => {});
      let disconnecting = false;
      let subscribeId: number | undefined;
      browser.onMessage((message) => {
        const frameReader = readRegularRpcFrame(message);
        if (frameReader) {
          const header = deserialize(frameReader) as [number, number, string?, string?];
          if (header[0] === RequestType.Promise && header[3] === "attachmentReadV4") {
            const [params] = deserialize(frameReader) as [ReadRequest?];
            const request = { sessionId: params?.sessionId, ref: params?.ref };
            if (!armed) {
              if (request.ref) oldRefs.add(request.ref);
              if (request.sessionId) oldSessionId = request.sessionId;
            } else if (faulted) {
              retriedRequests.push(request);
            } else if (
              request.ref &&
              !oldRefs.has(request.ref) &&
              (!oldSessionId || request.sessionId === oldSessionId)
            ) {
              faulted = true;
              faultedRequest = request;
              disconnecting = true;
              void Promise.allSettled([browser.close(closeReason), server.close(closeReason)]);
              return;
            }
          }
          if (
            faulted &&
            header[0] === RequestType.Promise &&
            header[3] === "subscribeConversationV4"
          ) {
            const [params] = deserialize(frameReader) as [{ sessionId?: string }?];
            if (params?.sessionId === faultedRequest?.sessionId) subscribeId = header[1];
          }
        }
        if (!disconnecting) server.send(message);
      });
      server.onMessage((message) => {
        const frameReader = readRegularRpcFrame(message);
        if (frameReader && subscribeId !== undefined) {
          const header = deserialize(frameReader) as [number, number];
          if (header[0] === ResponseType.PromiseSuccess && header[1] === subscribeId) {
            // 新 socket 已建立不等于 reader 可用；同会话真实 resubscribe ACK 才算恢复。
            subscribeId = undefined;
            resubscribed.resolve();
          }
        }
        browser.send(message);
      });
    },
  );
  return {
    reconnected: reconnected.promise,
    resubscribed: resubscribed.promise,
    arm: () => {
      armed = true;
    },
    oldRefs: () => oldRefs,
    faultedRequest: () => faultedRequest,
    retriedRequests,
    oldSessionId: () => oldSessionId,
  };
}

for (const [zone, agent, reader] of [
  ["yellow", "需求", "a00000002"],
  ["red", "方案", redAdministrator],
] as const) {
  test(`${zone} ${agent}讨论：$ 按当前目录列出项目和共享技能，只插入草稿`, async ({ page }) => {
    const { data } = e2ePaths(zone);
    const workSkills = join(discussionWorkDirectory(zone, project), ".omp", "skills");
    const skills = [
      [join(data, "skills", "shared"), "shared-reference"],
      [join(data, "projects", projectId, ".omp", "skills"), "project-reference"],
      [workSkills, "native-reference"],
    ] as const;
    const created: string[] = [];
    try {
      for (const [root, name] of skills) {
        const dir = join(root, name);
        created.push(dir);
        await mkdir(dir, { recursive: true });
        await writeFile(
          join(dir, "SKILL.md"),
          `---\nname: ${name}\ndescription: Reference ${name}\n---\n${skillProof}\n`,
        );
      }
      await startDiscussionProject(page, zone, project, {
        requirements: zone === "red" ? [commandIR] : undefined,
      });
      const { composer, timeline } = await openDiscussion(page, agent, commandIR);
      const messages = timeline.locator("[data-v4-user-input-bubble]");
      const before = await messages.count();
      const panel = page.locator('[data-trigger="$"]');
      await composer.pressSequentially("$");
      await expect(panel).toBeVisible();
      await expect(panel).toContainText("输入内容以搜索技能");
      await composer.fill("请审核这段正文");
      await composer.press("Home");
      await composer.pressSequentially("$sh");
      await panel.getByRole("option").filter({ hasText: "shared-reference" }).click();
      await expect(composer.locator('[data-mention-category="skills"]')).toHaveCount(1);
      await expect(composer).toContainText("请审核这段正文");
      await expect(messages).toHaveCount(before);
      await composer.fill("");
      for (const [, name] of skills) {
        await composer.pressSequentially(`$${name}`);
        const option = panel.getByRole("option").filter({ hasText: name });
        await expect(option).toBeVisible();
        await expect(option).not.toContainText(skillProof);
        await option.click();
        await expect(composer.locator('[data-mention-category="skills"]')).toHaveCount(1);
        await expect(messages).toHaveCount(before);
        await composer.fill("");
      }
      const late = join(data, "skills", "shared", "shared-added-later");
      created.push(late);
      await mkdir(late, { recursive: true });
      await writeFile(
        join(late, "SKILL.md"),
        `---\nname: shared-added-later\ndescription: Reference shared-added-later\n---\n${skillProof}\n`,
      );
      await composer.pressSequentially("$shared-added-later");
      const lateOption = panel.getByRole("option").filter({ hasText: "shared-added-later" });
      await expect(lateOption).toBeVisible();
      await expect(lateOption).not.toContainText(skillProof);
      await composer.fill("");
    } finally {
      for (const dir of created) await rm(dir, { recursive: true, force: true });
    }
  });

  test(`${zone} ${agent}讨论：像 Chat 一样切换会话模型和思考档位`, async ({ page }) => {
    test.setTimeout(90_000);
    await page.setViewportSize({ width: 1100, height: 700 });
    await startDiscussionProject(page, zone, project, {
      requirements: zone === "red" ? [commandIR, imageFor(zone)] : undefined,
    });
    const chat = await openDiscussion(page, agent, commandIR);
    const models = discussionModels(page, chat.composerGroup);
    const picker = models.trigger;
    const expectSingleModelControl = async () => {
      await expect(picker).toHaveCount(1);
      await expect(
        chat.composerGroup.getByRole("button", { name: "配置角色模型", exact: true }),
      ).toHaveCount(0);
    };
    const nextModel = "zcode-tools";
    const beforeFirstSend = "zcode-agent";
    const slowPrompt = "AIReq E2E 停止前的进行中回合";
    const liveRoles = [
      ["smol", nextModel, "zcode-child"],
      ["slow", "zcode-agent", "zcode-requirements"],
      ["task", nextModel, "zcode-child"],
    ] as const;
    const defaultThought = (details: Locator) =>
      details.getByRole("button", { name: "默认思考档位", exact: true });
    const highThought = (details: Locator) =>
      details.getByRole("group", { name: "思考强度", exact: true }).getByRole("button", {
        name: "高",
        exact: true,
      });

    await expectSingleModelControl();
    await picker.click();
    await expect(models.row("default")).toContainText(requirementsModelId);
    const rowButtons = models.dialog.getByRole("button", { name: /^(default|smol|slow|task)$/ });
    await expect(rowButtons).toHaveCount(4);
    for (const [index, role] of discussionModelRoles.entries())
      await expect(rowButtons.nth(index)).toHaveAccessibleName(role);
    await expect(
      models.dialog.getByRole("button", { name: /批量选择|模型设置|默认模型|提供商额度/ }),
    ).toHaveCount(0);
    await expect(models.row("smol")).toContainText("zcode-child");
    await models.choose("smol", beforeFirstSend);
    await models.close();
    const personalEntries = page.getByRole("button", {
      name: /^(默认模型|模型设置|提供商额度)$/,
    });
    await expect(personalEntries).toHaveCount(0);
    await page.getByRole("button", { name: "设置", exact: true }).click();
    await expect(page.getByTestId("aireq-settings")).toBeVisible();
    await expect(personalEntries).toHaveCount(0);
    await page.getByRole("button", { name: "返回工作区", exact: true }).click();
    if (zone === "yellow") {
      await expect(chat.workspace.getByText("暂无文档", { exact: true })).toBeVisible();
      await expect(
        chat.workspace.getByText("生成文档后即可发起评审。", { exact: true }),
      ).toBeVisible();
    }
    await chat.workspace.getByRole("button", { name: "查看云龙原文", exact: true }).click();
    await expect(
      page.getByRole("complementary", { name: "右侧工作区", exact: true }),
    ).toBeVisible();
    await expectSingleModelControl();
    const reviewLabel = zone === "yellow" ? "评审需求" : "审查方案 · 最新 V1";
    const review = chat.composerGroup.getByRole("button", { name: reviewLabel, exact: true });
    for (const [width, height] of [
      [1100, 700],
      [1280, 800],
    ] as const) {
      await page.setViewportSize({ width, height });
      await expect(review).toHaveText(reviewLabel);
      await expect(review).toBeInViewport({ ratio: 0.99 });
      await expect(chat.send).toBeInViewport({ ratio: 0.99 });
      if (zone === "yellow") {
        const insert = chat.composerGroup.getByRole("button", {
          name: "插入云龙原文",
          exact: true,
        });
        await expect(
          insert.getByText(/^插入(?:云龙)?原文$/).filter({ visible: true }),
        ).toBeVisible();
      }
      await expect(picker).toHaveAccessibleName("模型");
      await picker.hover();
      await expect(page.getByRole("tooltip", { name: /^选择模型(?: |$)/ })).toContainText(
        requirementsModelId,
      );
      await chat.composer.hover();
    }
    await page.setViewportSize({ width: 1100, height: 700 });
    await chat.composer.fill(slowPrompt);

    const divider = page.getByRole("separator", { name: "调整讨论区与文档宽度" });
    const dividerBox = (await divider.boundingBox())!;
    const dividerY = dividerBox.y + dividerBox.height / 2;
    const dividerX = dividerBox.x + dividerBox.width / 2;
    const toolbar = chat.composerGroup.locator("[data-composer-toolbar]");
    const moveDivider = async (from: number, to: number) => {
      await page.mouse.move(from, dividerY);
      await page.mouse.down();
      await page.mouse.move(to, dividerY, { steps: 5 });
      await page.mouse.up();
    };
    const fits = (action: Locator) =>
      action.evaluate((button) => {
        const toolbar = button.closest("[data-composer-toolbar]")!;
        const bounds = toolbar.getBoundingClientRect();
        const primary = button.getBoundingClientRect();
        const buttons = [...toolbar.querySelectorAll("button")]
          .map((control) => control.getBoundingClientRect())
          .filter(({ width, height }) => width > 0 && height > 0);
        return (
          Math.abs(primary.right - bounds.right) <= 1 &&
          buttons.every(
            (box, index) =>
              box.left >= bounds.left - 1 &&
              box.right <= bounds.right + 1 &&
              box.top >= bounds.top - 1 &&
              box.bottom <= bounds.bottom + 1 &&
              buttons
                .slice(index + 1)
                .every(
                  (other) =>
                    box.right <= other.left + 1 ||
                    other.right <= box.left + 1 ||
                    box.bottom <= other.top + 1 ||
                    other.bottom <= box.top + 1,
                ),
          )
        );
      });
    const add = chat.composerGroup.getByRole("button", { name: "添加", exact: true });
    const rowGap = async () => (await chat.send.boundingBox())!.y - (await add.boundingBox())!.y;
    const normalWidth = (await toolbar.boundingBox())!.width;
    await moveDivider(dividerX, 260);
    await expect
      .poll(async () => (await toolbar.boundingBox())!.width)
      .toBeLessThan(normalWidth - 50);
    await expect.poll(rowGap).toBeGreaterThan(20);
    await expect.poll(() => fits(chat.send)).toBe(true);
    await expect(picker).toHaveAccessibleName("模型");
    await expect(picker.getByText(requirementsModelId, { exact: true })).toBeHidden();
    await picker.click();
    await expect(models.row("smol")).toContainText(beforeFirstSend);
    await models.close();
    await expect(chat.composer).toHaveText(slowPrompt);
    await chat.send.click();
    await expect(chat.stop).toBeVisible();
    await expect.poll(() => fits(chat.stop)).toBe(true);
    // Wait for actual model output rather than only the optimistic running state.
    const inFlight = chat.timeline.getByText("正在核对需求边界。", { exact: true });
    await expect(inFlight).toBeVisible();
    await picker.click();
    const browse = await models.openRole("default");
    await models.filterProvider(browse, "vidaimock-e2e-alternate");
    await browse.getByRole("searchbox", { name: "搜索模型或供应商", exact: true }).fill(nextModel);
    await expect(
      browse.getByRole("button", { name: `vidaimock-e2e-alternate/${nextModel}`, exact: true }),
    ).toBeEnabled();
    await models.back(browse);
    await expect(models.row("default")).toContainText(requirementsModelId);
    await expect(chat.timeline.getByText(/模型已切换/)).toHaveCount(0);

    await models.choose("default", nextModel);
    const reasoning = await models.openRole("default");
    await highThought(reasoning).click();
    await models.back(reasoning);
    await expect(models.row("default")).toContainText("高");
    for (const [role, model] of liveRoles) await models.choose(role, model);
    await models.close();
    const modelMarker = chat.timeline.getByText(/模型已切换 .*zcode-tools/);
    const thoughtMarker = chat.timeline.getByText(/^思考强度已切换：.+ → 高$/);
    await expect(modelMarker).toHaveCount(1);
    await expect(thoughtMarker).toHaveCount(1);
    await expect(inFlight).toHaveCount(1);
    await expect(chat.stop).toBeVisible();
    await expectSingleModelControl();
    await chat.stop.click();
    await expect(chat.stop).toBeHidden();
    await expect(chat.timeline.getByText("需求边界核对完毕。", { exact: true })).toHaveCount(0);

    const narrow = (await divider.boundingBox())!;
    await chat.composer.fill("调整分栏时保留这条草稿");
    await moveDivider(narrow.x + narrow.width / 2, 690);
    await expect.poll(rowGap).toBeLessThan(6);
    await expect.poll(() => fits(chat.send)).toBe(true);
    await expect(chat.composer).toHaveText("调整分栏时保留这条草稿");
    await chat.composer.fill("");
    await picker.click();
    const same = await models.openRole("default");
    await highThought(same).click();
    await models.back(same);
    await models.close();
    await expect(thoughtMarker).toHaveCount(1);
    await expect(modelMarker).toHaveCount(1);
    const prompt = "Chat E2E controls selected model";
    const reply = chat.timeline.getByText(`Chat controls selected model: ${nextModel}.`, {
      exact: true,
    });
    await chat.composer.fill(prompt);
    await chat.send.click();
    await expect(reply).toHaveCount(1, { timeout: 30_000 });
    await expect(chat.stop).toBeHidden();

    await page.reload();
    await expect(thoughtMarker).toHaveCount(1);
    await expect(modelMarker).toHaveCount(1);
    await expectSingleModelControl();
    await picker.click();
    await expect(models.row("default")).toContainText(nextModel);
    await expect(models.row("default")).toContainText("高");
    for (const [role, model] of liveRoles) await expect(models.row(role)).toContainText(model);
    const explicitThought = await models.openRole("default");
    await defaultThought(explicitThought).click();
    await expect(defaultThought(explicitThought)).toHaveAttribute("aria-pressed", "true");
    await models.back(explicitThought);
    await expect(models.row("default")).toContainText("中");
    await models.close();
    const restoredMarker = chat.timeline.getByText("思考强度已切换：高 → 默认", { exact: true });
    await expect(restoredMarker).toHaveCount(1);

    await page.reload();
    await picker.click();
    await expect(models.row("default")).toContainText(nextModel);
    await expect(models.row("default")).toContainText("中");
    const inheritedThought = await models.openRole("default");
    await expect(defaultThought(inheritedThought)).toHaveAttribute("aria-pressed", "true");
    await expect(
      inheritedThought.getByRole("button", { name: "恢复默认模型", exact: true }),
    ).toBeVisible();
    await models.back(inheritedThought);
    await models.close();
    await chat.composer.fill(prompt);
    await chat.send.click();
    await expect(reply).toHaveCount(2, { timeout: 30_000 });
    await expect(chat.stop).toBeHidden();
    await sessionStatusTrigger(chat.composerGroup).focus();
    const panel = page.locator('[data-slot="hover-card-content"]').filter({
      has: page.getByText("上下文容量", { exact: true }),
    });
    await expect(
      panel.getByText("思考档位", { exact: true }).locator("xpath=following-sibling::*[1]"),
    ).toHaveText("中");
    await page.keyboard.press("Escape");

    await chat.back.click();
    await showAllProjectRequirements(page);
    await openDiscussion(page, agent, imageFor(zone));
    await picker.click();
    await expect(models.row("default")).toContainText(requirementsModelId);
    for (const [role, , inherited] of liveRoles)
      await expect(models.row(role)).toContainText(inherited);
    await models.close();
    await chat.back.click();
    await openDiscussion(page, agent, commandIR);
    await picker.click();
    await expect(models.row("default")).toContainText(nextModel);
    for (const [role, model] of liveRoles) await expect(models.row(role)).toContainText(model);
    // 其余讨论用例复用同一后端和 IR，逐行恢复 OMP 默认模型。
    await models.restore("default", requirementsModelId);
    for (const [role, , inherited] of liveRoles) await models.restore(role, inherited);
    await models.close();
  });

  test(`${zone} ${agent}讨论：OMP 下一条消息建议只填草稿且不跨 IR`, async ({ page }) => {
    const prompt = "Help me plan the desktop release checklist.";
    const suggested = "Draft the staging checklist.";
    const edited = "Draft the staging checklist with rollback steps.";
    await startDiscussionProject(page, zone, project, {
      requirements: zone === "red" ? [commandIR, imageFor(zone)] : undefined,
    });
    const chat = await openDiscussion(page, agent, commandIR);
    const group = chat.composerGroup.getByRole("group", { name: "下一条消息建议" });
    const suggestion = group.getByRole("button", { name: `填入建议：${suggested}` });
    const messages = chat.timeline.locator("[data-v4-user-input-bubble]");
    await expect(group).toBeHidden();
    await chat.composer.fill(prompt);
    await chat.send.click();
    await expect(suggestion).toBeVisible({ timeout: 30_000 });
    await expect(messages.getByText(prompt, { exact: true })).toHaveCount(1);
    await expect(chat.composer).toBeEmpty();

    await chat.composer.fill("保留我写的草稿");
    await expect(group).toBeHidden();
    await expect(chat.composer).toHaveText("保留我写的草稿");
    await chat.composer.press("ControlOrMeta+a");
    await chat.composer.press("Backspace");
    await expect(chat.composer).toBeEmpty();
    await expect(suggestion).toBeVisible();
    await chat.back.click();
    const other = await openDiscussion(page, agent, imageFor(zone));
    await expect(other.composerGroup.getByRole("group", { name: "下一条消息建议" })).toBeHidden();
    await other.back.click();
    await openDiscussion(page, agent, commandIR);

    await expect(suggestion).toBeVisible();
    for (const [width, height] of [
      [1100, 700],
      [1280, 800],
    ] as const) {
      await page.setViewportSize({ width, height });
      await chat.composer.press("Tab");
      await expect(chat.composer).not.toBeFocused();
      await expect(chat.composer).toBeEmpty();
      await expect(suggestion).toBeVisible();
    }
    if (zone === "yellow") await chat.composer.press("ArrowRight");
    else await suggestion.press("Enter");
    await expect(chat.composer).toBeFocused();
    await expect(chat.composer).toHaveText(suggested);
    await expect(group).toBeHidden();
    // 重开或改变窗口大小会重新挂载历史行；核对本条草稿没有成为已发送消息。
    await expect(messages.getByText(prompt, { exact: true })).toHaveCount(1);
    await expect(messages.getByText(suggested, { exact: true })).toHaveCount(0);

    await chat.composer.fill(edited);
    await chat.send.click();
    await expect(messages.getByText(edited, { exact: true })).toHaveCount(1);
    await expect(chat.timeline.getByText("VidaiMock E2E response.", { exact: true })).toHaveCount(
      2,
    );
    await expect(group).toBeHidden();
    await expect(messages.getByText(suggested, { exact: true })).toHaveCount(0);
  });

  test(`${zone} ${agent}讨论：@ 保留原文且不打开提及面板`, async ({ page }) => {
    const publishedRoot = join(e2ePaths(zone).data, "files", "aireq", "projects", projectId);
    const filename = "mention-reference.txt";
    await mkdir(join(publishedRoot, "mention-reference-directory"), { recursive: true });
    await writeFile(join(publishedRoot, filename), "A published workspace file.");

    await startDiscussionProject(page, zone, project, {
      requirements: zone === "red" ? [commandIR] : undefined,
    });
    const { composer, composerGroup, timeline } = await openDiscussion(page, agent, commandIR);
    const panel = composerGroup.locator('[data-trigger="@"]');
    const userMessages = timeline.locator("[data-v4-user-input-bubble]");

    await composer.press("@");
    await expect(panel).toHaveCount(0);
    await expect(composer).toHaveText("@");

    await composer.pressSequentially("mention-ref");
    await expect(panel).toHaveCount(0);
    await expect(composer).toHaveText("@mention-ref");
    // 共享讨论的历史可能刚加载完成，不能把总数变化当作草稿已发送。
    await expect(userMessages.getByText("@mention-ref", { exact: true })).toHaveCount(0);
  });

  test(`${zone} ${agent}讨论：不打开斜杠菜单，仅执行有效技能，拒绝其他斜杠命令并保留草稿`, async ({
    page,
  }) => {
    test.setTimeout(90_000);
    // 只在 OMP 实际执行目录安装 Skill，不能靠区内发布目录的副本让验收通过。
    const skillDir = join(discussionWorkDirectory(zone, project), ".omp", "skills", skillName);
    await mkdir(skillDir, { recursive: true });
    await writeFile(
      join(skillDir, "SKILL.md"),
      `---\nname: ${skillName}\ndescription: Verify native AIReq command activation.\n---\n${skillProof}\n`,
    );
    await startDiscussionProject(page, zone, project, {
      requirements: zone === "red" ? [commandIR] : undefined,
    });
    const { workspace, timeline, composer, composerGroup, send, stop } = await openDiscussion(
      page,
      agent,
      commandIR,
    );
    const title = `讨论命令验证 ${zone}`;
    const unknown = "/e2e-unknown-command";
    const skill = `/skill:${skillName}`;
    const bubble = (text: string) =>
      timeline.locator("[data-v4-user-input-bubble]").getByText(text, { exact: true });
    const unsupported = composerGroup.getByText(/斜杠命令仅支持 \/skill:/);
    const sendText = async (text: string) => {
      await composer.fill(text);
      await send.click();
    };

    const slashPanel = composerGroup.locator('[data-trigger="/"]');
    await composer.pressSequentially("/");
    await expect(slashPanel).toHaveCount(0);
    await expect(composer).toHaveText("/");
    await composer.pressSequentially("ren");
    await expect(slashPanel).toHaveCount(0);
    await expect(composer).toHaveText("/ren");
    for (const rejected of [
      `/rename ${title}`,
      "/session info",
      "/team",
      "/skill:e2e-unknown-skill",
      unknown,
    ]) {
      await sendText(rejected);
      await expect(unsupported).toBeVisible();
      await expect(composer).toHaveText(rejected);
      await expect(bubble(rejected)).toHaveCount(0);
      await expect(stop).toBeHidden();
      if (rejected !== unknown) {
        await composerGroup.getByRole("button", { name: "关闭错误提示", exact: true }).click();
        await expect(unsupported).toBeHidden();
      }
    }
    await expect(
      workspace.getByRole("heading", { name: commandIR.title, exact: true }),
    ).toBeVisible();

    const copyError = composerGroup
      .getByTestId("chat-error-banner")
      .getByRole("button", { name: "复制", exact: true });
    const errorCopied = page.getByRole("status").filter({ hasText: "已复制错误说明" });
    const origin = new URL(page.url()).origin;
    await page.context().grantPermissions([], { origin });
    await copyError.click();
    await expect(page.getByRole("alert").filter({ hasText: /^复制报错信息失败/ })).toBeVisible();
    await expect(errorCopied).toHaveCount(0);
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin });
    await copyError.click();
    await expect(errorCopied).toBeVisible();
    await expect
      .poll(() => page.evaluate(() => navigator.clipboard.readText()))
      .toContain("斜杠命令仅支持 /skill:");

    await composer.fill("");
    await composer.pressSequentially(skill);
    await expect(slashPanel).toHaveCount(0);
    await expect(composer).toHaveText(skill);
    await expect(bubble(skill)).toHaveCount(0);
    const invocation = `${skill} check-acceptance`;
    await sendText(invocation);
    await expect(bubble(invocation)).toHaveCount(1);
    const reply = timeline.getByText("AIReq Skill native proof verified.", { exact: true });
    await expect(reply).toHaveCount(1, { timeout: 30_000 });
    await expect(bubble(invocation)).toHaveCount(1);
    await expect(timeline).not.toContainText(skillProof);
  });

  test(`${zone} ${agent}讨论：设置往返保留文件与手绘 PNG，提交后独立客户端可预览原图`, async ({
    page,
    browser,
  }) => {
    test.setTimeout(90_000);
    const textName = "discussion-record.txt";
    const textBody = `${"x".repeat(100 * 1024)}原文末尾`;
    const textBytes = Buffer.from(`\uFEFF${textBody}`);
    const textChunks: Buffer[] = [];
    const uploaded = new Map<string, string>();
    const released: string[] = [];
    page.on("websocket", (socket) => {
      socket.on("framesent", ({ payload }) => {
        const frame = readRegularRpcFrame(payload);
        if (!frame) return;
        const [type, , , method] = deserialize(frame) as [number, number, string?, string?];
        if (type !== RequestType.Promise) return;
        if (method === "attachmentBeginV4") {
          const [params] = deserialize(frame) as [{ fileName: string; uploadId: string }];
          uploaded.set(params.fileName, params.uploadId);
        } else if (method === "attachmentChunkV4") {
          const [chunk] = deserialize(frame) as [{
            uploadId: string;
            chunkIndex: number;
            dataBase64: string;
          }];
          if (chunk.uploadId === uploaded.get(textName)) {
            textChunks[chunk.chunkIndex] = Buffer.from(chunk.dataBase64, "base64");
          }
        } else if (method === "attachmentAbortV4") {
          const [params] = deserialize(frame) as [{ uploadId: string }];
          released.push(params.uploadId);
        }
      });
    });
    await startDiscussionProject(page, zone, project, {
      requirements: zone === "red" ? [imageFor(zone)] : undefined,
    });
    const chat = await openDiscussion(page, agent, imageFor(zone));
    await expect(
      chat.composerGroup.getByRole("button", { name: "语音输入", exact: true }),
    ).toHaveCount(0);
    const draft = "AIReq E2E PNG attachment";
    const fileName = "discussion-browser.png";
    const pdfName = "discussion-reference.pdf";
    await chat.composer.fill(draft);
    const add = chat.workspace.getByRole("button", { name: "添加", exact: true });
    await add.click();
    await expect(page.getByRole("button", { name: "上传照片", exact: true })).toBeVisible();
    const [chooser] = await Promise.all([
      page.waitForEvent("filechooser"),
      page.getByRole("button", { name: "上传文件", exact: true }).press("Enter"),
    ]);
    await chooser.setFiles([
      { name: fileName, mimeType: "image/png", buffer: png },
      { name: pdfName, mimeType: "application/pdf", buffer: pdf },
      { name: textName, mimeType: "text/plain", buffer: textBytes },
    ]);
    await expect(chat.composerGroup.getByText(pdfName, { exact: true })).toBeVisible();
    await expect(chat.composerGroup.getByRole("button").filter({ hasText: pdfName })).toHaveCount(
      0,
    );
    const draw = chat.composerGroup.getByRole("button", { name: "画图", exact: true });
    await expect(draw).toBeVisible();
    const drawBox = (await draw.boundingBox())!;
    const sendBox = (await chat.send.boundingBox())!;
    const gap = sendBox.x - (drawBox.x + drawBox.width);
    expect(gap).toBeGreaterThanOrEqual(0);
    expect(gap).toBeLessThanOrEqual(12);
    expect(
      Math.abs(drawBox.y + drawBox.height / 2 - (sendBox.y + sendBox.height / 2)),
    ).toBeLessThan(2);
    await draw.click();
    const sketch = page.getByRole("dialog", { name: "Sketch 画图", exact: true });
    const board = sketch.frameLocator('iframe[title="Sketch 画图"]');
    const canvas = board.getByLabel("绘图画布", { exact: true });
    await canvas.hover({ position: { x: 80, y: 80 } });
    await page.mouse.down();
    await canvas.hover({ position: { x: 140, y: 110 } });
    await page.mouse.up();
    await board.getByRole("button", { name: "添加附件", exact: true }).click();
    await expect(sketch).toBeHidden();
    const localImage = chat.composerGroup.getByAltText(fileName, { exact: true });
    const sketchImage = chat.composerGroup.getByAltText(/^sketch-\d+\.png$/);
    const sketchBytes = await imageBytes(sketchImage);
    expect(sketchBytes.slice(0, 8)).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
    const sketchName = (await sketchImage.getAttribute("alt"))!;
    expect(await imageBytes(localImage)).toEqual([...png]);

    await page.getByRole("button", { name: "设置", exact: true }).click();
    await page.getByRole("button", { name: "返回工作区", exact: true }).click();
    await expect(chat.composer).toHaveText(draft);
    await expect(localImage).toBeVisible();
    await expect(sketchImage).toBeVisible();

    // 普通 .txt 只显示文件名，只有长粘贴文本提供正文预览。分开验证上传原字节和对端全文。
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"], {
      origin: e2eWebOrigin(zone),
    });
    await page.bringToFront();
    await page.evaluate((text) => navigator.clipboard.writeText(text), textBody);
    await chat.composer.press("ControlOrMeta+v");
    await expect(chat.composerGroup.getByText("粘贴文本 · 1 行", { exact: true })).toBeVisible();
    await expect(chat.composer).toHaveText(draft);

    const peer = await browser.newContext({ locale: "zh-CN" });
    try {
      const otherPage = await peer.newPage();
      const {
        reconnected,
        resubscribed,
        arm,
        faultedRequest,
        retriedRequests,
        oldRefs,
        oldSessionId,
      } = await disconnectOneAttachmentRead(otherPage);
      await otherPage.goto(e2eWebOrigin(zone));
      await signIn(otherPage, reader);
      await openProject(otherPage, project);
      const other = await openDiscussion(otherPage, agent, imageFor(zone));
      // 正式消息的附件和正文气泡是同一消息行里的兄弟节点，预览需从消息行查找。
      const submitted = other.timeline.locator("[data-row-id]").filter({
        has: otherPage.locator("[data-v4-user-input-bubble]").getByText(draft, { exact: true }),
      });
      await expect(other.composer).toBeEmpty();
      await expect(submitted).toHaveCount(0);
      await expect(other.workspace.getByAltText(sketchName, { exact: true })).toHaveCount(0);

      await chat.send.click();
      await expect(submitted).toHaveCount(1);
      await expect(submitted.getByText(pdfName, { exact: true })).toBeVisible();
      await expect(submitted.getByText(textName, { exact: true })).toBeVisible();
      expect(Buffer.concat(textChunks)).toEqual(textBytes);
      const pasted = submitted.getByRole("button", { name: "打开文本附件", exact: true });
      await expect(pasted).toHaveText(/^pasted-text-\d{8}-\d{6}\.txt$/);
      const pastedName = await pasted.innerText();
      for (const name of [fileName, pdfName, textName, sketchName, pastedName]) {
        await expect.poll(() => released.includes(uploaded.get(name)!)).toBe(true);
      }
      await pasted.click();
      const textPreview = otherPage.getByRole("dialog", { name: pastedName, exact: true });
      const previewBody = textPreview.locator("[data-text-attachment-preview]");
      await expect(previewBody).toBeVisible();
      expect(await previewBody.textContent()).toBe(textBody);
      await otherPage.keyboard.press("Escape");
      await expect(textPreview).toBeHidden();
      await expect(submitted.getByRole("button").filter({ hasText: pdfName })).toHaveCount(0);
      await expect(
        other.timeline.getByText("AIReq PNG attachment received.", { exact: true }),
      ).toBeVisible({ timeout: 30_000 });
      await expect(chat.composer).toBeEmpty();
      await expect(localImage).toHaveCount(0);
      await expect(sketchImage).toHaveCount(0);
      for (const [name, bytes] of [
        [fileName, [...png]],
        [sketchName, sketchBytes],
      ] as const) {
        await submitted
          .getByRole("button", { name: "打开图片预览", exact: true })
          .filter({ has: otherPage.getByAltText(name, { exact: true }) })
          .click();
        const preview = otherPage.getByRole("dialog", { name, exact: true });
        expect(await imageBytes(preview.getByRole("img", { name, exact: true }))).toEqual(bytes);
        await otherPage.keyboard.press("Escape");
        await expect(preview).toBeHidden();
      }

      // 有真实接收方时保存标注只增加草稿附件，不发送消息。
      await chat.timeline
        .getByRole("button", { name: "打开图片预览", exact: true })
        .filter({ has: page.getByAltText(sketchName, { exact: true }) })
        .click();
      const editPreview = page.getByRole("dialog", { name: sketchName, exact: true });
      const editImage = editPreview.getByRole("img", { name: sketchName, exact: true });
      await editPreview.getByRole("button", { name: "圈画", exact: true }).click();
      await editPreview.getByRole("button", { name: "矩形", exact: true }).click();
      const box = (await editImage.boundingBox())!;
      await page.mouse.move(box.x + box.width * 0.3, box.y + box.height * 0.3);
      await page.mouse.down();
      await page.mouse.move(box.x + box.width * 0.7, box.y + box.height * 0.7);
      await page.mouse.up();
      const addMarked = editPreview.getByRole("button", { name: "添加到聊天", exact: true });
      await expect(addMarked).toBeVisible();
      await addMarked.click();
      await expect(editPreview).toBeHidden();
      const editedName = sketchName.replace(/\.png$/, "-edited.png");
      const editedImage = chat.composerGroup.getByAltText(editedName, { exact: true });
      const editedBytes = await imageBytes(editedImage);
      expect(editedBytes.slice(0, 8)).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
      expect(editedBytes).not.toEqual(sketchBytes);
      await expect(other.timeline.getByAltText(editedName, { exact: true })).toHaveCount(0);
      const editedChip = chat.composerGroup
        .locator("[data-composer-attachment-kind]")
        .filter({ has: page.getByAltText(editedName, { exact: true }) });
      await expect(editedChip).toHaveAttribute("data-upload-status", "ready");
      await editedChip.getByRole("button", { name: "移除附件", exact: true }).click();
      await expect(editedImage).toHaveCount(0);
      await expect.poll(() => released.includes(uploaded.get(editedName)!)).toBe(true);

      // 让另一成员在旧轮原图上圈画，再经历换轮、真实断线与 reader 更换。
      await submitted
        .getByRole("button", { name: "打开图片预览", exact: true })
        .filter({ has: otherPage.getByAltText(sketchName, { exact: true }) })
        .click();
      const drawing = otherPage.getByRole("dialog", { name: sketchName, exact: true });
      const source = drawing.getByRole("img", { name: sketchName, exact: true });
      await drawing.getByRole("button", { name: "圈画", exact: true }).click();
      await drawing.getByRole("button", { name: "矩形", exact: true }).click();
      const bounds = (await source.boundingBox())!;
      await otherPage.mouse.move(bounds.x + bounds.width * 0.2, bounds.y + bounds.height * 0.2);
      await otherPage.mouse.down();
      await otherPage.mouse.move(bounds.x + bounds.width * 0.8, bounds.y + bounds.height * 0.8);
      await otherPage.mouse.up();

      // 单附件真实断链：只让目标 ref 的读取失败，正常重连后必须显式点击同一引用才重试。
      arm();
      const retryName = "retry-browser.png";
      const retryPrompt = "AIReq E2E PNG retry proof";
      await chat.workspace.getByRole("button", { name: "添加", exact: true }).click();
      const [retryChooser] = await Promise.all([
        page.waitForEvent("filechooser"),
        page.getByRole("button", { name: "上传文件", exact: true }).press("Enter"),
      ]);
      await retryChooser.setFiles({ name: retryName, mimeType: "image/png", buffer: png });
      await chat.composer.fill(retryPrompt);
      await chat.send.click();
      const retryRow = other.timeline.locator("[data-row-id]").filter({
        has: otherPage
          .locator("[data-v4-user-input-bubble]")
          .getByText(retryPrompt, { exact: true }),
      });
      await expect(retryRow).toHaveCount(1);
      await reconnected;
      // 新 socket 还不等于应用会话恢复；等同一会话的真实 resubscribe ACK。
      await resubscribed;
      expect(await imageBytes(source)).toEqual(sketchBytes);
      await drawing.getByRole("button", { name: "关闭", exact: true }).click();
      const leave = otherPage.getByRole("alertdialog", { name: "标注尚未保存" });
      await leave.getByRole("button", { name: "放弃修改", exact: true }).click();
      await expect(drawing).toBeHidden();
      await expect(other.composerGroup.getByAltText(editedName, { exact: true })).toHaveCount(0);
      const fault = faultedRequest();
      expect(fault?.ref).toBeTruthy();
      expect(fault?.sessionId).toBe(oldSessionId());
      expect(oldRefs().has(fault!.ref!)).toBe(false);
      const sameTarget = (request: { sessionId?: string; ref?: string }) =>
        request.ref === fault!.ref && request.sessionId === fault!.sessionId;
      const unavailable = retryRow.locator(
        '[title="这张图片已无法预览。"][role="button"][aria-label="打开图片预览"]',
      );
      await expect(unavailable).toHaveCount(1);
      await expect(unavailable).toBeVisible();
      expect(retriedRequests.filter(sameTarget)).toHaveLength(0);
      await unavailable.click();
      await expect.poll(() => retriedRequests.some(sameTarget)).toBe(true);
      const preview = otherPage.getByRole("dialog", { name: retryName, exact: true });
      expect(await imageBytes(preview.getByRole("img", { name: retryName, exact: true }))).toEqual([
        ...png,
      ]);
      await otherPage.keyboard.press("Escape");
      await expect(unavailable).toHaveCount(0);
    } finally {
      await peer.close();
    }
  });

  test(`${zone} ${agent}讨论：无相机时不以图片选择器冒充拍照`, async ({ page }) => {
    await startDiscussionProject(page, zone, project, {
      requirements: zone === "red" ? [commandIR] : undefined,
    });
    const chat = await openDiscussion(page, agent, commandIR);
    await chat.workspace.getByRole("button", { name: "添加", exact: true }).click();
    await expect(page.getByRole("button", { name: "拍照", exact: true })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "上传照片", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "上传文件", exact: true })).toBeVisible();
    const [chooser] = await Promise.all([
      page.waitForEvent("filechooser"),
      page.getByRole("button", { name: "上传照片", exact: true }).press("Enter"),
    ]);
    await chooser.setFiles({ name: "no-camera.png", mimeType: "image/png", buffer: png });
    await expect(chat.composerGroup.getByAltText("no-camera.png", { exact: true })).toBeVisible();
  });

  if (zone === "yellow") {
    test("黄区讨论：原图复制与浏览器下载不含未导出的标注", async ({ page }) => {
      test.setTimeout(90_000);
      await startDiscussionProject(page, zone, project);
      const chat = await openDiscussion(page, agent, imageFor(zone));
      const fileName = "original-without-annotation.png";
      await chat.workspace.getByRole("button", { name: "添加", exact: true }).click();
      const [chooser] = await Promise.all([
        page.waitForEvent("filechooser"),
        page.getByRole("button", { name: "上传文件", exact: true }).press("Enter"),
      ]);
      await chooser.setFiles({ name: fileName, mimeType: "image/png", buffer: largePng });
      await chat.composer.fill("原图下载核对");
      await chat.send.click();
      const row = chat.timeline.locator("[data-row-id]").filter({
        has: page.locator("[data-v4-user-input-bubble]").getByText("原图下载核对", { exact: true }),
      });
      await row.getByRole("button", { name: "打开图片预览", exact: true }).click();
      const preview = page.getByRole("dialog", { name: fileName, exact: true });
      const image = preview.getByRole("img", { name: fileName, exact: true });
      await expect(image).toBeVisible();
      await preview.getByRole("button", { name: "圈画", exact: true }).click();
      await preview.getByRole("button", { name: "矩形", exact: true }).click();
      const box = (await image.boundingBox())!;
      await page.mouse.move(box.x + box.width * 0.3, box.y + box.height * 0.3);
      await page.mouse.down();
      await page.mouse.move(box.x + box.width * 0.7, box.y + box.height * 0.7);
      await page.mouse.up();

      // 标注只停在画布，原图下载仍是原始字节；浏览器下载事件只证明已交给浏览器。
      const [download] = await Promise.all([
        page.waitForEvent("download"),
        preview.getByRole("button", { name: "下载图片", exact: true }).click(),
      ]);
      expect(download.suggestedFilename()).toBe(fileName);
      expect([...(await readFile(await download.path()))]).toEqual([...largePng]);

      await page.context().grantPermissions(["clipboard-read", "clipboard-write"], {
        origin: e2eWebOrigin(zone),
      });
      await preview.getByRole("button", { name: "图片操作", exact: true }).click();
      await page.getByRole("menuitem", { name: "复制图片", exact: true }).click();
      await expect(page.getByText("图片已复制", { exact: true })).toBeVisible();
      // 标注画布与原图同尺寸，复制若误走带标注的合成图，尺寸断言照样通过；
      // 这里逐像素比对原始 PNG（下载路径已有字节相等断言），才能证明复制的是未标注原图。
      const copied = await page.evaluate(
        async (reference) => {
          const pixels = async (source: string) => {
            const image = new Image();
            image.src = source;
            await image.decode();
            const canvas = document.createElement("canvas");
            canvas.width = image.naturalWidth;
            canvas.height = image.naturalHeight;
            const context = canvas.getContext("2d")!;
            context.drawImage(image, 0, 0);
            return {
              width: canvas.width,
              height: canvas.height,
              data: context.getImageData(0, 0, canvas.width, canvas.height).data,
            };
          };
          const entries = await navigator.clipboard.read();
          const item = entries.find((entry) => entry.types.includes("image/png"));
          if (!item) return null;
          const actual = await pixels(URL.createObjectURL(await item.getType("image/png")));
          const original = await pixels(reference);
          const same =
            actual.width === original.width &&
            actual.height === original.height &&
            actual.data.every((value, index) => value === original.data[index]);
          return { width: actual.width, height: actual.height, same };
        },
        `data:image/png;base64,${largePng.toString("base64")}`,
      );
      expect(copied).toEqual({ width: 64, height: 64, same: true });
    });
  }
}
