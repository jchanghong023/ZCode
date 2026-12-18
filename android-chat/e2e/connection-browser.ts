import { expect, type Locator } from "@playwright/test";

export async function revealServerAddress(connection: Locator, address: Locator) {
  const manual = connection
    .getByRole("button", { name: "手动填写地址", exact: true })
    .and(connection.page().locator("button:enabled"));
  // 扫描会把手动按钮禁用或替换成地址框；每次重新判断当前可操作的入口。
  await expect(async () => {
    if (!(await address.isVisible())) await manual.click({ timeout: 2_000 });
    await expect(address).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 15_000 });
}
