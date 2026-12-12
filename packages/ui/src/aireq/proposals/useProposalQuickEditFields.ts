import { useCallback, useEffect, useState, type RefObject } from "react";
import type {
  AIReqDataSource,
  AIReqEditableRequirementField,
  AIReqRequirementGroup,
} from "../contract.js";

export function useProposalQuickEditFields(
  source: AIReqDataSource,
  item: AIReqRequirementGroup,
  canEdit: boolean,
  rowRef: RefObject<HTMLTableRowElement | null>,
) {
  const [metadata, setMetadata] = useState<{
    source: AIReqDataSource;
    key: string;
    editable?: Set<string>;
  }>();
  const [metadataAttempt, setMetadataAttempt] = useState(0);
  const { id: irId, projectId } = item;
  const metadataKey = JSON.stringify([projectId, irId, item.cloudFields?.domain]);
  const currentMetadata =
    canEdit && metadata?.source === source && metadata.key === metadataKey ? metadata : undefined;
  // 详情和完整编辑器读到的字段权限也可直接用于快改。
  const rememberFields = useCallback(
    (fields: AIReqEditableRequirementField[]) => {
      setMetadata({
        source,
        key: metadataKey,
        editable: new Set(fields.map(({ field }) => field)),
      });
    },
    [metadataKey, source],
  );
  useEffect(() => {
    const row = rowRef.current;
    if (!canEdit || !row) return;
    let live = true;
    const observer = new IntersectionObserver((entries) => {
      if (!entries.some(({ isIntersecting }) => isIntersecting)) return;
      observer.disconnect();
      void source.readRequirementEditFields({ projectId, irId }).then(
        (fields) => {
          if (live) rememberFields(fields);
        },
        () => {
          if (!live) return;
          // 较慢的快改读取失败不能覆盖完整编辑器已经取得的字段权限。
          setMetadata((prior) =>
            prior?.source === source && prior.key === metadataKey && prior.editable
              ? prior
              : { source, key: metadataKey },
          );
        },
      );
    });
    observer.observe(row);
    return () => {
      live = false;
      observer.disconnect();
    };
  }, [canEdit, irId, projectId, metadataAttempt, metadataKey, rememberFields, rowRef, source]);

  function retryMetadata() {
    setMetadata(undefined);
    setMetadataAttempt((attempt) => attempt + 1);
  }

  return {
    editable: currentMetadata?.editable,
    metadataReadFailed: currentMetadata !== undefined && !currentMetadata.editable,
    rememberFields,
    retryMetadata,
  };
}
