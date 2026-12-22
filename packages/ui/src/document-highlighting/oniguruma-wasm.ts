import wasmUrl from "shiki/onig.wasm" with { type: "file" };

let compiledWasm: Promise<WebAssembly.Module> | undefined;

// Web 构建把 shiki/onig.wasm 解析为同源带哈希资产。Shiki engine 的 loadWasm 只调用一次
// 并永久缓存其结果；因此把可重试的 fetch/预编译放在它之前，失败不写成 engine 的拒绝，
// 下一次正常触发可重新加载，成功则只编译一次。
export function prepareOnigurumaWasm(): Promise<WebAssembly.Module> {
  if (!compiledWasm) {
    const pending = (async () => {
      const response = await fetch(wasmUrl);
      if (!response.ok) {
        throw new Error(`[document-highlighting] WASM 加载失败: ${response.status}`);
      }
      return WebAssembly.compile(await response.arrayBuffer());
    })();
    compiledWasm = pending;
    void pending.catch(() => {
      // 拒绝不驻留；后续正常触发可重新 fetch/预编译，不新增定时任务。
      if (compiledWasm === pending) compiledWasm = undefined;
    });
  }
  return compiledWasm;
}

// 与 Shiki 的 instantiator 签名一致；预编译 Module 后 instantiate 直接返回 Instance，
// engine 仍独占一次性 loadWasm 缓存。
export default async function instantiateOniguruma(
  imports: WebAssembly.Imports | undefined,
): Promise<WebAssembly.Instance> {
  return WebAssembly.instantiate(await prepareOnigurumaWasm(), imports);
}
