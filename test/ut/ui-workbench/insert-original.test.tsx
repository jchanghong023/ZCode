// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "bun:test";
import { render } from "../support/render.js";
import { AIReqInsertOriginalButton } from "../../../packages/ui/src/aireq/conversation/AIReqInsertOriginalButton.js";
import type { ComposerToolsPort } from "../../../packages/ui/src/v4/ConversationComposer.js";
import type { AIReqRequirementDetails } from "../../../packages/ui/src/aireq/contract.js";
import {
  Providers,
  buttonByLabel,
  click,
  deferred,
  flush,
  initEmployee,
  makeSource,
  polyfillDom,
  type FakeSource,
} from "./helpers.js";

polyfillDom();
initEmployee();

const toastMock = vi.hoisted(() => ({ toast: vi.fn() }));
vi.mock("../../../packages/ui/src/components/ui/toast.js", () => ({ toast: toastMock.toast }));

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  toastMock.toast.mockClear();
});

function makePort(overrides: Partial<ComposerToolsPort> = {}): ComposerToolsPort {
  return {
    disabled: false,
    appendText: vi.fn(() => true),
    addFiles: vi.fn((files: File[]) => files.map(() => "added")),
    focusInput: vi.fn(),
    ...overrides,
  };
}

function setup(
  options: {
    description?: string;
    port?: ComposerToolsPort;
    irId?: string;
    irTitle?: string;
    source?: FakeSource;
  } = {},
) {
  const source = options.source ?? makeSource();
  if (options.description !== undefined) {
    vi.mocked(source.readRequirementDetails).mockResolvedValue({
      description: options.description,
      fields: [],
      operationHistory: [],
    });
  }
  const port = options.port ?? makePort();
  const irId = options.irId ?? "IR001";
  const irTitle = options.irTitle ?? "导出记录";
  const tree = (nextIrId = irId, nextPort = port) => (
    <Providers source={source}>
      <AIReqInsertOriginalButton
        projectId="project-a"
        irId={nextIrId}
        irTitle={irTitle}
        port={nextPort}
      />
    </Providers>
  );
  const view = render(tree());
  return { ...view, source, port, tree };
}

