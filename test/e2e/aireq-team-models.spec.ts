import { fileURLToPath } from "node:url";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { AIREQ_ROLE_ADMINISTRATOR } from "@zcode/services/aireq";
import { withManagedStSessionHost } from "../st/launcher/backend.ts";
import {
  discussionModels,
  openDiscussion,
  openProject,
  signIn,
  yellowEmployee,
} from "./aireq-discussion-browser.ts";

const sdkFixture = fileURLToPath(new URL("../st/free-discussion-sdk.ts", import.meta.url));
const rivalAdmin = "s00000003";
const project = "工作台开发";
const ir = { id: "IR20990101000009", title: "LVS 差异归类" };
const exact = (name: string) => ({ name, exact: true });

async function openAISettings(page: Page) {
  await page.getByRole("button", exact("设置")).click();
  const settings = page.getByTestId("aireq-settings");
  await settings.getByRole("button", exact("AI 配置")).click();
  return settings;
}

async function openTeamModels(page: Page) {
  const settings = await openAISettings(page);
  await settings.getByRole("button", exact("团队模型")).click();
  await expect(settings.getByRole("combobox", exact("审查默认模型"))).toBeEnabled();
  return settings;
}

async function saveTeamSettings(settings: Locator) {
  await settings.getByRole("button", exact("保存团队配置")).click();
  await expect(settings.getByRole("status")).toHaveText("已保存团队模型设置。");
}

test("管理员团队模型保存、冲突重读和恢复不会覆盖普通成员的会话选择", async ({ page, browser }) => {
  test.setTimeout(90_000);
  // An independent Vite/AIReq pair: changes must never affect a parallel scenario's OMP profile.
  await withManagedStSessionHost("yellow", sdkFixture, async ({ restart, workspace }) => {
    const { origin } = await restart({ appendAdmins: [rivalAdmin] }, "proxy");
    const rivalContext = await browser.newContext();
    const memberContext = await browser.newContext();
    try {
      const rival = await rivalContext.newPage();
      const member = await memberContext.newPage();
      await Promise.all([page.goto(origin), rival.goto(origin), member.goto(origin)]);
      await Promise.all([
        signIn(page, AIREQ_ROLE_ADMINISTRATOR),
        signIn(rival, rivalAdmin),
        signIn(member, yellowEmployee),
      ]);
      const [settings, rivalSettings, memberSettings] = await Promise.all([
        openTeamModels(page),
        openTeamModels(rival),
        openAISettings(member),
      ]);
      await expect(memberSettings.getByRole("button", exact("团队模型"))).toHaveCount(0);
      await expect(settings.getByRole("button", { name: /提供商额度/ })).toHaveCount(0);
      await settings.getByRole("combobox", exact("审查默认模型")).click();
      await page.getByRole("option", exact("VidaiMock E2E Tools · vidaimock-e2e")).click();
      const rivalSlow = rivalSettings.getByRole("combobox", exact("审查默认模型"));
      await rivalSlow.click();
      await rival
        .getByRole("option", exact("VidaiMock E2E Tools · vidaimock-e2e-alternate"))
        .click();
      await saveTeamSettings(settings);
      await rivalSettings.getByRole("button", exact("保存团队配置")).click();
      await expect(rivalSettings.getByRole("alert")).toContainText("团队模型设置已变化");
      await expect(rivalSlow).toContainText("VidaiMock E2E Tools");
      await rivalSettings.getByRole("button", exact("丢弃修改并重新读取")).click();
      await expect(
        rivalSettings.getByText("已设置 · VidaiMock E2E Tools", { exact: true }),
      ).toBeVisible();
      await rivalSlow.click();
      await rival
        .getByRole("option", exact("VidaiMock E2E Tools · vidaimock-e2e-alternate"))
        .click();
      await saveTeamSettings(rivalSettings);
      await expect(
        rivalSettings.getByText("已设置 · VidaiMock E2E Tools", { exact: true }),
      ).toBeVisible();
      await expect(rivalSettings.getByText("模型提供商", { exact: true })).toHaveCount(0);

      await settings.getByRole("button", exact("项目配置")).click();
      await settings.getByRole("textbox", exact("搜索项目")).fill(project);
      await settings
        .getByRole("article")
        .filter({ has: page.getByRole("heading", exact(project)) })
        .getByRole("button", exact("编辑配置"))
        .click();
      const form = page.getByRole("dialog", exact("编辑项目配置"));
      await form.getByRole("textbox", exact("工作目录")).fill(workspace);
      await form.getByRole("button", exact("保存配置")).click();
      await expect(settings.getByRole("status")).toContainText("项目配置已保存。");

      await memberSettings.getByRole("button", exact("返回工作区")).click();
      await openProject(member, project);
      const chat = await openDiscussion(member, "需求", ir);
      const models = discussionModels(member, chat.composerGroup);
      await models.trigger.click();
      await expect(models.row("slow")).toContainText("zcode-tools");
      await models.choose("slow", "zcode-agent");
      await models.restore("slow", "zcode-tools");
      await models.close();

      await settings.getByRole("button", exact("AI 配置")).click();
      await expect(
        settings.getByText("已设置 · VidaiMock E2E Tools", { exact: true }),
      ).toBeVisible();
      await settings.getByRole("button", exact("审查恢复默认")).click();
      await saveTeamSettings(settings);
      await expect(settings.getByRole("button", exact("审查恢复默认"))).toHaveCount(0);
    } finally {
      await Promise.all([rivalContext.close(), memberContext.close()]);
    }
  });
});
