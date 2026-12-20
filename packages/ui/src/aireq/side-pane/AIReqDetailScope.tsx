import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { formatUserFacingError } from "@/lib/errorMessage.js";
import { useAIReqDataSource } from "../data-source.js";
import type {
  AIReqDocumentValidation,
  AIReqMaterialReadRequest,
  AIReqRestoreDocumentInput,
  AIReqWorkflowTarget,
  AIReqWorkflowView,
} from "../contract.js";

interface DocumentDetail {
  view: AIReqWorkflowView;
  validateVersion(): Promise<AIReqDocumentValidation>;
  confirmVersion(snapshot: string): Promise<AIReqDocumentValidation | undefined>;
  retryMaterial(request: AIReqMaterialReadRequest): Promise<boolean>;
  restoreDocument(input: AIReqRestoreDocumentInput): Promise<void>;
  reload(): Promise<void>;
}

interface ReadProjection {
  view?: AIReqWorkflowView;
  error?: string;
}

interface AIReqDetailScopeProps {
  target: AIReqWorkflowTarget;
  releaseId: string;
  active: boolean;
  children(detail: DocumentDetail): ReactNode;
}

/** 侧栏只读取标签对应的需求。确认始终把意图发送给同一个工作流 owner。 */
export function AIReqDetailScope({
  target: { projectId, irId },
  releaseId,
  active,
  children,
}: AIReqDetailScopeProps) {
  const source = useAIReqDataSource();
  const sourceRef = useRef(source);
  sourceRef.current = source;
  const { locale } = useZCodeIntl();
  const zh = locale === "zh-CN";
  const [read, setRead] = useState<ReadProjection>({});
  const currentRead = useRef(0);

  const refresh = useCallback(async (): Promise<AIReqWorkflowView | undefined> => {
    if (sourceRef.current !== source) return;
    const request = ++currentRead.current;
    try {
      // 项目投影已含材料；传 IR 会提前锁定需求讨论的模型配置。
      const view = await source.readWorkflow({ projectId });
      if (request !== currentRead.current || sourceRef.current !== source) return;
      const group = view.requirements.find(
        (item) => item.projectId === projectId && item.id === irId && item.releaseId === releaseId,
      );
      setRead(
        group
          ? { view }
          : { error: zh ? "这条需求已不可用。" : "This requirement is no longer available." },
      );
      return group ? view : undefined;
    } catch (cause) {
      if (request !== currentRead.current || sourceRef.current !== source) return;
      const error = formatUserFacingError(
        cause,
        zh ? "文档读取失败，请重试。" : "Could not load documents. Try again.",
      );
      setRead((previous) => ({ ...previous, error }));
      return undefined;
    }
  }, [irId, projectId, releaseId, source, zh]);

  useEffect(() => {
    if (!active) return;
    void refresh();
    const unsubscribe = source.subscribeWorkflow(() => void refresh());
    return () => {
      currentRead.current += 1;
      unsubscribe();
    };
  }, [active, refresh, source]);

  const { view } = read;
  const validateVersion = () => {
    if (!projectId || !irId) throw new Error(zh ? "请选择当前需求。" : "Select a requirement.");
    return source.validateDocumentVersion({ projectId, irId });
  };
  const confirmVersion = async (snapshot: string) => {
    if (!projectId || !irId || !view)
      throw new Error(zh ? "请重新读取当前需求。" : "Reload the requirement.");
    const target = { projectId, irId };
    try {
      const result = await source.command(
        { type: "confirmDocumentVersion", ...target, snapshot },
        target,
        view.revision,
      );
      if (result.receipt.status === "failed") {
        if (result.documentValidation) return result.documentValidation;
        throw new Error(result.receipt.error);
      }
    } catch (cause) {
      // 服务端在版本已确认时直接拒绝 RPC，回读实际定版记录而不是解析错误文案。
      await refresh();
      throw cause;
    }
    await refresh();
  };

  const restoreDocument = (input: AIReqRestoreDocumentInput) => source.restoreDocument(input);
  const reload = async () => {
    await refresh();
  };

  const retryMaterial = async (request: AIReqMaterialReadRequest) => {
    if (request.projectId !== projectId || request.irId !== irId || request.releaseId !== releaseId)
      return false;
    // 无摘要材料没有内容摘要：本次同项目／IR／Release／路径读到有效正文才算恢复。
    if (!request.sha256) {
      const view = await refresh();
      return Boolean(
        view?.materials.some(
          (file) =>
            file.projectId === projectId &&
            file.irId === irId &&
            file.path === request.path &&
            file.valid &&
            !file.error &&
            file.content?.trim(),
        ),
      );
    }
    try {
      return await source.retryMaterial(request);
    } catch {
      return false;
    } finally {
      await refresh();
    }
  };

  const { error } = read;
  return (
    <>
      {error && (
        <div
          role="alert"
          className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border px-4 py-2 text-ui-sm text-destructive"
        >
          <span className="min-w-0 flex-1 wrap-anywhere">{error}</span>
          <Button variant="ghost" size="sm" onClick={() => void refresh()}>
            {zh ? "重新读取" : "Reload"}
          </Button>
        </div>
      )}
      {view ? (
        children({ view, validateVersion, confirmVersion, retryMaterial, restoreDocument, reload })
      ) : !error ? (
        <p role="status" className="p-6 text-ui-sm text-foreground-subtle">
          {zh ? "正在读取文档…" : "Loading documents…"}
        </p>
      ) : null}
    </>
  );
}
