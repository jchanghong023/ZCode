import { expect, test } from "@playwright/test";
import { signIn } from "./aireq-discussion-browser.ts";

const exact = (name: string) => ({ name, exact: true });

test("权限菜单只将一个入口标记为当前页", async ({ page }) => {
  await page.goto("/");
  await signIn(page, "g00000000");
  const permissions = page.getByRole("button", exact("权限管理"));
  const allowlist = page.getByRole("menuitem", exact("系统白名单"));
  await permissions.click();
  await allowlist.click();
  await expect(page.getByRole("heading", exact("系统白名单"))).toBeVisible();
  await expect(permissions).toHaveAttribute("aria-current", "page");

  await permissions.focus();
  await page.keyboard.press("Enter");
  await expect(allowlist).toHaveAttribute("aria-current", "page");
  await expect(permissions).not.toHaveAttribute("aria-current", "page");
  await page.keyboard.press("Escape");
  await expect(permissions).toHaveAttribute("aria-current", "page");
});

test("设置目录只在隐藏文字的宽度显示提示", async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 700 });
  await page.goto("/");
  await signIn(page, "g00000000");
  await page.getByRole("button", exact("设置")).click();
  const appearance = page
    .getByRole("navigation", exact("设置分区"))
    .getByRole("button", exact("外观"));
  await appearance.focus();
  const hint = page.getByRole("tooltip", exact("外观"));
  await expect(hint).toHaveCount(1);

  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(appearance).toBeFocused();
  await expect(hint).toHaveCount(0);
  await appearance.blur();
  await appearance.focus();
  await expect(appearance).not.toHaveAttribute("aria-describedby", /.+/);
});
