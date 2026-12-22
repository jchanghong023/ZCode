// @vitest-environment jsdom
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "bun:test";
import type { ZCodeTaskSnapshotToolFieldRef } from "../../../packages/shared/src/index.js";
import { ToolSnapshotFieldNotice } from "../../../packages/ui/src/ToolCallBlocks/ToolSnapshotFieldNotice.js";
import {
  readToolCallProgress,
  TID_TOOL_CALL_PROGRESS,
  ToolCallProgressIndicator,
} from "../../../packages/ui/src/ToolCallBlocks/ToolCallProgressIndicator.js";
import {
  ToolPresentationCapabilitiesProvider,
  useToolPresentationCapabilities,
} from "../../../packages/ui/src/ToolCallBlocks/presentationCapabilities.js";
import { buttonByLabel, click, deferred, flush, mount, textOf } from "./harness.js";

afterEach(() => {
  vi.useRealTimers();
});

function ref(patch: Partial<ZCodeTaskSnapshotToolFieldRef> = {}): ZCodeTaskSnapshotToolFieldRef {
  return {
    field: "output",
    refId: "r1",
    hash: "h1",
    previewBytes: 512,
    fullBytes: 2048,
    ...patch,
  };
}

describe("ToolSnapshotFieldNotice", () => {
  it("空 refs 或无加载回调时不渲染任何提示", () => {
    const empty = mount(
      <ToolSnapshotFieldNotice refs={[]} onLoadFullToolCallFields={() => true} />,
    );
    expect(textOf(empty.container).trim()).toBe("");
    const noHandler = mount(<ToolSnapshotFieldNotice refs={[ref()]} />);
    expect(textOf(noHandler.container).trim()).toBe("");
  });

  it("汇总字段数与预览/完整字节（B、KB、MB 三档），点击成功后回调一次", async () => {
    const onLoad = vi.fn(async () => true);
    const view = mount(
      <ToolSnapshotFieldNotice
        refs={[
          ref({ previewBytes: 512, fullBytes: 1024 * 1024 + 512 * 1024 }),
          ref({ refId: "r2", field: "input", previewBytes: 512, fullBytes: 512 * 1024 }),
        ]}
        onLoadFullToolCallFields={onLoad}
      />,
    );
    // preview=1024B 显示为 1 KB；full=1.5MB+512KB = 2 MB（保留一位小数口径下为 2）
    expect(textOf(view.container)).toContain("2 个字段被裁剪");
    expect(textOf(view.container)).toContain("1 KB");
    expect(textOf(view.container)).toContain("2 MB");
    await click(buttonByLabel(view.container, "加载完整工具数据"));
    await flush();
    expect(onLoad).toHaveBeenCalledTimes(1);
    // 成功（非 false）后恢复普通按钮文案
    expect(buttonByLabel(view.container, "加载完整工具数据")).toBeTruthy();
  });

  it("小字节按 B 显示；回调返回 false 或抛错后按钮变重试，再次点击可成功恢复", async () => {
    const small = mount(
      <ToolSnapshotFieldNotice
        refs={[ref({ previewBytes: 100, fullBytes: 900 })]}
        onLoadFullToolCallFields={() => true}
      />,
    );
    expect(textOf(small.container)).toContain("100 B");
    expect(textOf(small.container)).toContain("900 B");

    let attempt = 0;
    const onLoad = vi.fn(async () => {
      attempt += 1;
      if (attempt === 1) return false;
      if (attempt === 2) throw new Error("net down");
      return true;
    });
    const view = mount(
      <ToolSnapshotFieldNotice refs={[ref()]} onLoadFullToolCallFields={onLoad} />,
    );
    await click(buttonByLabel(view.container, "加载完整工具数据"));
    await flush();
    expect(buttonByLabel(view.container, "加载失败，重试")).toBeTruthy();

    await click(buttonByLabel(view.container, "加载失败，重试"));
    await flush();
    expect(buttonByLabel(view.container, "加载失败，重试")).toBeTruthy();

    await click(buttonByLabel(view.container, "加载失败，重试"));
    await flush();
    expect(onLoad).toHaveBeenCalledTimes(3);
    expect(buttonByLabel(view.container, "加载完整工具数据")).toBeTruthy();
  });

  it("加载中按钮禁用并显示加载文案+旋转图标，完成后恢复", async () => {
    const pending = deferred<boolean>();
    const onLoad = vi.fn(() => pending.promise);
    const view = mount(
      <ToolSnapshotFieldNotice refs={[ref()]} onLoadFullToolCallFields={onLoad} />,
    );
    const originalClick = buttonByLabel(view.container, "加载完整工具数据");
    await act(async () => {
      originalClick.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    });
    const loadingBtn = buttonByLabel(view.container, "正在加载...");
    expect(loadingBtn.disabled).toBe(true);
    expect(loadingBtn.querySelector(".animate-spin")).toBeTruthy();
    pending.resolve(true);
    await flush();
    expect(buttonByLabel(view.container, "加载完整工具数据").disabled).toBe(false);
  });

  it("同步返回 void/false 的回调同样收口（false 变重试）", async () => {
    const view = mount(
      <ToolSnapshotFieldNotice refs={[ref()]} onLoadFullToolCallFields={() => false} />,
    );
    await click(buttonByLabel(view.container, "加载完整工具数据"));
    await flush();
    expect(buttonByLabel(view.container, "加载失败，重试")).toBeTruthy();
  });
});

