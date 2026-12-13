import {
  parsePromptCodeComments,
  type CodeCommentComposerAttachment,
} from "@/lib/codeCommentContext.js";
import {
  buildPromptWithConversationSelections,
  parsePromptConversationSelections,
  type ConversationSelectionDisplayReference,
} from "@/lib/conversationSelectionReference.js";
import {
  parsePromptWebElementContexts,
  type WebElementContextComposerAttachment,
} from "@/lib/webElementContext.js";
import {
  buildPromptWithPptxElementReferences,
  parsePromptPptxElementReferences,
  type PptxElementReference,
} from "@/lib/pptxElementReference.js";

export interface ComposerPromptContexts {
  conversationSelections: readonly ConversationSelectionDisplayReference[];
  pptxElements: readonly PptxElementReference[];
}

export function countComposerPromptContexts(contexts: {
  codeComments?: readonly unknown[];
  conversationSelections: readonly unknown[];
  webElements?: readonly unknown[];
  pptxElements: readonly unknown[];
}) {
  return (
    (contexts.codeComments?.length ?? 0) +
    contexts.conversationSelections.length +
    (contexts.webElements?.length ?? 0) +
    contexts.pptxElements.length
  );
}

/**
 * 网页元素和代码评论只从历史消息读取，新输入不再追加这两种尾块。
 */
export function serializeComposerPromptContexts(
  text: string,
  contexts: ComposerPromptContexts,
): string {
  const withSelections = buildPromptWithConversationSelections(
    text,
    contexts.conversationSelections,
  );
  return buildPromptWithPptxElementReferences(withSelections, contexts.pptxElements);
}

export function parseComposerPromptContexts(
  content: string,
  workspace: { workspacePath: string; workspaceIdentity?: string },
): {
  visibleContent: string;
  codeComments: CodeCommentComposerAttachment[];
  conversationSelections: readonly ConversationSelectionDisplayReference[];
  webElements: WebElementContextComposerAttachment[];
  pptxElements: PptxElementReference[];
} {
  const pptx = parsePromptPptxElementReferences(content);
  const web = parsePromptWebElementContexts(pptx.visibleContent, workspace);
  const code = parsePromptCodeComments(web.visibleContent, workspace);
  const selections = parsePromptConversationSelections(code.visibleContent);
  return {
    visibleContent: selections.visibleContent,
    codeComments: code.codeCommentAttachments,
    conversationSelections: selections.references,
    webElements: web.webElementContexts,
    pptxElements: pptx.pptxElementReferences,
  };
}
