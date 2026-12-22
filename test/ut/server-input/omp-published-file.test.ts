import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import type { ProductionStore } from "../../../packages/server/src/aireq/production-store.js";
import {
  ompPublishedFileFailure,
  ompPublishedFileOutput,
  ompPublishFileTool,
  PUBLISH_FILE_PROMPT,
  PUBLISH_FILE_TOOL,
} from "../../../packages/server/src/production/omp-published-file.js";
import type { OmpRateMessage } from "../../../packages/server/src/production/omp-native-events.js";

interface Row {
  name: string;
  size: number;
  session: string;
}

class FakeDb {
  readonly rows = new Map<string, Row>();
  query(sql: string) {
    if (sql.startsWith("INSERT")) {
      return {
        run: (id: string, session: string, name: string, size: number) => {
          this.rows.set(id, { name, size, session });
        },
      };
    }
    return { get: (id: string) => this.rows.get(id) };
  }
}

let root: string;
let storeRoot: string;
let db: FakeDb;
let store: ProductionStore;
let cwd: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "omp-published-file-"));
  storeRoot = join(root, "store");
  cwd = join(root, "cwd");
  await mkdir(cwd, { recursive: true });
  db = new FakeDb();
  store = { root: storeRoot, db } as unknown as ProductionStore;
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

async function source(rel: string, body: string | Uint8Array = "payload"): Promise<void> {
  const p = join(cwd, rel);
  await mkdir(join(p, ".."), { recursive: true });
  await writeFile(p, body);
}

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);

type Execute = (
  toolCallId: string,
  params: unknown,
  onUpdate?: unknown,
  context?: unknown,
  signal?: AbortSignal,
) => Promise<{ content: Array<{ type: string; text: string }>; details: unknown }>;

function tool(messages: () => readonly OmpRateMessage[], canPublish?: () => boolean) {
  const t = ompPublishFileTool(store, "sess-1", cwd, messages, canPublish);
  return { def: t, execute: t.execute as unknown as Execute };
}

function assistantMsg(callId: string, args: unknown, name = PUBLISH_FILE_TOOL): OmpRateMessage {
  return {
    role: "assistant",
    content: [{ type: "toolCall", id: callId, name, arguments: args }],
  } as unknown as OmpRateMessage;
}

describe("发布工具定义与提示", () => {
  it("工具名、审批方式与参数 schema 固定，提示要求多文件打成单个 ZIP 只发布一次", () => {
    const { def } = tool(() => []);
    expect(def.name).toBe("publish_file");
    expect(PUBLISH_FILE_TOOL).toBe("publish_file");
    expect(def.label).toBe("发布文件");
    expect(def.loadMode).toBe("essential");
    expect(def.approval).toBe("write");
    expect(def.parameters).toEqual({
      type: "object",
      properties: { path: { type: "string", description: "要交付的单个文件路径。" } },
      required: ["path"],
      additionalProperties: false,
    });
    expect(PUBLISH_FILE_PROMPT).toContain("publish_file");
    expect(PUBLISH_FILE_PROMPT).toContain("ZIP");
    expect(PUBLISH_FILE_PROMPT).toContain("仅调用一次");
    expect(PUBLISH_FILE_PROMPT).toContain("不要声称文件已交付");
  });
});

describe("ompPublishFileTool.execute 成功路径", () => {
  it("相对路径发布：返回已发布文案与 details，登记行与副本内容一致", async () => {
    await source("docs/report.txt", "hello world");
    const { execute } = tool(() => []);
    const result = await execute("call-1", { path: "docs/report.txt" });
    expect(result.content).toEqual([{ type: "text", text: "文件已发布，用户可在聊天中下载。" }]);
    expect(result.details).toMatchObject({ kind: "published_file", name: "report.txt", size: 11 });
    const details = result.details as { id: string };
    expect(db.rows.get(details.id)).toEqual({ name: "report.txt", size: 11, session: "sess-1" });
    expect(await readFile(join(storeRoot, "published-files", details.id, "content"), "utf8")).toBe(
      "hello world",
    );
  });

  it("绝对路径与带空格/中文文件名同样可发布", async () => {
    await source("我的 文件 (终版).zip", "z");
    const { execute } = tool(() => []);
    const result = await execute("c", { path: join(cwd, "我的 文件 (终版).zip") });
    expect(result.details).toMatchObject({ name: "我的 文件 (终版).zip", size: 1 });
  });

  it("实际字节为受支持图片时 details 携带 mediaType，伪装的扩展名不携带", async () => {
    await source("chart.png", PNG);
    await source("fake.png", "plain text");
    const { execute } = tool(() => []);
    const image = await execute("image", { path: "chart.png" });
    expect(image.details).toMatchObject({
      kind: "published_file",
      name: "chart.png",
      size: PNG.length,
      mediaType: "image/png",
    });
    const text = await execute("text", { path: "fake.png" });
    expect(text.details).toMatchObject({ kind: "published_file", name: "fake.png" });
    expect(text.details).not.toHaveProperty("mediaType");
  });

  it("原生消息里同 id 同工具的原始字符串参数与 params 一致时正常发布", async () => {
    await source("a.txt");
    const msgs = [assistantMsg("call-1", { path: "a.txt" })];
    const { execute } = tool(() => msgs);
    await expect(execute("call-1", { path: "a.txt" })).resolves.toMatchObject({
      details: { name: "a.txt" },
    });
  });
});

