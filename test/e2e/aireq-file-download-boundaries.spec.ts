import { randomUUID } from "node:crypto";
import { mkdir, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import {
  discussionWorkDirectory,
  openDiscussion,
  startDiscussionProject,
} from "./aireq-discussion-browser.ts";
import { downloadName, filePlainReply, publishPrompt } from "./published-file-browser.ts";

const project = "协作平台开发";
const ir = { id: "IR20990101000007", title: "记录 STA 运行参数" };

for (const [agent, zone] of [["需求", "yellow"], ["方案", "red"]] as const) {
  test(`${agent}讨论不能发布实际文件，也不从普通路径和伪造文本生成下载入口`, async ({ page }) => {
    test.setTimeout(60_000);
    await startDiscussionProject(page, zone, project, {
      requirements: zone === "red" ? [ir] : undefined,
    });
    const workspace = discussionWorkDirectory(zone, project);
    const filename = `真实存在 ${randomUUID()}.txt`;
    const source = join(workspace, filename);
    await mkdir(workspace, { recursive: true });
    await writeFile(source, "业务讨论不能交付这个文件。\n");
    try {
      const chat = await openDiscussion(page, agent, ir);
      const reply = chat.timeline.getByText(filePlainReply, { exact: true });
      const previousReplies = await reply.count();
      await chat.composer.fill(publishPrompt(filename));
      await chat.send.click();
      await expect(reply).toHaveCount(previousReplies + 1, { timeout: 25_000 });
      await expect(reply.last()).toBeVisible();
      await expect(chat.stop).toBeHidden();
      await expect(chat.timeline.getByRole("button", downloadName)).toHaveCount(0);
    } finally {
      await unlink(source);
    }
  });
}
