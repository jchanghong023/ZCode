import { expect, type Locator } from "@playwright/test";

const exact = (name: string) => ({ name, exact: true });

export async function selectSessionModel(main: Locator, model: string) {
  const page = main.page();
  await main.getByRole("button", exact("模型")).click();
  const panel = page.getByRole("dialog", exact("会话模型"));
  await panel.getByRole("button", exact("default")).click();
  const picker = page.getByRole("dialog", exact("default模型"));
  const id = `vidaimock-e2e/${model}`;
  await picker.getByRole("searchbox", { name: "搜索模型或供应商" }).fill(id);
  const option = picker.getByRole("button", exact(id));
  await option.click();
  await expect(option).toHaveAttribute("aria-pressed", "true");
  await picker.getByRole("button", exact("返回")).click();
  await expect(picker).toBeHidden();
  await panel.getByRole("button", exact("关闭")).click();
  await expect(panel).toBeHidden();
}
