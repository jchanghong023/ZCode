import { mkdir, mkdtemp, readFile, realpath, utimes, writeFile } from "node:fs/promises";
import { basename, join, toNamespacedPath } from "node:path";
import { expect, test } from "@playwright/test";
import { activate, chooseWorkspace, openRecent } from "./chat-browser.ts";
import { readNativeJournals } from "./chat-native-terminal.ts";
import { e2ePaths } from "./runtime.ts";

test("个人技能命令交付附件内容，重开原生日志仍可查看 Markdown", async ({ page, isMobile }) => {
  const { workspace, agentSessions } = e2ePaths("chat");
  const directoryPrefix = "chat-skill-attachment-";
  const directory = await realpath(await mkdtemp(join(workspace, directoryPrefix)));
  const name = "attachment-proof";
  const skill = join(directory, ".omp", "skills", name);
  await mkdir(skill, { recursive: true });
  await writeFile(
    join(skill, "SKILL.md"),
    `---\nname: ${name}\ndescription: Check attached context.\n---\nRead the attached context.\n`,
  );

  const main = page.getByRole("main");
  const composer = main.getByRole("textbox", { name: "消息内容", exact: true });
  const send = main.getByRole("button", { name: "发送消息", exact: true });
  const stop = main.getByRole("button", { name: "停止当前任务", exact: true });
  const timeline = main.getByTestId("v4-timeline");
  // 桌面和触控共享个人历史，用本次项目后缀区分首发，避免重开时匹配另一设备的会话。
  const initial = `附件技能核验 ${basename(directory).slice(directoryPrefix.length)}`;
  const command = `/skill:${name} check the notes`;
  const markdown = "# SDK attachment evidence\n\nRead the entire original.\n";
  await page.goto("/");
  await chooseWorkspace(page, isMobile, directory);
  await composer.fill(initial);
  await activate(send, isMobile);
  await expect(timeline.getByText("VidaiMock E2E response.", { exact: true })).toBeVisible();
  await expect(stop).toBeHidden();

  await activate(main.getByRole("button", { name: "添加", exact: true }), isMobile);
  const [chooser] = await Promise.all([
    page.waitForEvent("filechooser"),
    activate(page.getByRole("button", { name: "上传文件", exact: true }), isMobile),
  ]);
  await chooser.setFiles({
    name: "notes.md",
    mimeType: "text/markdown",
    buffer: Buffer.from(markdown),
  });
  await composer.fill(command);
  await activate(send, isMobile);
  await expect(timeline.getByText(command, { exact: true })).toBeVisible();
  await expect(stop).toBeHidden();

  const [journal] = await readNativeJournals(agentSessions, [directory]);
  if (!journal) throw new Error("没有找到会话的原生日志。");
  const file = toNamespacedPath(journal.file);
  // 直接核对 SDK 写入的消息，避免把仅由 Web 投影保存的附件误认为已交付。
  await expect
    .poll(async () => {
      const entry = (await readFile(file, "utf8"))
        .trimEnd()
        .split("\n")
        .map((line) => JSON.parse(line) as { type: string; customType?: string; content?: string })
        .find((item) => item.type === "custom_message" && item.customType === "skill-prompt");
      return entry?.content;
    })
    .toContain("SDK attachment evidence");

  // 改动文件更新时间迫使服务重建投影；快照仍应按原生消息身份找回附件引用。
  const now = new Date();
  await utimes(file, now, now);
  await page.reload();
  await openRecent(page, isMobile);
  const recent = page.getByRole("navigation", { name: "最近会话", exact: true });
  await activate(recent.getByRole("button", { name: initial, exact: true }), isMobile);
  await expect(timeline.getByText(command, { exact: true })).toBeVisible();
  const openMarkdown = timeline
    .getByRole("button", { name: "打开文本附件", exact: true })
    .filter({ hasText: "notes.md" });
  await activate(openMarkdown, isMobile);
  await expect(page.getByRole("dialog", { name: "notes.md", exact: true }).locator("pre")).toHaveText(
    markdown,
  );
});