describe("AIReqInsertOriginalButton", () => {
  it("inserts heading plus original text, focuses the composer, and reads the current IR", async () => {
    const { port, source } = setup({ description: "第一行\n\n第二段原文。" });
    await click(buttonByLabel(document.body, "插入云龙原文"));
    await flush(4);
    expect(source.readRequirementDetails).toHaveBeenCalledWith({
      projectId: "project-a",
      irId: "IR001",
    });
    expect(port.appendText).toHaveBeenCalledWith("IR001 · 导出记录\n\n第一行\n\n第二段原文。");
    expect(port.addFiles).toHaveBeenCalledWith([]);
    expect(port.focusInput).toHaveBeenCalledTimes(1);
    expect(toastMock.toast).not.toHaveBeenCalled();
  });

  it("uses the bare IR id as heading when the title is empty and warns when there is no body", async () => {
    const { port } = setup({ description: "", irTitle: "" });
    await click(buttonByLabel(document.body, "插入云龙原文"));
    await flush(4);
    expect(port.appendText).toHaveBeenCalledWith("IR001");
    expect(toastMock.toast).toHaveBeenCalledWith("已插入 IR 信息。云龙原文暂无正文。", {
      variant: "warning",
      position: "bottom-center",
    });
    expect(port.focusInput).toHaveBeenCalledTimes(1);
  });

  it("shows pending state, ignores second clicks, then settles after the read resolves", async () => {
    const gate = deferred<AIReqRequirementDetails>();
    const source = makeSource();
    vi.mocked(source.readRequirementDetails).mockReturnValue(gate.promise);
    const { port } = setup({ source });
    const button = buttonByLabel(document.body, "插入云龙原文");
    await click(button);
    await flush(1);
    expect(button.textContent).toContain("正在插入…");
    expect(button.getAttribute("aria-disabled")).toBe("true");
    await click(button);
    expect(source.readRequirementDetails).toHaveBeenCalledTimes(1);
    gate.resolve({ description: "迟到正文", fields: [], operationHistory: [] });
    await flush(4);
    expect(port.appendText).toHaveBeenCalledWith(expect.stringContaining("迟到正文"));
    expect(buttonByLabel(document.body, "插入云龙原文").textContent).not.toContain("正在插入…");
  });

  it("never reads when the composer port is disabled", async () => {
    const port = makePort({ disabled: true });
    const { source } = setup({ port, description: "正文" });
    const button = buttonByLabel(document.body, "插入云龙原文");
    expect(button.getAttribute("aria-disabled")).toBe("true");
    await click(button);
    await flush(2);
    expect(source.readRequirementDetails).not.toHaveBeenCalled();
    expect(port.appendText).not.toHaveBeenCalled();
  });

  it("reports a read failure through toast and restores the button", async () => {
    const source = makeSource();
    vi.mocked(source.readRequirementDetails).mockRejectedValue(new Error("cloud down"));
    const { port } = setup({ source });
    await click(buttonByLabel(document.body, "插入云龙原文"));
    await flush(4);
    expect(toastMock.toast).toHaveBeenCalledWith("云龙原文插入失败，请重试。", {
      variant: "warning",
      position: "bottom-center",
    });
    expect(port.appendText).not.toHaveBeenCalled();
    expect(port.focusInput).not.toHaveBeenCalled();
    expect(buttonByLabel(document.body, "插入云龙原文").textContent).not.toContain("正在插入…");
  });

  it("reports composer-append refusal instead of silently dropping the original", async () => {
    const port = makePort({ appendText: vi.fn(() => false) });
    setup({ port, description: "正文" });
    await click(buttonByLabel(document.body, "插入云龙原文"));
    await flush(4);
    // The specific refusal reason is not a public message, so users see the generic fallback.
    expect(toastMock.toast).toHaveBeenCalledWith("云龙原文插入失败，请重试。", {
      variant: "warning",
      position: "bottom-center",
    });
    expect(port.addFiles).not.toHaveBeenCalled();
    expect(port.focusInput).not.toHaveBeenCalled();
  });

  it("warns about original images the composer could not take", async () => {
    const port = makePort({ addFiles: vi.fn(() => []) });
    const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3]);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(png, { headers: { "content-length": String(png.length) } })),
    );
    setup({ port, description: "正文\n\n![图](https://example.invalid/diagram.png)" });
    await click(buttonByLabel(document.body, "插入云龙原文"));
    await flush(6);
    expect(port.appendText).toHaveBeenCalledWith(expect.stringContaining("正文"));
    const added = vi.mocked(port.addFiles).mock.calls[0]?.[0] ?? [];
    expect(added).toHaveLength(1);
    expect(added[0]?.type).toBe("image/png");
    expect(added[0]?.name).toBe("yunlong-image-1.png");
    expect(toastMock.toast).toHaveBeenCalledWith("1 张云龙原图未能加入草稿。", {
      variant: "warning",
      position: "bottom-center",
    });
  });

  it("falls back to the server image read when downloading the original image fails", async () => {
    const port = makePort();
    const source = makeSource();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("network unreachable");
      }),
    );
    setup({ port, source, description: "正文\n\n![图](https://example.invalid/diagram.png)" });
    await click(buttonByLabel(document.body, "插入云龙原文"));
    await flush(6);
    expect(source.readRequirementImage).toHaveBeenCalledTimes(1);
    const added = vi.mocked(port.addFiles).mock.calls[0]?.[0] ?? [];
    expect(added).toHaveLength(1);
    expect(added[0]?.type).toBe("image/png");
    expect(port.focusInput).toHaveBeenCalledTimes(1);
    expect(toastMock.toast).not.toHaveBeenCalled();
  });

  it("aborts an in-flight insert when the target IR changes and discards its late result", async () => {
    const gate = deferred<AIReqRequirementDetails>();
    const source = makeSource();
    vi.mocked(source.readRequirementDetails).mockReturnValue(gate.promise);
    const { port, rerender, tree } = setup({ source });
    await click(buttonByLabel(document.body, "插入云龙原文"));
    await flush(1);
    rerender(tree("IR002"));
    await flush(2);
    // The new target must not inherit the old request's pending appearance.
    expect(buttonByLabel(document.body, "插入云龙原文").textContent).not.toContain("正在插入…");
    gate.resolve({ description: "旧 IR 正文", fields: [], operationHistory: [] });
    await flush(4);
    expect(port.appendText).not.toHaveBeenCalled();
    expect(source.readRequirementDetails).toHaveBeenCalledTimes(1);
  });
});
