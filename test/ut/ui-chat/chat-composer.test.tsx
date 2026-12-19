// @vitest-environment jsdom
import { act, useState, type ComponentProps } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  ChatComposer,
  ConfirmTeamExitDialog,
  DeleteChatButton,
} from "../../../packages/web/src/chat/ChatComposer.js";
import type { ChatAttachment, ChatDraft } from "../../../packages/web/src/chat/useChatInput.js";
import type { CommandAck } from "../../../packages/shared/src/zcode-protocol-v4/index.js";
import { render } from "../support/render.js";
import {
  ackFor,
  attachmentPickerCalls,
  deferred,
  editorProps,
  flush,
  makeFakeConnection,
  resetStubs,
  type SendRequestLike,
} from "./support.js";

// Deep-module mocks: the barrel re-export resolves to these files, so stubbing the
// specifier the product imports ("@zcode/ui/web-chat-view") does not intercept it.
vi.mock("@/prompt-editor/ChatPromptEditor.js", async (importOriginal) => {
  const stubs = await import("./support.js");
  return stubs.withOverrides(await importOriginal(), {
    ChatPromptEditor: stubs.StubChatPromptEditor,
  });
});
vi.mock("@/prompt-editor/ChatPromptActionMenu.js", async (importOriginal) => {
  const stubs = await import("./support.js");
  return stubs.withOverrides(await importOriginal(), {
    openAttachmentPicker: stubs.stubOpenAttachmentPicker,
  });
});

type ComposerProps = ComponentProps<typeof ChatComposer>;

const draftRef = { current: undefined as ((draft: ChatDraft) => void) | undefined };

function Harness(
  props: Partial<Omit<ComposerProps, "draft" | "setText" | "setFiles">> & {
    initialDraft?: ChatDraft;
  },
) {
  const [draft, setDraft] = useState<ChatDraft>(props.initialDraft ?? { text: "" });
  draftRef.current = setDraft;
  const setText = (text: string) => setDraft((current) => ({ ...current, text }));
  const setFiles = (update: (files: ChatAttachment[]) => ChatAttachment[]) =>
    setDraft((current) => ({ ...current, files: update(current.files ?? []) }));
  const {
    initialDraft: _ignored,
    send = vi.fn(),
    canSubmitText = () => true,
    disabled = false,
    workspacePath = "/proj",
    promptHistory = [],
    conversationCommands = [],
    ...rest
  } = props;
  return (
    <ChatComposer
      workspacePath={workspacePath}
      promptHistory={promptHistory}
      conversationCommands={conversationCommands}
      send={send}
      canSubmitText={canSubmitText}
      disabled={disabled}
      draft={draft}
      setText={setText}
      setFiles={setFiles}
      {...rest}
    />
  );
}

function textarea(): HTMLTextAreaElement {
  const el = document.querySelector<HTMLTextAreaElement>("textarea[data-testid='web-chat-input']");
  if (!el) throw new Error(`editor not found; body=${document.body.textContent?.slice(0, 300)}`);
  return el;
}

function typeText(text: string) {
  const area = textarea();
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
  act(() => {
    setter?.call(area, text);
    area.dispatchEvent(new InputEvent("input", { bubbles: true }));
  });
}

function click(el: Element | null | undefined) {
  if (!el) throw new Error("click target missing");
  act(() => {
    (el as HTMLElement).click();
  });
}

function byText(text: string): HTMLElement {
  const el = [...document.querySelectorAll<HTMLElement>("button")].find(
    (button) => button.textContent?.trim() === text,
  );
  if (!el)
    throw new Error(`button "${text}" not found; body=${document.body.textContent?.slice(0, 300)}`);
  return el;
}

function submitButton(): HTMLButtonElement {
  const el = document.querySelector<HTMLButtonElement>("button[data-stub-submit]");
  if (!el) throw new Error("submit button not found");
  return el;
}

beforeEach(() => {
  resetStubs();
  draftRef.current = undefined;
  localStorage.clear();
});

