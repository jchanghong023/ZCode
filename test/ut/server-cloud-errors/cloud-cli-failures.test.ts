import { connectOfflineCloud, resetOfflineCloud, target } from "./offline-cloud.js";
import { setServiceLogWriter } from "@zcode/services/logger";
import { afterEach, beforeEach, expect, it } from "bun:test";
import {
  addCloudDragonComment,
  readCloudDragonComments,
  readCloudDragonProjects,
} from "../../../packages/server/src/aireq/clouddragon.js";

const warnings: unknown[] = [];
beforeEach(() => {
  warnings.length = 0;
  setServiceLogWriter((level, prefix, [, details]) => {
    if (level === "warn" && prefix.includes("clouddragon")) warnings.push(details);
  });
});
afterEach(() => {
  setServiceLogWriter(undefined);
  resetOfflineCloud();
});

it("非法输出字节按编码错误诊断，不把替代字符塞进项目名", async () => {
  connectOfflineCloud(({ output }) => output(Buffer.from([0xff])));
  await expect(readCloudDragonProjects()).rejects.toThrow("无法解码 clouddragon 输出");
  expect(warnings).toContainEqual(
    expect.objectContaining({
      operation: "project.list",
      stage: "decode",
      reason: "invalid-output-encoding",
    }),
  );
});

it.skipIf(process.platform !== "win32")("Windows 中文代码页的项目名仍可匹配开发目录", async () => {
  const left = Buffer.from(
    '{"ok":true,"data":{"project":"project-local","items":[{"id":"project-local","name":"',
  );
  const right = Buffer.from('"}]}}');
  // GB18030 对“开发”的字节，与 UTF-8 不同；使用当前系统真实解码器。
  connectOfflineCloud(({ output }) =>
    output(Buffer.concat([left, Buffer.from([0xbf, 0xaa, 0xb7, 0xa2]), right])),
  );
  await expect(readCloudDragonProjects()).resolves.toEqual([{ id: "project-local", name: "开发" }]);
});

it.each([
  { code: 2, type: "ArgumentError" },
  { code: 1, type: "CommentNotWritten" },
])("离线新增评论明确未落盘（$type）才给出可补发错误", async ({ code, type }) => {
  connectOfflineCloud(({ fail }) =>
    fail(Object.assign(new Error("offline write rejected"), { code }), type),
  );
  await expect(addCloudDragonComment(target, "不应重复提交的正文")).rejects.toMatchObject({
    code: "BUSINESS_RULE_VIOLATION",
    retryable: true,
    cloudDragonTimedOut: false,
  });
  expect(warnings).toContainEqual(
    expect.objectContaining({
      operation: "comment.add",
      reason: "process-exited",
      exitCode: code,
      writeOutcome: "not-written",
    }),
  );
});

it.each([
  {
    fault: { killed: true, code: "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" },
    reason: "output-limit-exceeded",
  },
  { fault: { signal: "SIGTERM" }, reason: "process-signalled" },
])("$reason 不是超时也不能证明评论未写入", async ({ fault, reason }) => {
  connectOfflineCloud(({ fail }) =>
    fail(Object.assign(new Error("interrupted after submission"), fault), "CommentNotWritten"),
  );
  const write = addCloudDragonComment(target, "核对前不能重复提交");
  await expect(write).rejects.toMatchObject({
    message: "云龙评论操作未确认，请先重新读取评论。",
    cloudDragonTimedOut: false,
  });
  await expect(write).rejects.not.toHaveProperty("retryable");
  expect(warnings).toContainEqual(
    expect.objectContaining({
      operation: "comment.add",
      reason,
      writeOutcome: "unconfirmed",
    }),
  );
});

it("列表调用的同步启动错误共享一次，失败的请求不会阻塞下一次读取", async () => {
  let offline = true;
  const launchError = Object.assign(new Error("cannot start"), {
    syscall: `spawn ${process.execPath}`,
    code: "ENOENT",
  });
  connectOfflineCloud(({ reply }) => {
    if (offline) throw launchError;
    reply({ items: [{ text: "重试后读取到的评论" }] });
  });
  const results = await Promise.allSettled([
    readCloudDragonComments(target),
    readCloudDragonComments(target),
  ]);
  expect(results).toEqual([
    { status: "rejected", reason: launchError },
    { status: "rejected", reason: launchError },
  ]);
  expect(warnings).toEqual([
    expect.objectContaining({
      operation: "comment.list",
      stage: "spawn",
      reason: "spawn-failed",
      shared: true,
      error: expect.objectContaining({ code: "ENOENT" }),
    }),
  ]);
  offline = false;
  await expect(readCloudDragonComments(target)).resolves.toEqual([
    { id: null, body: "重试后读取到的评论" },
  ]);
});