describe("ToolCallProgressIndicator 与 readToolCallProgress", () => {
  it("有 fraction 时为确定进度条：aria-valuenow + 百分比宽度 + data-fraction", () => {
    const view = mount(
      <ToolCallProgressIndicator progress={{ fraction: 0.426, message: "下载中", updatedAt: 1 }} />,
    );
    const bar = view.container.querySelector(`[data-testid="${TID_TOOL_CALL_PROGRESS}"]`);
    expect(bar?.getAttribute("role")).toBe("progressbar");
    expect(bar?.getAttribute("aria-valuenow")).toBe("0.426");
    expect(bar?.getAttribute("data-fraction")).toBe("0.426");
    expect(textOf(view.container)).toContain("下载中");
    const fill = [...view.container.querySelectorAll("span")].find((s) =>
      (s.getAttribute("style") ?? "").includes("width: 43%"),
    );
    expect(fill).toBeTruthy();
  });

  it("无 fraction 时为不确定扫光且无 aria-valuenow；无 message 时不渲染消息", () => {
    const view = mount(<ToolCallProgressIndicator progress={{ updatedAt: 2 }} />);
    const bar = view.container.querySelector(`[data-testid="${TID_TOOL_CALL_PROGRESS}"]`);
    expect(bar?.hasAttribute("aria-valuenow")).toBe(false);
    expect(bar?.hasAttribute("data-fraction")).toBe(false);
    expect(view.container.querySelector(".tool-call-progress-indeterminate")).toBeTruthy();
  });

  it("fraction=0 与=1 两端都渲染确定条（0% / 100%）", () => {
    const zero = mount(<ToolCallProgressIndicator progress={{ fraction: 0, updatedAt: 3 }} />);
    expect(textOf(zero.container)).toBeTruthy();
    expect(
      zero.container.querySelector('[role="progressbar"]')?.getAttribute("aria-valuenow"),
    ).toBe("0");
    const full = mount(
      <ToolCallProgressIndicator progress={{ fraction: 1, message: "完成", updatedAt: 4 }} />,
    );
    expect(
      full.container.querySelector('[role="progressbar"]')?.getAttribute("data-fraction"),
    ).toBe("1.000");
    expect(textOf(full.container)).toContain("完成");
  });

  it("readToolCallProgress 只接受合法 progress：非对象/缺失/越界 fraction/缺 updatedAt 均返回 null", () => {
    expect(readToolCallProgress(null)).toBeNull();
    expect(readToolCallProgress(undefined)).toBeNull();
    expect(readToolCallProgress("progress")).toBeNull();
    expect(readToolCallProgress({})).toBeNull();
    expect(readToolCallProgress({ progress: { fraction: 0.5 } })).toBeNull(); // 缺 updatedAt
    expect(readToolCallProgress({ progress: { fraction: 1.5, updatedAt: 1 } })).toBeNull(); // 越界
    expect(readToolCallProgress({ progress: { fraction: -0.1, updatedAt: 1 } })).toBeNull();
    expect(readToolCallProgress({ progress: "x" })).toBeNull();
    const ok = readToolCallProgress({ progress: { fraction: 0.25, message: "m", updatedAt: 9 } });
    expect(ok).toMatchObject({ fraction: 0.25, message: "m", updatedAt: 9 });
    const noFrac = readToolCallProgress({ progress: { message: "m2", updatedAt: 10 } });
    expect(noFrac?.message).toBe("m2");
    expect(noFrac?.fraction).toBeUndefined();
  });
});

describe("ToolPresentationCapabilities 上下文", () => {
  function Probe() {
    const caps = useToolPresentationCapabilities();
    const reader = caps.readMediaPreview ? "has-reader" : "no-reader";
    const url = caps.resourceUrl?.("ref-1");
    return (
      <span>
        {reader}:{url ?? "no-url"}
      </span>
    );
  }

  it("Provider 缺省时读到空能力（图片走纯文本提示路径）", () => {
    const view = mount(<Probe />);
    expect(textOf(view.container)).toContain("no-reader:no-url");
  });

  it("Provider 注入后 reader/resourceUrl 原样透传", async () => {
    const readMediaPreview = vi.fn(async (_path: string) => ({
      mediaType: "image/png",
      dataBase64: "AA",
    }));
    const view = mount(
      <ToolPresentationCapabilitiesProvider
        value={{ readMediaPreview, resourceUrl: (r) => `res://${r}` }}
      >
        <Probe />
      </ToolPresentationCapabilitiesProvider>,
    );
    expect(textOf(view.container)).toContain("has-reader:res://ref-1");
    await readMediaPreview("/ws/x.png");
    expect(readMediaPreview).toHaveBeenCalledWith("/ws/x.png");
  });
});
