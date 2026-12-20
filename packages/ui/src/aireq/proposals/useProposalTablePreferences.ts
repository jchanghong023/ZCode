import { useEffect, useRef, useState } from "react";
import { formatUserFacingError } from "@/lib/errorMessage.js";
import { useAIReqDataSource } from "../data-source.js";
import { AIREQ_ROLE_ADMINISTRATOR } from "../contract.js";
import { getEmployeeId } from "../identity.js";
import {
  defaultProposalPreferences,
  migrateCompactPreferences,
  readLegacyProposalPreferences,
  type ProposalTablePreferences,
} from "./proposalColumns.js";

export function useProposalTablePreferences(zh: boolean) {
  const source = useAIReqDataSource();
  // 旧浏览器记录只有账号；白名单当前映射不能证明记录创建时的工号。
  const legacyKey =
    getEmployeeId() === AIREQ_ROLE_ADMINISTRATOR
      ? `aireq.proposal-columns:${JSON.stringify([source.backend?.id, AIREQ_ROLE_ADMINISTRATOR])}`
      : undefined;
  // 表格渲染只认已提交配置；弹层草稿单独保留，保存失败仍可显式重试。
  const [committed, setCommitted] = useState<ProposalTablePreferences>();
  const [draft, setDraft] = useState<ProposalTablePreferences>();
  const [error, setError] = useState<{ cause: unknown; operation: "read" | "save" }>();
  const [saving, setSaving] = useState(false);
  const [loadingAttempt, setLoadingAttempt] = useState(0);
  const saveSequence = useRef(0);
  const committedSequence = useRef(0);
  const hasUnsavedEdit = useRef(false);

  useEffect(() => {
    // 同一工号重连只替换数据源：在途或失败的编辑仍须保留，回读旧值会让重试保存错误的配置。
    if (hasUnsavedEdit.current) return;
    let active = true;
    const request = saveSequence.current;
    // 重连回读可能晚于用户的新保存，旧结果不能覆盖已作出的编辑。
    const isCurrent = () => active && request === saveSequence.current;
    void source
      .readProposalTablePreferences()
      .then(async (saved) => {
        if (saved || !isCurrent()) return saved;
        const legacy = legacyKey ? readLegacyProposalPreferences(legacyKey) : undefined;
        return legacy
          ? source.saveProposalTablePreferences(migrateCompactPreferences(legacy), true)
          : defaultProposalPreferences;
      })
      .then((saved) => {
        if (isCurrent() && saved) {
          const migrated = migrateCompactPreferences(saved);
          setCommitted(migrated);
          setDraft(migrated);
          setError(undefined);
        }
      })
      .catch((cause: unknown) => {
        if (isCurrent()) setError({ cause, operation: "read" });
      });
    return () => {
      active = false;
    };
  }, [source, legacyKey, loadingAttempt]);

  function save(next: ProposalTablePreferences) {
    const request = ++saveSequence.current;
    hasUnsavedEdit.current = true;
    setDraft(next);
    setError(undefined);
    setSaving(true);
    void source
      .saveProposalTablePreferences(next)
      .then(
        () => {
          // 每个成功请求按自身序号推进最近已接纳配置；后发失败不能让表格退回更早的值。
          if (request > committedSequence.current) {
            committedSequence.current = request;
            setCommitted(next);
          }
          if (request === saveSequence.current) {
            hasUnsavedEdit.current = false;
            setDraft(next);
          }
        },
        (cause: unknown) => {
          if (request === saveSequence.current) {
            // 表格回到上次已提交配置；本次编辑留在弹层供显式重试。
            setDraft(next);
            setError({ cause, operation: "save" });
          }
        },
      )
      .finally(() => {
        if (request === saveSequence.current) setSaving(false);
      });
  }

  return {
    // 弹层与重试用编辑草稿，表格渲染用已提交配置。
    preferences: draft ?? defaultProposalPreferences,
    committed: committed ?? defaultProposalPreferences,
    ready: committed !== undefined,
    hasUnsavedDraft:
      committed !== undefined &&
      draft !== undefined &&
      JSON.stringify(draft) !== JSON.stringify(committed),
    saving,
    error:
      error &&
      formatUserFacingError(
        error.cause,
        error.operation === "read"
          ? zh
            ? "列配置读取失败。"
            : "Could not load columns."
          : zh
            ? "列配置尚未保存。"
            : "Column changes were not saved.",
      ),
    save,
    retry() {
      if (error?.operation === "save" && draft) save(draft);
      else {
        setError(undefined);
        setLoadingAttempt((attempt) => attempt + 1);
      }
    },
  };
}
