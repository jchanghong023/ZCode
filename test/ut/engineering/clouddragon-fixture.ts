import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, vi } from "bun:test";

export function setupCloudCatalogue(actor?: string) {
  let directory: string;
  const database = () => join(directory, "catalogue.sqlite");
  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), "zcode-cloud-unit-"));
    vi.stubEnv("ZCODE_CLOUDDRAGON_MOCK_DB", database());
    vi.stubEnv("ZCODE_CLOUDDRAGON_MOCK_ACTOR", actor);
    vi.stubEnv("ZCODE_CLOUDDRAGON_MOCK_DEFER_BUSINESS_NO", undefined);
    vi.stubEnv("ZCODE_CLOUDDRAGON_MOCK_DELETE_UNCONFIRMED", undefined);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(directory, { recursive: true, force: true });
  });
  return { database, invoke, read, reject };
}

async function invoke(...args: string[]) {
  const argv = process.argv;
  const exitCode = process.exitCode;
  let stdout = "";
  let stderr = "";
  const output = vi.spyOn(process.stdout, "write").mockImplementation((value) => {
    stdout += String(value);
    return true;
  });
  const errors = vi.spyOn(process.stderr, "write").mockImplementation((value) => {
    stderr += String(value);
    return true;
  });
  try {
    process.argv = [...argv.slice(0, 2), ...args];
    process.exitCode = 0;
    // Load the entrypoint after argv and terminal output have been isolated.
    vi.resetModules();
    await import("../../../scripts/mock-clouddragon/cli.mjs");
    return { stdout, stderr, status: process.exitCode };
  } finally {
    process.argv = argv;
    process.exitCode = exitCode ?? 0;
    output.mockRestore();
    errors.mockRestore();
  }
}

async function read<T>(...args: string[]): Promise<T> {
  const result = await invoke("--compact", ...args);
  expect(result.status, result.stderr).toBe(0);
  expect(result.stderr).toBe("");
  const envelope: { ok: boolean; data: T } = JSON.parse(result.stdout);
  expect(envelope.ok).toBe(true);
  return envelope.data;
}

async function reject(status: number, type: string, message: string, ...args: string[]) {
  const result = await invoke(...args);
  expect(result.stdout).toBe("");
  expect(result.status).toBe(status);
  expect(JSON.parse(result.stderr)).toEqual({ ok: false, error: { type, message } });
}
