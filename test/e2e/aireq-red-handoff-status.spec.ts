import { mkdir, rm, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import {
  prepareRedRequirementBasis,
  redAdministrator,
  signIn,
} from "./aireq-discussion-browser.ts";
import { e2ePaths, e2eWebOrigin } from "./runtime.ts";
import { readRedZoneTransferPacket } from "./yunlong-edge-fixture.ts";

const project = "协作平台开发";
const ir = { id: "IR20990101000001", title: "按需求域筛选需求列表" };

type Transfer = {
  format: number;
  sequence: number;
  projects: {
    requirements: {
      markdown?: string;
      irDocument?: { version?: number; lastConfirmedVersion?: number; updatedAt?: string };
    }[];
  }[];
};

async function progress(page: Page) {
  const trigger = page.getByRole("button", { name: "本区交接进度", exact: true });
  if ((await trigger.getAttribute("aria-expanded")) !== "true") await trigger.click();
  return page.getByRole("status", { name: "本区交接进度", exact: true });
}

function packetStats(packet: Transfer) {
  const items = packet.projects.flatMap(({ requirements }) => requirements);
  const documentCount =
    packet.format === 2
      ? items.filter(
          ({ markdown, irDocument }) =>
            Boolean(markdown?.trim()) &&
            irDocument?.version !== undefined &&
            irDocument.version >= 1 &&
            irDocument.lastConfirmedVersion === irDocument.version &&
            Boolean(irDocument.updatedAt),
        ).length
      : 0;
  return { projectCount: packet.projects.length, count: items.length, documentCount };
}

async function timestampAfter(time: Locator, notBefore: number) {
  await expect(time).toHaveCount(1);
  await expect(time).toHaveText(/\d{4}/u);
  const iso = await time.getAttribute("datetime");
  expect(iso).toMatch(/^\d{4}-\d\d-\d\dT/u);
  const value = Date.parse(iso!);
  expect(Number.isFinite(value)).toBe(true);
  expect(value).toBeGreaterThanOrEqual(notBefore);
  expect(value).toBeLessThanOrEqual(Date.now() + 2_000);
  return value;
}

test("红区交接进度显示接收时间、统计与坏包原因，并在新交接后恢复", async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(e2eWebOrigin("red"));
  await signIn(page, redAdministrator);
  // 独立运行时红区尚无目录；与其他交接用例共用沙箱时可能已有接纳记录。
  const overview = page.getByTestId("aireq-project-progress");
  await expect(overview.getByRole("button", { name: "本区交接进度" })).toBeVisible();
  await expect(page.getByRole("status", { name: "本区交接进度" })).toBeHidden();
  const initial = await progress(page);
  await expect(initial).toContainText("红区接收");
  const empty = (await initial.innerText()).includes("尚未收到交接");
  const exchange = e2ePaths("yellow").exchange;
  await mkdir(exchange, { recursive: true });
  const malformed = join(exchange, `aireq-transfer-90000000-${"0".repeat(64)}.json`);
  await writeFile(malformed, "{", { flag: "wx" });
  try {
    await expect(initial).toContainText("红区接收 #90000000 · 接收失败", { timeout: 20_000 });
    await expect(initial).toContainText("交接包数据格式无效。");
    if (empty) {
      await expect(initial).toContainText("尚未接纳交接包");
      await expect(initial).not.toContainText("最近成功接纳");
    }
  } finally {
    await rm(malformed, { force: true });
  }
  await page.keyboard.press("Escape");
  const startedAt = Date.now();
  await prepareRedRequirementBasis(page, project, [ir]);

  let status = await progress(page);
  await expect(status).toContainText(/红区接收 #\d+ · 已接纳，正文已落地/u, {
    timeout: 20_000,
  });
  const firstSequence = Number(/#(\d+)/u.exec(await status.innerText())?.[1]);
  expect(firstSequence).toBeGreaterThan(0);
  const normalPacket = await readRedZoneTransferPacket<Transfer>(firstSequence);
  expect(normalPacket?.sequence).toBe(firstSequence);
  const normalStats = packetStats(normalPacket!);
  expect(normalStats.documentCount).toBeGreaterThanOrEqual(1);
  await expect(status).toContainText(
    `· ${normalStats.projectCount} 个项目 · ${normalStats.count} 条需求 · ${normalStats.documentCount} 份文档`,
  );
  await expect(status).not.toContainText("发送已确认");
  await expect(status).not.toContainText("待落地项目");
  const normalTime = await timestampAfter(status.locator("time"), startedAt - 2_000);
  const requirementRow = page.getByRole("button", {
    name: `${ir.title} · 查看需求详情`,
    exact: true,
  });
  await expect(requirementRow).toBeVisible();

  const badSequence = firstSequence + 10_000;
  const badPath = join(
    e2ePaths("yellow").exchange,
    `aireq-transfer-${badSequence}-${"0".repeat(64)}.json`,
  );
  await writeFile(badPath, "{", { flag: "wx" });
  try {
    await expect(status).toContainText(`红区接收 #${badSequence} · 接收失败`, {
      timeout: 20_000,
    });
    await expect(status).toContainText("交接包数据格式无效。");
    await expect(status).toContainText("文档数未知");
    await expect(status).not.toContainText("个项目");
    await expect(status).not.toContainText("条需求");
    const accepted = status.getByText(`最近成功接纳 #${firstSequence}`);
    await expect(accepted).toBeVisible();
    await expect(accepted.locator("time")).toHaveAttribute("datetime", new Date(normalTime).toISOString());
    await expect(status.locator("time")).toHaveCount(2);
    const failureTime = await timestampAfter(status.locator("time").first(), normalTime);
    // 坏包只报告失败原因，不能移除已接纳的目录和需求。
    await expect(requirementRow).toBeVisible();

    await unlink(badPath);
    await page.goto(e2eWebOrigin("red"));
    await signIn(page, redAdministrator);
    await prepareRedRequirementBasis(page, project, [ir]);
    status = await progress(page);
    const recoveredPacket = await readRedZoneTransferPacket<Transfer>();
    expect(recoveredPacket?.sequence).toBeGreaterThan(firstSequence);
    await expect(status).toContainText(
      `红区接收 #${recoveredPacket!.sequence} · 已接纳，正文已落地`,
      { timeout: 20_000 },
    );
    const recoveredStats = packetStats(recoveredPacket!);
    await expect(status).toContainText(
      `· ${recoveredStats.projectCount} 个项目 · ${recoveredStats.count} 条需求 · ${recoveredStats.documentCount} 份文档`,
    );
    await timestampAfter(status.locator("time"), failureTime);
    await expect(status).not.toContainText("接收失败");
    await expect(status).not.toContainText("交接包数据格式无效。");
    await expect(status).not.toContainText("文档数未知");
    await expect(status).not.toContainText("待落地项目");
    await expect(requirementRow).toBeVisible();
  } finally {
    await rm(badPath, { force: true });
  }
});