describe("ompPublishFileTool.execute 输入校验", () => {
  it("path 缺失/非字符串/params 非对象时报统一校验错误且不登记", async () => {
    await source("a.txt");
    const { execute } = tool(() => []);
    for (const params of [
      {},
      { path: 42 },
      { path: ["a.txt"] },
      { path: null },
      null,
      "a.txt",
      undefined,
    ]) {
      await expect(execute("c", params)).rejects.toThrow("发布工具只接受一个文件路径字符串。");
    }
    expect(db.rows.size).toBe(0);
  });

  it("空白 path 报空路径错误", async () => {
    const { execute } = tool(() => []);
    await expect(execute("c", { path: "   " })).rejects.toThrow("发布路径不能为空。");
    await expect(execute("c", { path: "\t\n" })).rejects.toThrow("发布路径不能为空。");
    expect(db.rows.size).toBe(0);
  });

  it("OMP 把数组参数修复成字符串时，用原生消息核对原始类型并拒绝，不误发", async () => {
    await source("a.txt");
    await source("b.txt");
    // 原始 arguments.path 是数组，SDK 修复后的 params.path 是 "a.txt,b.txt"
    const msgs = [assistantMsg("call-9", { path: ["a.txt", "b.txt"] })];
    const { execute } = tool(() => msgs);
    await expect(execute("call-9", { path: "a.txt,b.txt" })).rejects.toThrow(
      "发布工具只接受一个文件路径字符串。",
    );
    expect(db.rows.size).toBe(0);
  });

  it("原生消息里原始 path 是数字同样拒绝", async () => {
    const msgs = [assistantMsg("call-9", { path: 7 })];
    const { execute } = tool(() => msgs);
    await expect(execute("call-9", { path: "7" })).rejects.toThrow(
      "发布工具只接受一个文件路径字符串。",
    );
  });

  it("只核对最近一条助手消息：更早的坏参数、异 id 或异工具名不误伤合法 params", async () => {
    await source("a.txt");
    const badEarlier = assistantMsg("call-1", { path: ["x"] });
    // 最近助手消息没有匹配调用 → 回退 params
    const { execute: ex1 } = tool(() => [badEarlier, assistantMsg("other", { path: "a.txt" })]);
    await expect(ex1("call-1", { path: "a.txt" })).resolves.toMatchObject({
      details: { name: "a.txt" },
    });

    const { execute: ex2 } = tool(() => [
      assistantMsg("call-1", { path: ["x"] }, "some_other_tool"),
    ]);
    await expect(ex2("call-1", { path: "a.txt" })).resolves.toMatchObject({
      details: { name: "a.txt" },
    });

    // 尾部非助手消息被跳过，仍能找到更早的助手消息里的原始数组
    const trailing: OmpRateMessage[] = [
      assistantMsg("call-1", { path: ["x"] }),
      { role: "user" } as OmpRateMessage,
    ];
    const { execute: ex3 } = tool(() => trailing);
    await expect(ex3("call-1", { path: "x" })).rejects.toThrow(
      "发布工具只接受一个文件路径字符串。",
    );

    // 助手消息 content 不是数组 → 回退 params
    const weird = [{ role: "assistant", content: "text" } as unknown as OmpRateMessage];
    const { execute: ex4 } = tool(() => weird);
    await expect(ex4("call-1", { path: "a.txt" })).resolves.toMatchObject({
      details: { name: "a.txt" },
    });
  });
});

describe("ompPublishFileTool.execute 发布失败边界", () => {
  it("文件不存在 / 目录 / 会话失效分别给出对应公共错误且不留副本", async () => {
    await mkdir(join(cwd, "adir"), { recursive: true });
    const { execute } = tool(() => []);
    await expect(execute("c", { path: "nope.txt" })).rejects.toThrow("文件不存在。");
    await expect(execute("c", { path: "adir" })).rejects.toThrow("只能发布单个普通文件。");

    await source("a.txt");
    const { execute: exGone } = tool(
      () => [],
      () => false,
    );
    await expect(exGone("c", { path: "a.txt" })).rejects.toThrow("会话已不可用。");
    expect(db.rows.size).toBe(0);
    expect(await readdir(join(storeRoot, "published-files"))).toEqual([]);
  });

  it("已中止的 signal 在校验通过后中止发布", async () => {
    await source("a.txt");
    const controller = new AbortController();
    controller.abort();
    const { execute } = tool(() => []);
    await expect(
      execute("c", { path: "a.txt" }, undefined, undefined, controller.signal),
    ).rejects.toMatchObject({
      name: "AbortError",
    });
    expect(db.rows.size).toBe(0);
  });
});

