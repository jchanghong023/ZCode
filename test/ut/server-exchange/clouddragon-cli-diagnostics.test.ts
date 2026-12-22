import { setServiceLogWriter } from "@zcode/services/logger";
import { afterEach, beforeEach, expect, it, vi } from "bun:test";
import { z } from "zod";
import { runCloudDragon } from "../../../packages/server/src/aireq/clouddragon-cli.js";

const { execFile } = vi.hoisted(() => ({ execFile: vi.fn() }));
vi.mock("node:child_process", () => ({ execFile }));

const logs: Record<string, unknown>[] = [];

beforeEach(() => {
  logs.length = 0;
  vi.stubEnv("ZCODE_CLOUDDRAGON_MODE", "real");
  vi.stubEnv("ZCODE_EMBEDDED_CLOUDDRAGON", "0");
  setServiceLogWriter((_level, prefix, entry) => {
    const details = entry?.[1];
    if (prefix.includes("clouddragon") && details && typeof details === "object")
      logs.push(details as Record<string, unknown>);
  });
});

afterEach(() => {
  setServiceLogWriter(undefined);
  vi.unstubAllEnvs();
  execFile.mockReset();
});

it("结构化 CLI 失败日志保留类型、状态、trace 和可读分类", async () => {
  execFile.mockImplementationOnce((_file, _args, _options, done) => {
    done(
      Object.assign(new Error("command failed"), { code: 1 }),
      Buffer.alloc(0),
      Buffer.from(
        JSON.stringify({
          ok: false,
          error: {
            type: "IncompleteResponseError",
            message: 'POST /items/query returned non-JSON data: {"result":',
            status: 200,
            trace_id: "v-1-2-3, 4-5-6",
          },
        }),
      ),
    );
  });

  await expect(runCloudDragon(["ir", "list"], z.object({}), "proj1")).rejects.toThrow(
    "云龙读取失败",
  );
  expect(logs).toEqual([
    expect.objectContaining({
      operation: "ir.list",
      stage: "exit",
      failureType: "IncompleteResponseError",
      status: 200,
      traceId: "v-1-2-3, 4-5-6",
      cliError: expect.objectContaining({ kind: "UnknownError", reason: "incomplete-response" }),
    }),
  ]);
});
