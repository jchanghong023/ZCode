import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { chooseWorkspace, openRecent, selectModel } from "./chat-browser.ts";
import { e2ePaths } from "./runtime.ts";

const prompt = "AIReq E2E show knowledge results";
const match = {
  library: "Engineering",
  path: "lander/overview.md",
  line_start: 4,
  line_end: 6,
  text: "Lander overview excerpt",
  truncated: false,
  ref: "e2e-knowledge-match-ref",
};
const passage = {
  ...match,
  line_start: 941,
  line_end: 1000,
  text: "Lander assembly\nInspect the hatch seal.",
  truncated: true,
  next_ref: "e2e-knowledge-next-ref",
  previous_ref: "e2e-knowledge-previous-ref",
};

function toolDefinition(name: string, argument: string) {
  return {
    name,
    description: `Knowledge ${name}`,
    inputSchema: {
      type: "object",
      properties: { [argument]: { type: "string" } },
      required: [argument],
    },
  };
}

test("知识库工具卡显示命中、正文、零命中、未发布与失败，刷新保留结果 @desktop-chat-layout", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const calls: string[] = [];
  const requests: string[] = [];
  const mcp = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      if (request.method !== "POST") return new Response(null, { status: 405 });
      const { method, id, params } = await request.json();
      requests.push(method);
      const respond = (result: unknown) => Response.json({ jsonrpc: "2.0", id, result });
      if (method === "server/discover")
        return respond({ supportedVersions: ["2026-07-28"], capabilities: { tools: {} } });
      if (method === "initialize")
        return respond({
          protocolVersion: params.protocolVersion,
          capabilities: { tools: {} },
          serverInfo: { name: "knowledge", version: "1.0.0" },
        });
      if (method === "tools/list")
        return respond({
          tools: [
            toolDefinition("knowledge_search", "query"),
            toolDefinition("knowledge_fetch", "ref"),
          ],
        });
      if (id === undefined) return new Response(null, { status: 202 });
      if (method !== "tools/call")
        return Response.json({
          jsonrpc: "2.0",
          id,
          error: { code: -32601, message: "Method not found" },
        });
      calls.push(params.name);
      if (params.name === "knowledge_search") {
        const query = params.arguments.query;
        const found = query === "lander";
        return respond({
          content: [],
          structuredContent: {
            status: query === "unpublished" ? "no_published_index" : "ok",
            ...(found && { next_cursor: "e2e-knowledge-cursor" }),
            matches: found ? [match] : [],
          },
        });
      }
      if (params.arguments.ref === match.ref)
        return respond({ content: [{ type: "text", text: JSON.stringify(passage) }] });
      return respond({ isError: true, content: [{ type: "text", text: "Reference expired" }] });
    },
  });
  const paths = e2ePaths("yellow");
  const agentConfig = join(paths.configRoot, "agent");
  const workspace = join(paths.workspace, "chat-knowledge-results");
  const projectConfig = join(workspace, ".omp");
  const config = join(projectConfig, "mcp.json");
  const settingsFile = join(agentConfig, "config.yml");
  const originalSettings = await readFile(settingsFile, "utf8");
  let configured = false;
  try {
    const url = new URL("/mcp", mcp.url).href;
    await mkdir(projectConfig, { recursive: true });
    await writeFile(config, JSON.stringify({ mcpServers: { knowledge: { url } } }), {
      flag: "wx",
    });
    configured = true;
    const settings = JSON.parse(originalSettings);
    await writeFile(
      settingsFile,
      JSON.stringify({
        ...settings,
        mcp: { ...settings.mcp, enableProjectConfig: true, startupTimeoutMs: 0 },
        tools: { ...settings.tools, commands: false },
      }),
    );
    await page.goto("/chat");
    await chooseWorkspace(page, false, workspace);
    const main = page.getByRole("main");
    await selectModel(page, false, "zcode-chat");
    await main.getByRole("textbox", { name: "消息内容", exact: true }).fill(prompt);
    await main.getByRole("button", { name: "发送消息", exact: true }).click();
    await expect
      .poll(() => ({ count: calls.length, requests }), { timeout: 20_000 })
      .toMatchObject({
        count: 5,
      });

    const checkCards = async () => {
      const timeline = main.getByTestId("v4-timeline");
      await expect(timeline.getByText("Knowledge tool sequence complete.")).toBeVisible({
        timeout: 40_000,
      });
      const collapsed = timeline
        .getByRole("button", { name: /^工作过程(?: · |$)/ })
        .and(timeline.locator('button[aria-expanded="false"]'));
      if (await collapsed.isVisible()) await collapsed.click();
      await expect(timeline.getByText("本页 1 条命中 · 还有下一页", { exact: true })).toBeVisible();
      await expect(timeline.getByText("已读取第 941–1000 行", { exact: true })).toBeVisible();
      await expect(timeline.getByText("未找到匹配", { exact: true })).toBeVisible();
      await expect(timeline.getByText("暂无已发布的知识库索引", { exact: true })).toBeVisible();
      for (const step of ["search", "fetch"]) {
        const trigger = timeline.getByTestId(`tool-summary-trigger-e2e-knowledge-${step}`);
        if ((await trigger.getAttribute("aria-expanded")) !== "true") await trigger.click();
      }
      await expect(timeline.getByText("Lander overview excerpt", { exact: true })).toBeVisible();
      await expect(timeline.getByText("Lander assembly Inspect the hatch seal.")).toBeVisible();
      await expect(timeline.getByText("摘录已截断", { exact: true })).toBeVisible();
      await expect(timeline.getByText("还有上一页", { exact: true })).toBeVisible();
      await expect(timeline.getByText("还有下一页", { exact: true })).toBeVisible();
      const failed = timeline.getByTestId("chat-tool-call-block-e2e-knowledge-error");
      const reason = failed.getByRole("button", { name: "查看失败原因", exact: true });
      if ((await reason.getAttribute("aria-expanded")) !== "true") await reason.click();
      const failure = failed.locator(`[id="${await reason.getAttribute("aria-controls")}"]`);
      await expect(failure).toContainText("Reference expired");
      await expect(timeline.getByText(/e2e-knowledge-(?:cursor|next-ref|match-ref)/)).toHaveCount(
        0,
      );
    };
    await checkCards();
    expect(calls).toHaveLength(5);
    await page.reload();
    await openRecent(page, false);
    await page
      .getByRole("navigation", { name: "最近会话", exact: true })
      .getByRole("button", { name: prompt, exact: true })
      .click();
    await checkCards();
    expect(calls).toHaveLength(5);
  } finally {
    mcp.stop(true);
    if (configured) {
      await rm(config, { force: true });
      await rm(workspace, { recursive: true, force: true });
      await writeFile(settingsFile, originalSettings);
    }
  }
});