describe("ompPublishedFileOutput", () => {
  const valid = {
    kind: "published_file" as const,
    id: "123e4567-e89b-42d3-a456-426614174000",
    name: "report.txt",
    size: 128,
  };

  it("合法 details 投影为下载展示；工具名不符或 details 不合法时无输出", () => {
    expect(ompPublishedFileOutput(PUBLISH_FILE_TOOL, valid)).toEqual({ text: "", display: valid });
    expect(ompPublishedFileOutput("bash", valid)).toBeUndefined();
    expect(ompPublishedFileOutput(PUBLISH_FILE_TOOL, { ...valid, size: -1 })).toBeUndefined();
    expect(
      ompPublishedFileOutput(PUBLISH_FILE_TOOL, { ...valid, id: "not-a-uuid" }),
    ).toBeUndefined();
    expect(ompPublishedFileOutput(PUBLISH_FILE_TOOL, { ...valid, name: "" })).toBeUndefined();
    expect(ompPublishedFileOutput(PUBLISH_FILE_TOOL, { ...valid, extra: 1 })).toBeUndefined();
    expect(ompPublishedFileOutput(PUBLISH_FILE_TOOL, null)).toBeUndefined();
    expect(ompPublishedFileOutput(PUBLISH_FILE_TOOL, "published_file")).toBeUndefined();
    expect(ompPublishedFileOutput(PUBLISH_FILE_TOOL, undefined)).toBeUndefined();
  });

  it("只接受受支持的图片类型，未知或不可内联类型不产生展示", () => {
    const image = { ...valid, mediaType: "image/webp" as const };
    expect(ompPublishedFileOutput(PUBLISH_FILE_TOOL, image)).toEqual({ text: "", display: image });
    for (const mediaType of ["image/svg+xml", "image/tiff", "text/plain", ""]) {
      expect(ompPublishedFileOutput(PUBLISH_FILE_TOOL, { ...valid, mediaType })).toBeUndefined();
    }
  });
});

describe("ompPublishedFileFailure", () => {
  it("白名单公共错误原样透出，未知文本（含疑似凭据/路径）绝不透出", () => {
    const publics = [
      "发布工具只接受一个文件路径字符串。",
      "发布路径不能为空。",
      "请选择一个文件。",
      "只能发布单个普通文件。",
      "文件不存在。",
      "无法读取文件。",
      "无法保存文件副本。",
      "会话已不可用。",
    ];
    for (const text of publics) {
      expect(ompPublishedFileFailure([{ type: "text", text }])).toBe(text);
    }
    expect(
      ompPublishedFileFailure([{ type: "text", text: "Error: boom at C:\\secret\\token=abc123" }]),
    ).toBeUndefined();
    expect(
      ompPublishedFileFailure([{ type: "text", text: "发布工具只接受一个文件路径字符串。extra" }]),
    ).toBeUndefined();
  });

  it("SDK 的 Validation failed（含原始参数）被折叠为统一校验文案，其他工具的校验失败不折叠", () => {
    const raw = 'Validation failed for tool "publish_file": path must be string, got ["a","b"]';
    expect(ompPublishedFileFailure([{ type: "text", text: raw }])).toBe(
      "发布工具只接受一个文件路径字符串。",
    );
    expect(
      ompPublishedFileFailure([{ type: "text", text: 'Validation failed for tool "bash": x' }]),
    ).toBeUndefined();
  });

  it("只看第一块文本：非数组、首块非 text、text 非字符串、错误在第二块都不产出", () => {
    expect(ompPublishedFileFailure("文件不存在。")).toBeUndefined();
    expect(ompPublishedFileFailure([])).toBeUndefined();
    expect(ompPublishedFileFailure(undefined)).toBeUndefined();
    expect(ompPublishedFileFailure(null)).toBeUndefined();
    expect(ompPublishedFileFailure([{ type: "image", data: "x" }])).toBeUndefined();
    expect(ompPublishedFileFailure([{ type: "text", text: 5 }])).toBeUndefined();
    expect(
      ompPublishedFileFailure([
        { type: "text", text: "未知错误" },
        { type: "text", text: "文件不存在。" },
      ]),
    ).toBeUndefined();
  });
});
