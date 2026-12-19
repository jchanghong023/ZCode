// @vitest-environment jsdom
import { act, useState } from "react";
import { expect, it, vi } from "vitest";
import { ChatComposer } from "../../../packages/web/src/chat/ChatComposer.js";
import type { ChatAttachment } from "../../../packages/web/src/chat/useChatInput.js";
import { render } from "../support/render.js";

vi.mock("@/prompt-editor/ChatPromptEditor.js", async (importOriginal) => {
  // Vitest hoists this factory before static imports are initialized.
  const stubs = await import("../ui-chat/support.js");
  return stubs.withOverrides(await importOriginal(), {
    ChatPromptEditor: stubs.StubChatPromptEditor,
  });
});

it("取消选择不影响已有附件；移除后重新选同名文件仍可仅发送附件", () => {
  const original = new File(["old"], "release.txt", { type: "text/plain" });
  const replacement = new File(["current"], "release.txt", { type: "text/plain" });
  const send = vi.fn();
  function Draft() {
    const [files, setFiles] = useState<ChatAttachment[]>([original]);
    return (
      <ChatComposer
        workspacePath="/project"
        draft={{ text: "", files }}
        promptHistory={[]}
        setText={() => {}}
        setFiles={setFiles}
        disabled={false}
        canSubmitText={() => true}
        send={(text) => send(text, files)}
        conversationCommands={[]}
      />
    );
  }
  const { container } = render(<Draft />);
  const input = container.querySelector<HTMLInputElement>('input[type="file"]');
  const remove = () =>
    container.querySelector<HTMLButtonElement>('[aria-label="移除附件：release.txt"]');
  const submit = container.querySelector<HTMLButtonElement>(
    '[aria-label="发送消息"], [data-stub-submit]',
  );
  if (!input || !submit) throw new Error("Missing attachment controls");
  act(() => input.dispatchEvent(new Event("change", { bubbles: true })));
  expect(remove()?.textContent).toContain("release.txt");
  expect(submit.disabled).toBe(false);
  act(() => remove()?.click());
  expect(remove()).toBeNull();
  expect(submit.disabled).toBe(true);

  // jsdom cannot populate file selections via an operating-system picker.
  Object.defineProperty(input, "files", { value: [replacement] });
  act(() => input.dispatchEvent(new Event("change", { bubbles: true })));
  expect(remove()?.textContent).toContain("release.txt");
  expect(submit.disabled).toBe(false);
  act(() => submit.click());
  expect(send).toHaveBeenCalledExactlyOnceWith("", [replacement]);
});
