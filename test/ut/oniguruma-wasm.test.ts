import { afterEach, expect, it, vi } from "vitest";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("同源 WASM 加载失败不驻留，下一次正常触发重新 fetch 并只成功编译一次", async () => {
  vi.resetModules();
  const fetchMock = vi
    .fn()
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce({ ok: true, arrayBuffer: async () => new ArrayBuffer(0) });
  vi.stubGlobal("fetch", fetchMock);
  const compile = vi
    .spyOn(WebAssembly, "compile")
    .mockResolvedValue({} as WebAssembly.Module);

  const { prepareOnigurumaWasm } = await import(
    "../../packages/ui/src/document-highlighting/oniguruma-wasm.js"
  );

  await expect(prepareOnigurumaWasm()).rejects.toThrow("offline");
  const compiled = await prepareOnigurumaWasm();
  expect(compiled).toBeDefined();
  expect(fetchMock).toHaveBeenCalledTimes(2);
  expect(compile).toHaveBeenCalledTimes(1);
  // 成功后的模块被复用，不再重复 fetch/编译。
  expect(await prepareOnigurumaWasm()).toBe(compiled);
  expect(fetchMock).toHaveBeenCalledTimes(2);
});
