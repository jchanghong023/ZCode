import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ArrowLeft, ChevronRight, RefreshCw, X } from "lucide-react";
import type {
  ModelLevelChoice,
  ModelLevelRole,
  ModelLevelsView,
} from "@zcode/services/model-selection";
import { LevelEditor, thoughtLabel } from "./LevelEditor.js";
import "./chatLevelPicker.css";

const sessionRoles = ["default", "smol", "slow", "task"] as const;
const unavailableLabels = { unconfigured: "未配置", unavailable: "不可用", unknown: "暂无法确定" };

type PanelProps = {
  close: () => void;
  load?: () => Promise<ModelLevelsView>;
  disabled?: boolean;
  recentScope?: string;
};

export type ChatLevelPickerProps = PanelProps & {
  open: boolean;
  scopeKey: string;
  refreshKey?: string;
  initialView?: ModelLevelsView;
  overridden: (role: ModelLevelRole) => boolean;
  thoughtIsDefault?: (role: ModelLevelRole, choice: ModelLevelChoice) => boolean;
  apply: (role: ModelLevelRole, choice: ModelLevelChoice | null) => Promise<void>;
};

function updateRecent(scope: string, entry: string) {
  try {
    const list = readRecent(scope);
    localStorage.setItem(scope, JSON.stringify([entry, ...list.filter((id) => id !== entry)].slice(0, 4)));
  } catch {
    // 最近使用不影响实际提交。
  }
}

function readRecent(scope: string): string[] {
  try {
    const list: unknown = JSON.parse(localStorage.getItem(scope) ?? "[]");
    if (Array.isArray(list)) return list.filter((entry): entry is string => typeof entry === "string");
  } catch {
    // 最近使用不影响实际提交。
  }
  return [];
}

export function ChatLevelPicker({ open, scopeKey, ...props }: ChatLevelPickerProps) {
  return open ? <LevelPanel key={scopeKey} {...props} /> : null;
}

