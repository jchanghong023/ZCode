import { expect, test } from "@playwright/test";
import { closeRecent, expectTouchTarget, openRecent } from "./chat-browser.ts";

test("个人聊天外观跟随系统或保留手机选择", async ({ page, isMobile }) => {
  await page.emulateMedia({ colorScheme: "light" });
  await page.goto("/chat");
  const shell = page.locator(".chat-shell");
  const picker = page.getByRole("combobox", { name: "聊天外观" });
  const light = "rgb(247, 249, 252)";
  const dark = "rgb(16, 21, 29)";
  if (!isMobile) {
    await expect(shell).toHaveCSS("background-color", dark);
    await expect(picker).toHaveCount(0);
    return;
  }

  await expect(shell).toHaveCSS("background-color", light);
  const composer = page.getByRole("textbox", { name: "消息内容", exact: true });
  await composer.fill("未发送的草稿");
  await page.emulateMedia({ colorScheme: "dark" });
  await expect(shell).toHaveCSS("background-color", dark);
  await openRecent(page, true);
  await expectTouchTarget(picker, 48);
  await expect(picker).toHaveValue("system");
  await picker.selectOption({ label: "浅色模式" });
  await expect(shell).toHaveCSS("background-color", light);
  await closeRecent(page, true);
  await expect(composer).toHaveText("未发送的草稿");
  await page.reload();
  await openRecent(page, true);
  await expect(picker).toHaveValue("light");
  await expect(shell).toHaveCSS("background-color", light);
  await picker.selectOption({ label: "深色模式" });
  await page.emulateMedia({ colorScheme: "light" });
  await page.setViewportSize({ width: 846, height: 412 });
  await expect(shell).toHaveCSS("background-color", dark);
  await page.reload();
  await expect(picker).toHaveValue("dark");
  await picker.selectOption({ label: "跟随系统" });
  await expect(shell).toHaveCSS("background-color", light);
  await page.emulateMedia({ colorScheme: "dark" });
  await expect(shell).toHaveCSS("background-color", dark);
  await expect(picker).toHaveValue("system");
});
