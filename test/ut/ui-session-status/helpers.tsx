// @vitest-environment jsdom
import type { ReactNode } from "react";
import { onTestFinished } from "bun:test";
import type { IPlatformService } from "../../../packages/shared/src/index.js";
import { DEFAULT_CODE_PREVIEW_SETTINGS } from "../../../packages/ui/src/lib/codePreviewSettings.js";
import type { ConversationRowRenderContext } from "../../../packages/ui/src/v4/conversationRowContext.js";
import type { Theme } from "../../../packages/ui/src/useTheme.js";
import type { ToolCallRow } from "../../../packages/shared/src/zcode-protocol-v4/index.js";
import type { V4ConversationContextValue } from "../../../packages/ui/src/v4/V4ConversationContext.js";
import { SessionDataLayer } from "../../../packages/ui/src/v4/sessionDataLayer.js";
import { FakeTransport } from "../ui-session/fakeTransport.js";
import { intl } from "../ui-workflow-views/fixtures.js";

export { click } from "../ui-workflow-views/fixtures.js";

function unexpectedPlatformAction(): never {
  throw new Error("状态视图不应执行平台操作");
}

const testPlatform: IPlatformService = {
  saveFile: unexpectedPlatformAction,
  downloadPublishedFile: unexpectedPlatformAction,
  writeClipboardText: unexpectedPlatformAction,
  changeInterfaceZoom: unexpectedPlatformAction,
  openExternal: unexpectedPlatformAction,
  reportTelemetryEvent: unexpectedPlatformAction,
  reportArmsCustomEvent: unexpectedPlatformAction,
};

export function wrap(node: ReactNode): ReactNode {
  return intl(node, testPlatform);
}

export function buttonByLabel(root: ParentNode, label: string): HTMLButtonElement {
  const found = [...root.querySelectorAll<HTMLButtonElement>("button")].find(
    (b) => b.getAttribute("aria-label") === label || b.textContent?.trim() === label,
  );
  if (!found) throw new Error(`按钮不存在: ${label}`);
  return found;
}

export const LIGHT_THEME: Theme = "light";

export function conversationHost(send?: V4ConversationContextValue["sendCommand"]) {
  const transport = new FakeTransport();
  const layer = new SessionDataLayer({ transport: transport.asTransport() });
  onTestFinished(() => layer.dispose());
  const unsupportedCommand = async (): Promise<never> => {
    throw new Error("只读会话不应提交命令");
  };
  const unsupportedAttachment = async (): Promise<never> => {
    throw new Error("该会话视图不应访问附件");
  };
  transport.sendCommandImpl = send ?? unsupportedCommand;
  const context: V4ConversationContextValue = {
    layer,
    sendCommand: transport.sendCommand.bind(transport),
    attachmentPut: unsupportedAttachment,
    attachmentRead: unsupportedAttachment,
    attachmentReadRange: unsupportedAttachment,
  };
  return { context, commands: transport.sentCommands };
}

export function makeContext(
  over: Partial<ConversationRowRenderContext> = {},
): ConversationRowRenderContext {
  return {
    workspacePath: "F:/ws",
    theme: LIGHT_THEME,
    codePreviewSettings: DEFAULT_CODE_PREVIEW_SETTINGS,
    sessionId: "session-1",
    ...over,
  };
}

let rowSeq = 0;
export function makeToolRow(toolName: string, status: ToolCallRow["status"]): ToolCallRow {
  rowSeq += 1;
  return {
    kind: "toolCall",
    rowId: rowSeq,
    turnId: `turn-${rowSeq}`,
    createdAt: 1,
    createdAtSeq: rowSeq,
    toolCallId: `tc-${rowSeq}`,
    toolName,
    status,
    inputText: "",
  };
}
