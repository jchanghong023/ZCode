import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "bun:test";
import { setServiceLogWriter } from "@zcode/services/logger";
import { loadOmpSdk } from "../../../packages/server/src/production/load-sdk.js";
import { prepareOmpSdkArchive } from "../../../packages/server/src/production/sdk-archive.js";

let root: string;
const captured: Record<string, unknown>[] = [];

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "aireq-sdk-archive-"));
  captured.length = 0;
  setServiceLogWriter((_level, _prefix, args) => {
    const meta = args[1];
    if (meta && typeof meta === "object") captured.push(meta as Record<string, unknown>);
  });
});

afterEach(async () => {
  setServiceLogWriter(undefined);
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true });
});

it("OMP_SDK_ZIP 指向不存在的路径时以 locate-archive 阶段失败并指明路径", async () => {
  const missing = join(root, "missing.zip");
  vi.stubEnv("OMP_SDK_ZIP", missing);
  await expect(prepareOmpSdkArchive()).rejects.toThrow(`找不到 OMP SDK ZIP：${missing}`);
  expect(captured).toContainEqual(
    expect.objectContaining({
      operation: "prepare-sdk-archive",
      stage: "locate-archive",
    }),
  );
});

it("非 .zip 后缀或目录冒充归档时同样拒绝，不进入解包", async () => {
  const textFile = join(root, "sdk.tar");
  await writeFile(textFile, "bytes");
  vi.stubEnv("OMP_SDK_ZIP", textFile);
  await expect(prepareOmpSdkArchive()).rejects.toThrow(/找不到 OMP SDK ZIP/);

  const directory = join(root, "fake.zip");
  await mkdir(directory);
  vi.stubEnv("OMP_SDK_ZIP", directory);
  await expect(prepareOmpSdkArchive()).rejects.toThrow(/找不到 OMP SDK ZIP/);
});

it("SHA-256 校验不匹配时在解包前拒绝并记录 checksum-mismatch", async () => {
  const zip = join(root, "sdk.zip");
  const bytes = Buffer.from("not really a zip payload");
  await writeFile(zip, bytes);
  const wrongDigest = createHash("sha256").update("different").digest("hex");
  vi.stubEnv("OMP_SDK_ZIP", zip);
  vi.stubEnv("OMP_SDK_SHA256", wrongDigest);
  await expect(prepareOmpSdkArchive()).rejects.toThrow(/SHA-256 校验失败/);
  expect(captured).toContainEqual(
    expect.objectContaining({
      operation: "prepare-sdk-archive",
      stage: "verify-checksum",
      reason: "checksum-mismatch",
    }),
  );
});

it("OMP_SDK_SHA256 为空字符串时等同于未设置（仍只报缺少归档而非校验失败）", async () => {
  vi.stubEnv("OMP_SDK_ZIP", join(root, "absent.zip"));
  vi.stubEnv("OMP_SDK_SHA256", "   ");
  await expect(prepareOmpSdkArchive()).rejects.toThrow(/找不到 OMP SDK ZIP/);
});

it("loadOmpSdk 在归档定位失败时原样透传错误、不加载任何模块", async () => {
  vi.stubEnv("OMP_SDK_ZIP", join(root, "absent.zip"));
  await expect(loadOmpSdk()).rejects.toThrow(/找不到 OMP SDK ZIP/);
});
