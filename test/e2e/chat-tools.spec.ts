import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test, type Locator } from "@playwright/test";
import {
  activate,
  chooseWorkspace,
  openRecent,
  revealByTouch,
  selectModel,
} from "./chat-browser.ts";
import { loadNativeTerminal, readNativeJournals } from "./chat-native-terminal.ts";
import { e2ePaths } from "./runtime.ts";

const model = "zcode-tools";
const userMessage = "E2E read with parent tool.";
const reasoning = "I will read the fixture before writing the tool proof.";

test("Chat 首发无法读取技能目录时保留原稿，目录恢复后可用原模型发送", async ({
  page,
  isMobile,
}) => {
  test.setTimeout(60_000);
  const workspace = await realpath(
    await mkdtemp(join(e2ePaths("yellow").workspace, "skills-error-")),
  );
  const unreadableConfig = join(workspace, ".omp", "config.yml");
  try {
    await page.goto("/chat");
    await chooseWorkspace(page, isMobile, workspace);
    await selectModel(page, isMobile, model);
    // 四行选择器也读取项目配置；在选好模型后破坏目录，才能单独验证首发的技能读取失败。
    await expect(page.getByRole("button", { name: "模型", exact: true })).toContainText(model);
    await mkdir(unreadableConfig, { recursive: true });

    const chat = page.getByRole("main");
    const composer = chat.getByRole("textbox", { name: "消息内容", exact: true });
    const send = chat.getByRole("button", { name: "发送消息", exact: true });
    const prompt = "Chat E2E controls selected model";
    await composer.fill(prompt);
    await activate(send, isMobile);

    await expect(chat.getByRole("alert")).toContainText("无法读取 OMP 技能目录，请稍后重试。");
    await expect(chat.getByRole("heading", { name: "新会话", exact: true })).toBeVisible();
    await expect(composer).toHaveText(prompt);

    await rm(unreadableConfig, { recursive: true });
    await activate(send, isMobile);
    await expect(
      chat.getByTestId("v4-timeline").getByText(`Chat controls selected model: ${model}.`, {
        exact: true,
      }),
    ).toBeVisible({ timeout: 30_000 });
  } finally {
    await rm(unreadableConfig, { recursive: true, force: true });
  }
});

