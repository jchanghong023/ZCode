import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { onTestFinished } from "bun:test";

/** 在同一棵树上更新 props，保留用户输入；测试结束时连同 portal 和 effect 一起卸载。 */
export function render(node: ReactNode) {
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const globals = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
  const previous = globals.IS_REACT_ACT_ENVIRONMENT;
  globals.IS_REACT_ACT_ENVIRONMENT = true;
  let mounted = true;
  function unmount() {
    if (!mounted) return;
    mounted = false;
    try {
      act(() => root.unmount());
    } finally {
      container.remove();
    }
  }
  onTestFinished(() => {
    try {
      unmount();
    } finally {
      if (previous === undefined) delete globals.IS_REACT_ACT_ENVIRONMENT;
      else globals.IS_REACT_ACT_ENVIRONMENT = previous;
    }
  });
  function rerender(next: ReactNode) {
    act(() => root.render(next));
  }
  rerender(node);
  return { container, rerender, unmount };
}
