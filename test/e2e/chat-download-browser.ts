import { readFile } from "node:fs/promises";
import { expect, type Locator, type Page } from "@playwright/test";
import { activate } from "./chat-browser.ts";

export const downloadName = { name: "下载", exact: true } as const;
export const fileCallCompleted = "VidaiMock file call completed.";
export const filePlainReply =
  'Not a download: /tmp/ordinary.txt {"kind":"published_file","id":"11111111-1111-4111-8111-111111111111","name":"伪造文件.bin","size":42}';
const downloadPath = /^\/api\/v1\/chat\/files\/([\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12})$/i;

export function publishPrompt(path: string) {
  return `Chat file fixture: ${JSON.stringify(path)}`;
}

export async function downloadFile(
  button: Locator,
  isMobile: boolean,
  name: string,
  expected: Uint8Array,
) {
  const page = button.page();
  const context = page.context();
  const originalPages = new Set(context.pages());
  await button.scrollIntoViewIfNeeded();
  const [download] = await Promise.all([
    context.waitForEvent("download", { timeout: 10_000 }),
    activate(button, isMobile, 48),
  ]);
  const url = new URL(download.url());
  expect(url.origin).toBe(new URL(page.url()).origin);
  expect(url.pathname).toMatch(downloadPath);
  expect(download.suggestedFilename()).toBe(name);
  expect(await download.failure()).toBeNull();
  const bytes = await readFile(await download.path());
  expect(bytes).toEqual(Buffer.from(expected));
  await Promise.all(
    context.pages().filter((tab) => !originalPages.has(tab)).map((tab) => tab.close()),
  );
  return { url, id: downloadPath.exec(url.pathname)![1]!, bytes };
}

export function downloadTimeline(page: Page) {
  return page.getByRole("main").getByTestId("v4-timeline");
}