test("Chat Write/Edit 差异只读无撤销，Bash 输出及差异重开后仍可查看", async ({
  page,
  isMobile,
}) => {
  test.setTimeout(60_000);
  const { workspace: root, home, configRoot, agentSessions } = e2ePaths("yellow");
  const workspace = await realpath(await mkdtemp(join(root, "tools-")));
  const readToken = `E2E_PARENT_TOOL_PROOF_${randomBytes(16).toString("hex")}`;
  await writeFile(join(workspace, "parent-tool.txt"), readToken);
  await mkdir(join(workspace, "parent-directory"));
  await writeFile(join(workspace, "parent-directory", "child.txt"), "Directory read fixture.");
  const assistantMessage = `VidaiMock E2E tool finished. ${readToken}`;
  await page.goto("/chat");

  const chat = page.getByRole("main");
  const composer = chat.getByRole("textbox", { name: "消息内容", exact: true });
  const modelPicker = chat.getByRole("button", { name: "模型", exact: true });
  const send = chat.getByRole("button", { name: "发送消息", exact: true });
  const stop = chat.getByRole("button", { name: "停止当前任务", exact: true });
  const timeline = chat.getByTestId("v4-timeline");

  await expect(chat.getByRole("heading", { name: "新会话", exact: true })).toBeVisible();
  await chooseWorkspace(page, isMobile, workspace);
  await selectModel(page, isMobile, model);
  await expect(modelPicker).toContainText(model);

  await composer.fill(userMessage);
  await activate(send, isMobile);
  await expect(timeline.getByText(userMessage, { exact: true })).toBeVisible();
  // The assistant must echo the run-specific token that was never included in the prompt.
  await expect(timeline.getByText(assistantMessage, { exact: true })).toBeVisible({
    timeout: 30_000,
  });
  await expect(stop).toBeHidden();
  await expect(modelPicker).toBeEnabled();
  await expect(chat.getByRole("group", { name: "代理对话", exact: true })).toHaveCount(0);
  expect(await readFile(join(workspace, "parent-tool.txt"), "utf8")).toBe("");
  expect((await readFile(join(workspace, "parent-tools-output.txt"), "utf8")).trim()).toBe(
    "E2E_PARENT_TOOLS_EDITED_OUTPUT",
  );

  const toolTurn = timeline.locator("[data-v4-turn-unit]").filter({
    has: page.getByText(userMessage, { exact: true }),
  });
  const history = toolTurn.getByRole("button", { name: /^工作过程(?: · .+)?$/ });
  if (isMobile) await revealByTouch(timeline, history);
  await activate(history, isMobile, 48);
  await expect(history).toHaveAttribute("aria-expanded", "true");
  if (isMobile) {
    await revealByTouch(timeline, history);
    await activate(history, true, 48);
    await expect(history).toHaveAttribute("aria-expanded", "false");
    await revealByTouch(timeline, history);
    await activate(history, true, 48);
    await expect(history).toHaveAttribute("aria-expanded", "true");
  }
  const readSummary = toolTurn.getByRole("button", { name: /^已查阅 \d+ 项，已修改/ });
  await expect(readSummary).not.toHaveAccessibleName(/路径未知/);
  if (isMobile) await revealByTouch(timeline, readSummary);
  await activate(readSummary, isMobile);
  const thinking = timeline.getByRole("button", { name: /^思考 持续了/ });
  await thinking.click();
  await expect(timeline.getByText(reasoning, { exact: true })).toBeVisible();
  const read = timeline.getByTestId("chat-tool-call-block-e2e-parent-read");
  const readDirectory = timeline.getByTestId("chat-tool-call-block-e2e-parent-read-directory");
  const write = timeline.getByTestId("chat-tool-call-block-e2e-parent-write");
  const edit = timeline.getByTestId("chat-tool-call-block-e2e-parent-edit");
  // Compact conversation layouts hide the kind labels, not the native records.
  if (!isMobile) {
    await expect(read.getByText("已读取", { exact: true })).toBeVisible();
    await expect(write.getByText("已写入", { exact: true })).toBeVisible();
  }
  async function expectFilePaths() {
    await expect(read.getByText("parent-tool.txt", { exact: true })).toBeVisible();
    await expect(readDirectory.getByText("parent-directory", { exact: true })).toBeVisible();
    // 文件夹图标必须与普通文本文件不同；实时及重开后的 Read 都来自这次原生目录读取。
    const fileIcon = await read.locator("img").getAttribute("src");
    await expect(readDirectory.locator("img")).not.toHaveAttribute("src", fileIcon!);
    await expect(write.getByText("parent-tools-output.txt", { exact: true })).toBeVisible();
    await expect(edit.getByText("parent-tool.txt", { exact: true })).toBeVisible();
    await expect(edit.getByText("parent-tools-output.txt", { exact: true })).toBeVisible();
    const toolToggle = /^(?:展开|收起)工具详情$/;
    await expandControl(write.getByRole("button", { name: toolToggle }));
    await expect(write.locator("[data-inline-diff-preview]")).toContainText(
      "E2E_PARENT_TOOLS_WROTE",
    );
    await expandControl(edit.getByRole("button", { name: toolToggle }).first());
    for (const [path, text, other] of [
      ["parent-tool.txt", readToken, "E2E_PARENT_TOOLS_EDITED_OUTPUT"],
      ["parent-tools-output.txt", "E2E_PARENT_TOOLS_EDITED_OUTPUT", readToken],
    ] as const) {
      const toggle = edit.getByRole("button", { name: toolToggle }).filter({ hasText: path });
      if (path === "parent-tool.txt") {
        await expect(toggle.getByText("-1", { exact: true })).toBeVisible();
      }
      await expandControl(toggle);
      const detail = edit.locator(`[id="${await toggle.getAttribute("aria-controls")}"]`);
      const inlineDiff = detail.locator("[data-inline-diff-preview]");
      await expect(inlineDiff).toContainText(text);
      await expect(detail).not.toContainText(other);
      // 同一处改动在旧/新文件里都是第 1 行：删除行标原文件 1，新增行标修改后文件 1。
      // 按预览序号递增会把新增行错标成 2，这里同时约束两侧坐标。
      const removed = inlineDiff.locator('[data-diff-line-kind="removed"]');
      await expect(removed).toHaveCount(1);
      await expect(removed).toHaveAttribute("data-diff-old-line", "1");
      await expect(removed).not.toHaveAttribute("data-diff-new-line", /.+/);
      await expect(removed.locator("[data-diff-line-gutter]")).toHaveText("1");
      if (path === "parent-tools-output.txt") {
        const added = inlineDiff.locator('[data-diff-line-kind="added"]');
        await expect(added).toHaveCount(1);
        await expect(added).toHaveAttribute("data-diff-new-line", "1");
        await expect(added).not.toHaveAttribute("data-diff-old-line", /.+/);
        await expect(added.locator("[data-diff-line-gutter]")).toHaveText("1");
      } else {
        await expect(inlineDiff.locator('[data-diff-line-kind="added"]')).toHaveCount(0);
      }
    }
    const summary = toolTurn.getByTestId("chat-tool-file-summary");
    await expect(summary.getByText("2 个文件已更改")).toBeVisible();
    await expandControl(summary.getByRole("button", { name: /^(?:展开|收起)已更改文件$/ }));
    await expect(summary.getByText("parent-tool.txt", { exact: true })).toBeVisible();
    await expect(summary.getByText("parent-tools-output.txt", { exact: true })).toBeVisible();
    await expect(summary.getByRole("button", { name: "撤销", exact: true })).toHaveCount(0);
    const review = summary
      .locator("[title]")
      .filter({ hasText: "parent-tools-output.txt" })
      .getByRole("button", { name: "审查", exact: true });
    if (isMobile) await expandControl(review);
    else await review.press("Enter");
    const reviewDiff = summary.locator("[data-inline-diff-preview]");
    await expect(reviewDiff).toContainText("E2E_PARENT_TOOLS_EDITED_OUTPUT");
    await expect(reviewDiff.locator('[data-diff-line-kind="removed"]')).toHaveAttribute(
      "data-diff-old-line",
      "1",
    );
    await expect(reviewDiff.locator('[data-diff-line-kind="added"]')).toHaveAttribute(
      "data-diff-new-line",
      "1",
    );
    if (!isMobile) {
      await review.press("Space");
      await expect(reviewDiff).toHaveCount(0);
    }
  }
  await expectFilePaths();

  const bashPrompt = "E2E show Bash outputs.";
  const stdoutLines = Array.from({ length: 12 }, (_, index) => `stdout ${index + 1}: ${readToken}`);
  const stderr = `stderr: ${readToken}`;
  await Promise.all([
    writeFile(join(workspace, "bash-stdout.txt"), stdoutLines.join("\n") + "\n"),
    writeFile(join(workspace, "bash-stderr.txt"), stderr + "\n"),
  ]);
  await composer.fill(bashPrompt);
  await activate(send, isMobile);
  const bashTurn = timeline.locator("[data-v4-turn-unit]").filter({
    has: page.getByText(bashPrompt, { exact: true }),
  });
  await expect(bashTurn.getByText("Both Bash commands returned.", { exact: true })).toBeVisible();
  await expect(stop).toBeHidden();
  await expect(modelPicker).toBeEnabled();
  const bashHistory = bashTurn.getByRole("button", { name: /^工作过程(?: · .+)?$/ });
  async function expandControl(control: Locator) {
    if ((await control.getAttribute("aria-expanded", { timeout: 5_000 })) === "true") return;
    if (isMobile) {
      // 把工具标题移到视口中部，避开底部输入栏和回到底部的浮动按钮。
      await control.evaluate((element) => element.scrollIntoView({ block: "center" }));
      await control.tap();
    } else {
      await control.click();
    }
    await expect(control).toHaveAttribute("aria-expanded", "true");
  }
  async function expectBashOutput() {
    await expandControl(bashHistory);
    await expandControl(bashTurn.getByRole("button", { name: /已执行 2 命令/ }));
    for (const [id, command, expected] of [
      ["e2e-parent-bash-failed", "cat bash-stderr.txt >&2; exit 7", stderr],
      ["e2e-parent-bash", "cat bash-stdout.txt", stdoutLines.join("\n")],
    ] as const) {
      const row = bashTurn.getByTestId(`chat-tool-call-block-${id}`);
      if (id === "e2e-parent-bash-failed") {
        const reason = row.getByRole("button", { name: "查看失败原因" });
        await expandControl(reason);
        await expect(row.getByText("OMP 工具执行失败。", { exact: true })).toBeVisible();
        await expect(row).toContainText("继续前先核对本次操作");
      }
      await expandControl(row.getByRole("button", { name: /^(?:展开|收起)工具详情$/ }));
      const detail = row.getByTestId("execute-detail");
      await expect(detail.getByText(command, { exact: true })).toBeVisible();
      const output = detail.getByTestId("bash-result-output");
      await expect(output).toBeVisible();
      await expect(output).toContainText(expected);
      if (id === "e2e-parent-bash") {
        const scroll = detail.getByTestId("bash-output-scroll");
        await scroll.focus();
        await scroll.press("Home");
        await expect(scroll).toHaveAttribute("data-scroll-mask", "bottom");
        const bottomFade = await scroll.evaluate((element) => getComputedStyle(element).maskImage);
        expect(bottomFade).toContain("linear-gradient");
        await scroll.press("End");
        await expect.poll(() => scroll.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
        await expect(scroll).toHaveAttribute("data-scroll-mask", "top");
        await expect(scroll).toHaveCSS("mask-image", /linear-gradient/);
        await expect(scroll).not.toHaveCSS("mask-image", bottomFade);
      }
    }
  }
  await expectBashOutput();

  // 用真实 TUI 改写同一原生日志，避免刷新只读取原来的 Web 投影。
  const [journal] = await readNativeJournals(agentSessions, [workspace]);
  expect(journal).toBeDefined();
  const { start: startTui } = await loadNativeTerminal();
  const followUp = "Confirm the saved tool transcript.";
  const terminal = startTui({
    cwd: workspace,
    home,
    configRoot,
    sessionId: journal!.id,
    prompt: followUp,
  });
  try {
    await terminal.expectOutput("VidaiMock E2E response.");
    await terminal.quit();
  } finally {
    await terminal.dispose();
  }

  await page.reload();
  await openRecent(page, isMobile);
  const project = page
    .getByRole("navigation", { name: "最近会话" })
    .locator("section")
    .filter({
      has: page.getByRole("heading", { level: 3, name: workspace, exact: true }),
    });
  await activate(project.getByRole("button", { name: userMessage, exact: true }), isMobile);
  await expect(timeline.getByText(followUp, { exact: true })).toBeVisible();
  await expect(timeline.getByText(assistantMessage, { exact: true })).toBeVisible();
  if ((await history.getAttribute("aria-expanded")) !== "true") {
    if (isMobile) await revealByTouch(timeline, history);
    await activate(history, isMobile);
  }
  if ((await readSummary.getAttribute("aria-expanded")) !== "true") {
    if (isMobile) await revealByTouch(timeline, readSummary);
    await activate(readSummary, isMobile);
  }
  await expect(readSummary).not.toHaveAccessibleName(/路径未知/);
  // TUI 日志可能没有计时，但重开仍须能读到同一轮保存的思考正文。
  await expandControl(toolTurn.getByRole("button", { name: /^思考(?: 持续了.*)?$/ }));
  await expect(toolTurn.getByText(reasoning, { exact: true })).toBeVisible();
  await expectFilePaths();
  await expectBashOutput();
});