describe("ChatComposer typing and submit gate", () => {
  it("typing reaches the draft, empty draft cannot submit, and submitting does not clear the editor before the receipt", async () => {
    const send = vi.fn();
    render(<Harness send={send} />);
    expect(submitButton().disabled).toBe(true);

    typeText("你好，Agent");
    expect(submitButton().disabled).toBe(false);
    click(submitButton());
    await flush();
    expect(send).toHaveBeenCalledWith("你好，Agent");
    // ChatComposer returns false from onSubmit: clearing is the send receipt's job.
    expect(textarea().value).toBe("你好，Agent");
  });

  it("whitespace-only text without attachments is not submittable", () => {
    const send = vi.fn();
    render(<Harness send={send} />);
    typeText("   ");
    expect(submitButton().disabled).toBe(true);
    click(submitButton());
    expect(send).not.toHaveBeenCalled();
  });

  it("attachment-only draft submits empty text, and removing the chip disables submit again", async () => {
    const send = vi.fn();
    render(<Harness send={send} initialDraft={{ text: "", files: [new File(["a"], "a.txt")] }} />);
    expect(screen0("移除附件：a.txt")).toBeTruthy();
    expect(submitButton().disabled).toBe(false);
    click(submitButton());
    await flush();
    expect(send).toHaveBeenCalledWith("");

    click(document.querySelector('button[aria-label="移除附件：a.txt"]'));
    expect(document.querySelector('button[aria-label="移除附件：a.txt"]')).toBeNull();
    expect(submitButton().disabled).toBe(true);
  });

  it("disabled composer blocks submit even with text", () => {
    const send = vi.fn();
    render(<Harness send={send} disabled initialDraft={{ text: "ready" }} />);
    expect(submitButton().disabled).toBe(true);
    click(submitButton());
    expect(send).not.toHaveBeenCalled();
  });

  it("external draft replacement syncs into the editor (clear after send, restore after return)", () => {
    render(<Harness initialDraft={{ text: "first" }} />);
    // The mount-time sync effect pushes the initial draft into the editor.
    expect(textarea().value).toBe("first");

    act(() => draftRef.current?.({ text: "" }));
    expect(textarea().value).toBe("");

    act(() => draftRef.current?.({ text: "returned text" }));
    expect(textarea().value).toBe("returned text");
  });

  it("canSubmitText=false disables the button and rejects the submit callback without sending", () => {
    const send = vi.fn();
    render(<Harness send={send} canSubmitText={() => false} initialDraft={{ text: "blocked" }} />);
    expect(submitButton().disabled).toBe(true);
    const result = editorProps.current?.onSubmit?.("blocked");
    expect(result).toBe(false);
    expect(send).not.toHaveBeenCalled();
  });

  it("existing-session mode (directory undefined) submits, but a blank draft directory blocks the button", () => {
    const send = vi.fn();
    const { rerender } = render(<Harness send={send} initialDraft={{ text: "hi" }} />);
    expect(submitButton().disabled).toBe(false);

    rerender(<Harness send={send} directory="   " initialDraft={{ text: "hi" }} />);
    expect(submitButton().disabled).toBe(true);

    rerender(<Harness send={send} directory="/proj" initialDraft={{ text: "hi" }} />);
    expect(submitButton().disabled).toBe(false);
  });

  it("a sending receipt disables submit while the draft is still editable", () => {
    const send = vi.fn();
    render(<Harness send={send} initialDraft={{ text: "in flight", receipt: "sending" }} />);
    expect(submitButton().disabled).toBe(true);
    typeText("in flight + edit");
    expect(textarea().value).toBe("in flight + edit");
    expect(submitButton().disabled).toBe(true);
  });
});

function screen0(label: string): Element | null {
  return document.querySelector(`button[aria-label="${label}"]`);
}

