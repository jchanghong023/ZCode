// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "bun:test";
import { writeClipboardText } from "../../../packages/web/src/platform/writeClipboardText.js";

function setClipboard(value: unknown): void {
  Object.defineProperty(navigator, "clipboard", {
    value,
    configurable: true,
    writable: true,
  });
}

function stubExecCommand(implementation: (command: string) => boolean) {
  const fn = vi.fn(implementation);
  Object.defineProperty(document, "execCommand", {
    value: fn,
    configurable: true,
    writable: true,
  });
  return fn;
}

function temporaryTextareas(): HTMLTextAreaElement[] {
  return [...document.querySelectorAll("textarea")];
}

beforeEach(() => {
  document.body.replaceChildren();
  window.getSelection()?.removeAllRanges();
});

afterEach(() => {
  Reflect.deleteProperty(navigator, "clipboard");
  Reflect.deleteProperty(document, "execCommand");
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

describe("writeClipboardText 剪贴板 API 路径", () => {
  it("安全上下文直接经 Clipboard API 写入，不触碰文档选区回退", async () => {
    const writeText = vi.fn(async (_text: string) => undefined);
    setClipboard({ writeText });
    const execCommand = stubExecCommand(() => true);

    await writeClipboardText("hello 世界");

    expect(writeText).toHaveBeenCalledTimes(1);
    expect(writeText).toHaveBeenCalledWith("hello 世界");
    expect(execCommand).not.toHaveBeenCalled();
    expect(temporaryTextareas()).toEqual([]);
  });

  it("Clipboard API 拒绝时原样抛出，不用回退伪造成功", async () => {
    const failure = new Error("NotAllowedError");
    const writeText = vi.fn(async (_text: string) => {
      throw failure;
    });
    setClipboard({ writeText });
    const execCommand = stubExecCommand(() => true);

    await expect(writeClipboardText("secret")).rejects.toBe(failure);
    expect(execCommand).not.toHaveBeenCalled();
    expect(temporaryTextareas()).toEqual([]);
  });

  it("clipboard 对象存在但 writeText 不可用时走回退路径", async () => {
    setClipboard({});
    const execCommand = stubExecCommand(() => true);

    await writeClipboardText("fallback");

    expect(execCommand).toHaveBeenCalledWith("copy");
    expect(temporaryTextareas()).toEqual([]);
  });
});

describe("writeClipboardText 非安全上下文回退", () => {
  it("无 Clipboard API 时用临时只读 textarea 复制并随即移除", async () => {
    setClipboard(undefined);
    let seen: { value: string; readOnly: boolean; style: string; focused: boolean } | undefined;
    const execCommand = stubExecCommand(() => {
      const field = temporaryTextareas()[0]!;
      seen = {
        value: field.value,
        readOnly: field.readOnly,
        style: field.style.cssText,
        focused: document.activeElement === field,
      };
      return true;
    });

    await writeClipboardText("行一\n行二");

    expect(execCommand).toHaveBeenCalledTimes(1);
    expect(seen?.value).toBe("行一\n行二");
    expect(seen?.readOnly).toBe(true);
    expect(seen?.focused).toBe(true);
    expect(seen?.style).toContain("position: fixed");
    expect(seen?.style).toContain("opacity: 0");
    expect(temporaryTextareas()).toEqual([]);
  });

  it("复制后恢复原输入框的焦点与选区方向", async () => {
    setClipboard(undefined);
    const input = document.createElement("input");
    input.value = "abcdef";
    document.body.append(input);
    input.focus();
    input.setSelectionRange(2, 5, "forward");
    stubExecCommand(() => true);

    await writeClipboardText("copied");

    expect(document.activeElement).toBe(input);
    expect(input.selectionStart).toBe(2);
    expect(input.selectionEnd).toBe(5);
    expect(input.selectionDirection).toBe("forward");
    expect(temporaryTextareas()).toEqual([]);
  });

  it("原焦点不是输入框时恢复文档选区", async () => {
    setClipboard(undefined);
    const first = document.createElement("p");
    first.textContent = "第一段";
    document.body.append(first);
    const selection = window.getSelection()!;
    const range = document.createRange();
    range.selectNodeContents(first);
    selection.addRange(range);
    stubExecCommand(() => true);

    await writeClipboardText("both");

    expect(selection.rangeCount).toBe(1);
    expect(selection.getRangeAt(0).toString()).toBe("第一段");
    expect(temporaryTextareas()).toEqual([]);
  });

  it("execCommand 返回 false 时拒绝并仍然清理与恢复", async () => {
    setClipboard(undefined);
    const input = document.createElement("input");
    input.value = "keep me";
    document.body.append(input);
    input.focus();
    input.setSelectionRange(4, 7);
    stubExecCommand(() => false);

    await expect(writeClipboardText("copied")).rejects.toThrow("Clipboard copy was rejected");

    expect(document.activeElement).toBe(input);
    expect(input.selectionStart).toBe(4);
    expect(input.selectionEnd).toBe(7);
    expect(temporaryTextareas()).toEqual([]);
  });

  it("当前焦点为 textarea 时同样恢复其选区", async () => {
    setClipboard(undefined);
    const area = document.createElement("textarea");
    area.value = "0123456789";
    document.body.append(area);
    area.focus();
    area.setSelectionRange(3, 6, "backward");
    stubExecCommand(() => true);

    await writeClipboardText("x");

    expect(document.activeElement).toBe(area);
    expect(area.selectionStart).toBe(3);
    expect(area.selectionEnd).toBe(6);
    expect(area.selectionDirection).toBe("backward");
  });

  it("空字符串也经回退路径派发复制命令", async () => {
    setClipboard(undefined);
    let seenValue: string | undefined;
    stubExecCommand(() => {
      seenValue = temporaryTextareas()[0]?.value;
      return true;
    });

    await writeClipboardText("");

    expect(seenValue).toBe("");
    expect(temporaryTextareas()).toEqual([]);
  });
});