function LevelPanel({
  close,
  load,
  disabled,
  recentScope,
  refreshKey,
  initialView,
  overridden,
  thoughtIsDefault,
  apply: applySelection,
}: Omit<ChatLevelPickerProps, "open" | "scopeKey">) {
  const [row, selectRow] = useState<{ name: string; editing: boolean }>();
  const role = row?.editing ? row.name : undefined;
  const [data, setData] = useState(initialView);
  const [error, setError] = useState("");
  const [reading, setReading] = useState(!!load);
  const [pending, setPending] = useState(false);
  const [reload, refresh] = useState(0);
  const dialog = useRef<HTMLDialogElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const rowToFocus = useRef<HTMLButtonElement>(null);
  const write = useRef<AbortController | null>(null);
  const recentKey = `omp-recent-models:${recentScope ?? ""}`;
  const [recent, setRecent] = useState<string[]>([]);

  useLayoutEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => node.close();
  }, []);
  useLayoutEffect(() => {
    if (!row) return;
    if (row.editing) closeButton.current?.focus();
    else (rowToFocus.current ?? closeButton.current)?.focus();
  }, [row]);
  useLayoutEffect(() => {
    return () => {
      write.current?.abort();
      write.current = null;
    };
  }, []);
  useLayoutEffect(() => {
    if (!load) return;
    const request = new AbortController();
    setError("");
    setReading(true);
    void load().then(
      (result) => {
        if (request.signal.aborted) return;
        setData(result);
        setReading(false);
      },
      () => {
        if (request.signal.aborted) return;
        setError("无法读取模型，请检查连接和项目目录后重试。");
        setReading(false);
      },
    );
    return () => request.abort();
  }, [load, reload, refreshKey]);

  const busy = pending || reading;
  const writeDisabled = Boolean(disabled || !load || busy || error);
  const title = role ? `${role}模型` : "会话模型";
  const status = !load ? "连接暂不可用，重连后将读取最新配置。" : error;

  function back() {
    if (!role) {
      if (!write.current) close();
    } else selectRow({ name: role, editing: false });
  }

  async function apply(choice: ModelLevelChoice | null) {
    if (!role || !data || writeDisabled || write.current) return;
    const operation = new AbortController();
    write.current = operation;
    setPending(true);
    try {
      await applySelection(role as ModelLevelRole, choice);
      if (!operation.signal.aborted) refresh((n) => n + 1);
      if (!operation.signal.aborted && choice) updateRecent(recentKey, `${choice.providerId}/${choice.modelId}`);
    } catch (cause) {
      if (!operation.signal.aborted) {
        setError(cause instanceof Error && /[一-龥]/.test(cause.message)
          ? cause.message
          : "无法确认更改结果，请重新读取。");
      }
    } finally {
      if (!operation.signal.aborted) {
        write.current = null;
        setPending(false);
      }
    }
  }

  function renderRow(name: string) {
    const choice = data?.levels[name];
    const modified = overridden(name as ModelLevelRole);
    const statusLabel = unavailableLabels[data?.unavailable?.[name] ?? "unknown"];
    const description = choice ? `${choice.modelId}，${choice.providerId}，${thoughtLabel(choice.thought)}` : statusLabel;
    return (
      <button
        type="button"
        aria-label={name}
        aria-description={modified ? `${description}。本次会话已修改` : description}
        className="level-row"
        key={name}
        ref={row?.name === name ? rowToFocus : undefined}
        onClick={() => {
          setRecent(readRecent(recentKey));
          selectRow({ name, editing: true });
        }}
      >
        <span className="level-role">
          {name}
          {modified && <i role="img" aria-label="本次会话已修改" />}
        </span>
        <span className="level-model">
          {choice?.modelId ?? statusLabel}
          {choice && <small>{choice.providerId}</small>}
        </span>
        {choice && <span className="level-thought">{thoughtLabel(choice.thought)}</span>}
        <ChevronRight size={18} aria-hidden="true" />
      </button>
    );
  }

  const activeChoice = role ? data?.levels[role] : undefined;

  return createPortal(
    <dialog
      className="level-dialog"
      ref={dialog}
      aria-label={title}
      onCancel={(event) => {
        event.preventDefault();
        back();
      }}
      onKeyDown={(event) => event.stopPropagation()}
    >
      <header className="level-header">
        {role && (
          <button ref={closeButton} type="button" className="level-icon" aria-label="返回" onClick={back}>
            <ArrowLeft size={20} aria-hidden="true" />
          </button>
        )}
        <div>
          <h2>{title}</h2>
          <p>仅对本次会话生效</p>
        </div>
        {pending && <span role="status" className="level-progress">应用中…</span>}
        {!role && (
          <button ref={closeButton} type="button" className="level-icon" aria-label="关闭" disabled={pending} onClick={back}>
            <X size={20} aria-hidden="true" />
          </button>
        )}
      </header>
      {status && (
        <div className="level-error" role="alert">
          <span>{status}</span>
          {load && (
            <button type="button" disabled={busy} onClick={() => refresh((n) => n + 1)}>
              <RefreshCw size={16} aria-hidden="true" />
              重新读取
            </button>
          )}
        </div>
      )}
      {load && reading && !data && <p role="status" className="level-loading">读取模型中…</p>}
      {role && data ? (
        <LevelEditor
          key={role}
          models={data.models.filter((model) => model.roles.includes(role))}
          value={activeChoice ?? null}
          recent={recent}
          disabled={writeDisabled}
          restore={
            overridden(role as ModelLevelRole) ? (data.inherited?.[role] ?? null) : undefined
          }
          thoughtIsDefault={
            activeChoice
              ? (thoughtIsDefault?.(role as ModelLevelRole, activeChoice)
                ?? activeChoice.thought === "default")
              : undefined
          }
          apply={apply}
        />
      ) : (
        <div className="level-body">
          {data && <div className="level-list">{sessionRoles.map(renderRow)}</div>}
        </div>
      )}
    </dialog>,
    document.body,
  );
}
