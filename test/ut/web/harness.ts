import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";

export function deferred<T>() {
  return Promise.withResolvers<T>();
}

/** 让已排队的微任务与 React 更新在 act 内落定。 */
export async function flush(times = 4): Promise<void> {
  for (let index = 0; index < times; index += 1) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

export interface HookHarness<Props, Result> {
  readonly result: Result;
  latest: () => Result;
  rerender: (props: Props) => void;
  unmount: () => void;
  container: HTMLDivElement;
}

export function renderHook<Props, Result>(
  useHook: (props: Props) => Result,
  initialProps: Props,
): HookHarness<Props, Result> {
  const container = document.createElement("div");
  document.body.append(container);
  const root: Root = createRoot(container);
  let props = initialProps;
  let latest: Result | undefined;
  let unmounted = false;
  function Probe() {
    latest = useHook(props);
    return null;
  }
  const render = () => {
    act(() => {
      root.render(createElement(Probe));
    });
  };
  render();
  const current = (): Result => {
    if (latest === undefined) throw new Error("hook did not render");
    return latest;
  };
  return {
    get result(): Result {
      return current();
    },
    latest: current,
    rerender(next: Props) {
      props = next;
      render();
    },
    unmount() {
      if (unmounted) return;
      unmounted = true;
      act(() => {
        root.unmount();
      });
      container.remove();
    },
    container,
  };
}

/** 在 act 内调用一段可能触发状态更新的逻辑。 */
export async function actCall<T>(run: () => T | Promise<T>): Promise<T> {
  let value!: T;
  await act(async () => {
    value = await run();
  });
  return value;
}
