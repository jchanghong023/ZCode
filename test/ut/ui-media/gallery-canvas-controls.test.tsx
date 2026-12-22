// @vitest-environment jsdom
import { act } from "react";
import { beforeEach, describe, expect, it, vi } from "bun:test";
import { render } from "../support/render.js";

const flowState = vi.hoisted(() => ({
  reactFlowProps: [] as Array<Record<string, unknown>>,
  backgrounds: [] as Array<Record<string, unknown>>,
  controlsProps: [] as Array<Record<string, unknown>>,
  controlsChildren: [] as unknown[],
}));

vi.mock("@xyflow/react", () => ({
  ReactFlow: (props: Record<string, unknown>) => {
    flowState.reactFlowProps.push(props);
    const children = props.children as React.ReactNode;
    return <div data-testid="react-flow">{children}</div>;
  },
  Background: (props: Record<string, unknown>) => {
    flowState.backgrounds.push(props);
    return <div data-testid="flow-background" />;
  },
  Controls: (props: Record<string, unknown>) => {
    flowState.controlsProps.push(props);
    flowState.controlsChildren.push(props.children);
    return <div data-testid="flow-controls" />;
  },
}));

import { ImageThumbnailGallery } from "../../../packages/ui/src/components/ai-elements/image-thumbnail-gallery.js";
import { Canvas } from "../../../packages/ui/src/components/ai-elements/canvas.js";
import { Controls } from "../../../packages/ui/src/components/ai-elements/controls.js";

beforeEach(() => {
  flowState.reactFlowProps.length = 0;
  flowState.backgrounds.length = 0;
  flowState.controlsProps.length = 0;
  flowState.controlsChildren.length = 0;
});

describe("ImageThumbnailGallery", () => {
  it("groups thumbnails into the responsive grid layout by default", () => {
    const onClick = vi.fn();
    const { container } = render(
      <ImageThumbnailGallery data-testid="gallery" onClick={onClick}>
        <span>thumb-a</span>
        <span>thumb-b</span>
      </ImageThumbnailGallery>,
    );
    const gallery = container.querySelector('[data-testid="gallery"]');
    expect(gallery?.textContent).toContain("thumb-a");
    expect(gallery?.textContent).toContain("thumb-b");
    expect(gallery?.className).toContain("grid");
    expect(gallery?.className).toContain("sm:grid-cols-2");
    act(() => {
      gallery?.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    });
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("uses contents layout when grouping is disabled and merges custom classes", () => {
    const { container } = render(
      <ImageThumbnailGallery grouped={false} className="custom-gap">
        <span>inline-thumb</span>
      </ImageThumbnailGallery>,
    );
    const gallery = container.querySelector("div");
    expect(gallery?.className).toContain("contents");
    expect(gallery?.className).toContain("custom-gap");
    expect(gallery?.className).not.toContain("grid-cols-1");
  });
});

describe("Canvas defaults", () => {
  it("configures ReactFlow with the chat-friendly interaction defaults and sidebar background", () => {
    const { container } = render(
      <Canvas nodes={[]} edges={[]}>
        <span>flow-child</span>
      </Canvas>,
    );
    expect(container.textContent).toContain("flow-child");
    const props = flowState.reactFlowProps.at(-1) ?? {};
    expect(props.deleteKeyCode).toEqual(["Backspace", "Delete"]);
    expect(props.fitView).toBe(true);
    expect(props.panOnDrag).toBe(false);
    expect(props.panOnScroll).toBe(true);
    expect(props.selectionOnDrag).toBe(true);
    expect(props.zoomOnDoubleClick).toBe(false);
    expect(props.nodes).toEqual([]);
    expect(flowState.backgrounds.at(-1)?.bgColor).toBe("var(--color-sidebar)");
  });

  it("lets explicit caller props override the defaults", () => {
    render(<Canvas panOnDrag zoomOnDoubleClick={false} panOnScroll={false} />);
    const props = flowState.reactFlowProps.at(-1) ?? {};
    expect(props.panOnDrag).toBe(true);
    expect(props.panOnScroll).toBe(false);
  });
});

describe("Controls wrapper", () => {
  it("applies the compact card styling and forwards extra props and class names", () => {
    render(<Controls className="mine" position="bottom-right" />);
    const props = flowState.controlsProps.at(-1) ?? {};
    expect(String(props.className)).toContain("rounded-md");
    expect(String(props.className)).toContain("bg-card");
    expect(String(props.className)).toContain("mine");
    expect(props.position).toBe("bottom-right");
  });

  it("renders children through the primitive", () => {
    const { container } = render(<Controls>ctl</Controls>);
    expect(container.querySelector('[data-testid="flow-controls"]')).not.toBeNull();
    expect(flowState.controlsChildren.at(-1)).toBe("ctl");
  });
});
