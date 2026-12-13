import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  PPTX_ELEMENT_REFERENCE_ADD_TO_CHAT_EVENT,
  addPptxElementReference,
  getPptxElementReferenceWorkspaceKey,
  isPptxElementReferenceInWorkspaceScope,
  isPptxElementReferenceAddToChatEvent,
  type PptxElementReference,
} from "@/lib/pptxElementReference.js";

// 按 composer 草稿 scope 缓存未发送的 PPTX 元素引用；切回任务时恢复。
const scopedPptxElementReferences = new Map<string, readonly PptxElementReference[]>();

function pptxScopeKey(
  workspaceKey: string,
  remoteSessionId: string | undefined,
  scopeId: string | null,
) {
  return `${workspaceKey}\0${remoteSessionId ?? ""}\0${scopeId ?? ""}`;
}

export function usePptxElementReferences(options: {
  workspacePath: string;
  workspaceIdentity?: string;
  remoteSessionId?: string;
  listenAddToChatEvents?: boolean;
  scopeId?: string | null;
}) {
  const {
    workspacePath,
    workspaceIdentity,
    remoteSessionId,
    listenAddToChatEvents = true,
    scopeId = null,
  } = options;
  const workspaceKey = getPptxElementReferenceWorkspaceKey(workspacePath, workspaceIdentity);
  const scopeKey = pptxScopeKey(workspaceKey, remoteSessionId, scopeId);
  const [references, setReferences] = useState<readonly PptxElementReference[]>(
    () => scopedPptxElementReferences.get(scopeKey) ?? [],
  );
  const referencesRef = useRef(references);
  referencesRef.current = references;
  const scopeKeyRef = useRef(scopeKey);
  scopeKeyRef.current = scopeKey;
  const [renderedScopeKey, setRenderedScopeKey] = useState(scopeKey);

  // Bugfix：切草稿 scope 必须在渲染阶段同步换出引用。放在被动 effect 里，
  // 首帧在绘制后才恢复，会把上一会话未发送的 PPTX 引用短暂画进新会话。
  if (renderedScopeKey !== scopeKey) {
    if (references.length > 0)
      scopedPptxElementReferences.set(renderedScopeKey, references);
    else scopedPptxElementReferences.delete(renderedScopeKey);
    setRenderedScopeKey(scopeKey);
    setReferences(scopedPptxElementReferences.get(scopeKey) ?? []);
  }
  useEffect(
    () => () => {
      const key = scopeKeyRef.current;
      if (key !== null && referencesRef.current.length > 0)
        scopedPptxElementReferences.set(key, referencesRef.current);
    },
    [],
  );

  const removeReference = useCallback((id: string) => {
    setReferences((items) => items.filter((item) => item.id !== id));
  }, []);
  const clearReferences = useCallback(() => setReferences([]), []);

  useEffect(() => {
    if (!listenAddToChatEvents || typeof window === "undefined") {
      return;
    }
    const handleAdd = (event: Event) => {
      if (!isPptxElementReferenceAddToChatEvent(event)) {
        return;
      }
      const reference = event.detail;
      if (
        !isPptxElementReferenceInWorkspaceScope(reference, {
          workspacePath,
          workspaceIdentity,
          remoteSessionId,
        })
      ) {
        return;
      }
      event.preventDefault();
      setReferences((items) => addPptxElementReference(items, reference));
    };
    window.addEventListener(PPTX_ELEMENT_REFERENCE_ADD_TO_CHAT_EVENT, handleAdd);
    return () => window.removeEventListener(PPTX_ELEMENT_REFERENCE_ADD_TO_CHAT_EVENT, handleAdd);
  }, [listenAddToChatEvents, remoteSessionId, workspaceIdentity, workspaceKey, workspacePath]);

  return useMemo(
    () => ({
      references,
      hasReferences: references.length > 0,
      removeReference,
      clearReferences,
    }),
    [clearReferences, references, removeReference],
  );
}