describe("ChatComposer predictions, attachments and toolbar slots", () => {
  it("predictions are offered only for an empty, attachment-free, receipt-free draft; clicking one fills the editor", () => {
    const send = vi.fn();
    render(<Harness send={send} predictions={["继续写", "总结一下"]} />);
    click(document.querySelector("button[data-prediction='继续写']"));
    expect(textarea().value).toBe("继续写");
    expect(document.querySelector("button[data-prediction='总结一下']")).toBeNull();

    act(() => draftRef.current?.({ text: "", files: [new File(["a"], "a.txt")] }));
    expect(textarea().value).toBe("");
    expect(document.querySelector("button[data-prediction='继续写']")).toBeNull();

    click(screen0("移除附件：a.txt"));
    expect(document.querySelector("button[data-prediction='继续写']")).not.toBeNull();
  });

  it("predictions are hidden while the composer is disabled", () => {
    render(<Harness predictions={["继续写"]} disabled />);
    expect(document.querySelector("button[data-prediction='继续写']")).toBeNull();
  });

  it("file input change appends chosen files as removable chips and resets the input value", async () => {
    render(<Harness />);
    const input = document.querySelector<HTMLInputElement>('input[type="file"]');
    if (!input) throw new Error("file input missing");
    const chosen = new File(["hello"], "notes.md", { type: "text/markdown" });
    Object.defineProperty(input, "files", { value: [chosen], configurable: true });
    await act(async () => {
      input.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(screen0("移除附件：notes.md")).toBeTruthy();
    expect(input.value).toBe("");

    // Empty selection adds nothing.
    Object.defineProperty(input, "files", { value: [], configurable: true });
    await act(async () => {
      input.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(document.querySelectorAll('button[aria-label^="移除附件："]')).toHaveLength(1);
  });

  it("the 添加 action opens the attachment picker on the hidden input; camera capture appends a file chip", async () => {
    render(<Harness />);
    click(byText("添加"));
    expect(attachmentPickerCalls).toHaveLength(1);
    expect(attachmentPickerCalls[0]?.kind).toBe("file");
    expect(attachmentPickerCalls[0]?.input).toBe(document.querySelector('input[type="file"]'));

    click(byText("拍照"));
    await flush();
    expect(screen0("移除附件：photo.jpg")).toBeTruthy();
  });

  it("attachment sequence numbers are not required: ref attachments show their fileName and remove by identity", () => {
    const first = { ref: "r1", fileName: "same.txt", mime: "text/plain", bytes: 1 };
    const second = { ref: "r2", fileName: "same.txt", mime: "text/plain", bytes: 2 };
    render(<Harness initialDraft={{ text: "", files: [first, second] }} />);
    const chips = document.querySelectorAll('button[aria-label="移除附件：same.txt"]');
    expect(chips).toHaveLength(2);
    click(chips[0]);
    // Exactly one of the two same-named refs was removed.
    expect(document.querySelectorAll('button[aria-label="移除附件：same.txt"]')).toHaveLength(1);
  });

  it("team mode banner renders only when teamEnabled", () => {
    const { rerender } = render(<Harness />);
    expect(document.querySelector("[data-chat-team-mode]")).toBeNull();
    rerender(<Harness teamEnabled />);
    expect(document.querySelector("[data-chat-team-mode]")?.textContent).toContain("团队模式");
  });

  it("stop vs receipt-check slots follow draft/receipt state", () => {
    const stopButton = <button type="button">停止任务</button>;
    const submitControl = <button type="button">核对发送回执</button>;
    const send = vi.fn();

    // Text present, no receipt: only the submit-slot control (check) shows.
    const first = render(
      <Harness
        send={send}
        initialDraft={{ text: "x" }}
        stopButton={stopButton}
        submitControl={submitControl}
      />,
    );
    expect(byText("核对发送回执")).toBeTruthy();
    expect([...document.querySelectorAll("button")].some((b) => b.textContent === "停止任务")).toBe(
      false,
    );
    first.unmount();

    // Empty draft: stop takes the submit slot, check moves between actions.
    const second = render(
      <Harness send={send} stopButton={stopButton} submitControl={submitControl} />,
    );
    expect(byText("停止任务")).toBeTruthy();
    expect(byText("核对发送回执")).toBeTruthy();
    second.unmount();

    // Unknown receipt with text: both actions retained so the user can stop or verify.
    render(
      <Harness
        send={send}
        initialDraft={{ text: "x", receipt: "unknown" }}
        stopButton={stopButton}
        submitControl={submitControl}
      />,
    );
    expect(byText("停止任务")).toBeTruthy();
    expect(byText("核对发送回执")).toBeTruthy();
  });
});

describe("DeleteChatButton", () => {
  const target = { workspacePath: "/proj", workspaceIdentity: "proj:1", sessionId: "sess-1" };

  function DeleteHarness(props: {
    send?: (request: SendRequestLike) => Promise<CommandAck>;
    disabled?: boolean;
    revision?: number;
    onDeleted?: () => void;
  }) {
    const [fake] = useState(() => makeFakeConnection({ send: props.send }));
    const [error, setError] = useState("");
    return (
      <div>
        <DeleteChatButton
          connection={fake.connection}
          target={target}
          revision={props.revision ?? 5}
          disabled={props.disabled ?? false}
          setError={setError}
          onDeleted={props.onDeleted ?? (() => undefined)}
        />
        {error && <p role="alert">{error}</p>}
      </div>
    );
  }

  it("confirm sends deleteSession with the snapshot revision and reports deletion on acceptance", async () => {
    const onDeleted = vi.fn();
    render(<DeleteHarness onDeleted={onDeleted} />);
    click(screen0("删除会话"));
    expect(document.body.textContent).toContain("删除当前会话？");
    expect(document.body.textContent).toContain("无法撤销");

    click(byText("确认删除"));
    await flush();
    expect(onDeleted).toHaveBeenCalledTimes(1);
    // Dialog closed again.
    expect(document.body.textContent).not.toContain("将永久删除此会话");
  });

  it("cancel closes the dialog without sending any command", async () => {
    const send = vi.fn(async (request: SendRequestLike) => ackFor(request));
    const onDeleted = vi.fn();
    render(<DeleteHarness send={send} onDeleted={onDeleted} />);
    click(screen0("删除会话"));
    click(byText("取消"));
    await flush();
    expect(send).not.toHaveBeenCalled();
    expect(onDeleted).not.toHaveBeenCalled();
    expect(document.body.textContent).not.toContain("删除当前会话？");
  });

  it("rejected acknowledgement surfaces its message and keeps the session", async () => {
    const send = vi.fn(async (request: SendRequestLike) =>
      ackFor(request, { status: "rejected", message: "修订已过期，请刷新" }),
    );
    const onDeleted = vi.fn();
    render(<DeleteHarness send={send} onDeleted={onDeleted} revision={9} />);
    click(screen0("删除会话"));
    click(byText("确认删除"));
    await flush();
    expect(document.querySelector('[role="alert"]')?.textContent).toBe("修订已过期，请刷新");
    expect(onDeleted).not.toHaveBeenCalled();
    const request = send.mock.calls[0]?.[0] as SendRequestLike;
    expect(request.envelope.type).toBe("deleteSession");
    expect(request.envelope.sessionId).toBe("sess-1");
    expect(request.envelope.baseRevision).toBe(9);
  });

  it("thrown acknowledgement asks the user to refresh and verify", async () => {
    const send = vi.fn(async () => {
      throw new Error("socket gone");
    });
    render(<DeleteHarness send={send} />);
    click(screen0("删除会话"));
    click(byText("确认删除"));
    await flush();
    expect(document.querySelector('[role="alert"]')?.textContent).toBe(
      "暂时无法确认删除结果，请刷新后核对。",
    );
  });

  it("duplicate acknowledgement also counts as deleted", async () => {
    const send = vi.fn(async (request: SendRequestLike) =>
      ackFor(request, { status: "duplicate" }),
    );
    const onDeleted = vi.fn();
    render(<DeleteHarness send={send} onDeleted={onDeleted} />);
    click(screen0("删除会话"));
    click(byText("确认删除"));
    await flush();
    expect(onDeleted).toHaveBeenCalledTimes(1);
  });

  it("while a delete is in flight the confirm switches to deleting state and cancel/close are blocked", async () => {
    const gate = deferred<CommandAck>();
    let captured: SendRequestLike | undefined;
    const send = vi.fn(async (request: SendRequestLike) => {
      captured = request;
      return gate.promise;
    });
    const onDeleted = vi.fn();
    render(<DeleteHarness send={send} onDeleted={onDeleted} />);
    click(screen0("删除会话"));
    click(byText("确认删除"));
    await flush(2);
    expect(byText("删除中…")).toBeTruthy();
    expect((byText("删除中…") as HTMLButtonElement).disabled).toBe(true);

    click(byText("取消"));
    await flush(2);
    // Still open: onOpenChange is suppressed while deleting.
    expect(document.body.textContent).toContain("删除当前会话？");
    expect(send).toHaveBeenCalledTimes(1);

    await act(async () => {
      gate.resolve(ackFor(captured!));
    });
    await flush();
    expect(onDeleted).toHaveBeenCalledTimes(1);
  });

  it("disabled trigger cannot open the confirmation", () => {
    render(<DeleteHarness disabled />);
    const trigger = screen0("删除会话") as HTMLButtonElement | null;
    expect(trigger?.disabled).toBe(true);
    click(trigger);
    expect(document.body.textContent).not.toContain("删除当前会话？");
  });
});

describe("ConfirmTeamExitDialog", () => {
  it("renders the warning copy when open and nothing when closed", () => {
    const { rerender } = render(
      <ConfirmTeamExitDialog open={false} compact={false} onCancel={vi.fn()} onConfirm={vi.fn()} />,
    );
    expect(document.body.textContent).not.toContain("退出团队模式？");
    rerender(<ConfirmTeamExitDialog open compact={false} onCancel={vi.fn()} onConfirm={vi.fn()} />);
    expect(document.body.textContent).toContain("退出团队模式？");
    expect(document.body.textContent).toContain("退出会停止运行中的子代理，并取消排队中的工作。");
  });

  it("cancel invokes onCancel, confirm invokes onConfirm only", async () => {
    const onCancel = vi.fn();
    const onConfirm = vi.fn();
    render(<ConfirmTeamExitDialog open compact onCancel={onCancel} onConfirm={onConfirm} />);
    click(byText("取消"));
    await flush(2);
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it("confirm button invokes onConfirm and not onCancel", async () => {
    const onCancel = vi.fn();
    const onConfirm = vi.fn();
    render(
      <ConfirmTeamExitDialog open compact={false} onCancel={onCancel} onConfirm={onConfirm} />,
    );
    click(byText("停止工作并退出"));
    await flush(2);
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(onCancel).not.toHaveBeenCalled();
  });
});
