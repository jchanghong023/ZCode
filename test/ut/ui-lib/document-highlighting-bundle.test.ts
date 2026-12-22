import { afterEach, expect, it, vi } from "bun:test";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("传入自定义 WASM loader 时不再预取同源资产", async () => {
  vi.resetModules();
  const fetchMock = vi.fn().mockRejectedValue(new Error("offline"));
  vi.stubGlobal("fetch", fetchMock);
  const customLoader = vi.fn().mockRejectedValue(new Error("custom-loader"));
  const { createOnigurumaEngine } =
    await import("../../../packages/ui/src/document-highlighting/bundle.js");

  await expect(createOnigurumaEngine(customLoader)).rejects.toThrow("custom-loader");
  expect(fetchMock).not.toHaveBeenCalled();
  expect(customLoader).toHaveBeenCalledTimes(1);
});
