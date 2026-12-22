import { afterEach, beforeEach, vi } from "bun:test";
import { act } from "react";

export function installJsdomResizeObserver() {
  beforeEach(() => {
    if (!globalThis.ResizeObserver) {
      vi.stubGlobal(
        "ResizeObserver",
        class {
          observe() {}
          unobserve() {}
          disconnect() {}
        },
      );
    }
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });
}

export async function expectToast(assertToast: (text: string) => void) {
  await vi.waitFor(async () => {
    await act(async () => {
      const frame = Promise.withResolvers<number>();
      requestAnimationFrame(frame.resolve);
      await frame.promise;
    });
    assertToast(document.querySelector("#zcode-toast-host")?.textContent ?? "");
  });
}
