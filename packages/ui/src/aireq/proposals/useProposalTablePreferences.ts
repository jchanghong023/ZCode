import { useEffect, useRef, useState } from "react";
import { formatUserFacingError } from "@/lib/errorMessage.js";
import { useAIReqDataSource } from "../data-source.js";
import { getEmployeeId } from "../identity.js";
import {
  defaultProposalPreferences,
  migrateCompactPreferences,
  readLegacyProposalPreferences,
  type ProposalTablePreferences,
} from "./proposalColumns.js";

export function useProposalTablePreferences(zh: boolean) {
  const source = useAIReqDataSource();
  const legacyKey = `aireq.proposal-columns:${JSON.stringify([source.backend?.id, getEmployeeId()])}`;
  const [preferences, setPreferences] = useState<ProposalTablePreferences>();
  const [error, setError] = useState<{ cause: unknown; operation: "read" | "save" }>();
  const [saving, setSaving] = useState(false);
  const [loadingAttempt, setLoadingAttempt] = useState(0);
  const saveSequence = useRef(0);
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
        const legacy = readLegacyProposalPreferences(legacyKey);
        return legacy
          ? source.saveProposalTablePreferences(migrateCompactPreferences(legacy), true)
          : defaultProposalPreferences;
      })
      .then((saved) => {
        if (isCurrent() && saved) {
          setPreferences(migrateCompactPreferences(saved));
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
    setPreferences(next);
    setError(undefined);
    setSaving(true);
    void source
      .saveProposalTablePreferences(next)
      .then(
        () => {
          if (request === saveSequence.current) hasUnsavedEdit.current = false;
        },
        (cause: unknown) => {
          if (request === saveSequence.current) setError({ cause, operation: "save" });
        },
      )
      .finally(() => {
        if (request === saveSequence.current) setSaving(false);
      });
  }

  return {
    preferences: preferences ?? defaultProposalPreferences,
    ready: preferences !== undefined,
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
      if (error?.operation === "save" && preferences) save(preferences);
      else {
        setError(undefined);
        setLoadingAttempt((attempt) => attempt + 1);
      }
    },
  };
}
