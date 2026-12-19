// @vitest-environment jsdom
import { act, type ReactElement } from "react";
import { render } from "../support/render.js";

/** Capture the latest hook result on every render; rerender swaps hook props in-place. */
export function renderHook<TProps, TResult>(
  useHook: (props: TProps) => TResult,
  initialProps: TProps,
  wrapper?: (node: ReactElement) => ReactElement,
) {
  const box: { current: TResult | undefined } = { current: undefined };
  function Probe({ props }: { props: TProps }) {
    box.current = useHook(props);
    return null;
  }
  const renderNode = (props: TProps) => {
    const probe = <Probe props={props} />;
    return wrapper ? wrapper(probe) : probe;
  };
  const rendered = render(renderNode(initialProps));
  return {
    ...rendered,
    box,
    rerenderProps(next: TProps) {
      rendered.rerender(renderNode(next));
    },
    current(): TResult {
      if (box.current === undefined) throw new Error("hook never rendered");
      return box.current;
    },
  };
}

/** Drain queued microtasks (promise continuations) inside act. */
export async function flush(rounds = 6): Promise<void> {
  await act(async () => {
    for (let index = 0; index < rounds; index += 1) {
      await Promise.resolve();
    }
  });
}

export { act };
