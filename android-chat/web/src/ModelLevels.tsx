import { useEffect, useLayoutEffect, useRef, useState, useContext, createContext } from "react";
import { createPortal } from "react-dom";
import { ArrowLeft, ChevronDown, ChevronRight, Monitor, RefreshCw, X } from "lucide-react";
import type {
  ModelLevelChoice,
  ModelLevelRole,
  ModelLevelsView,
  WebModelSelectionService,
} from "@zcode/client/agent";
import type { ChatLevelPickerProps } from "@zcode/web/chat";
import { LevelEditor, thoughtLabel, modelKey } from "./LevelEditor.js";
import "./levels.css";

export const LevelContext = createContext({ scope: "", version: 0 });
const roles = ["default", "slow", "task", "smol"] as const;
const labels = { default: "主代理", slow: "审查", task: "执行", smol: "轻量" };

type DefaultsProps = {
  service?: WebModelSelectionService;
  close: () => void;
  changed: () => void;
  openConnection: () => void;
  connectionName: string;
};
type LevelProps =
  | { scope: "defaults"; settings: DefaultsProps }
  | { scope: "session"; chat: ChatLevelPickerProps };

function inheritedChoice(view: ModelLevelsView, role: ModelLevelRole, chat?: ChatLevelPickerProps) {
  const main = chat?.main;
  if (main && view.followsMain?.includes(role)) {
    const model = view.models.find((item) => modelKey(item) === modelKey(main));
    const thought = model?.inheritedThoughts?.[role];
    if (thought) return { ...main, thought };
  }
  return view.levels[role];
}

function resolveChoice(view: ModelLevelsView, role: ModelLevelRole, chat?: ChatLevelPickerProps) {
  const fallback = inheritedChoice(view, role, chat);
  if (!chat) return fallback;
  if (role === "default") {
    if (!chat.main) return fallback;
    const model = view.models.find((m) => modelKey(m) === modelKey(chat.main!));
    return {
      ...chat.main,
      thought:
        chat.main.thought === "default" ? (model?.defaultThought ?? "default") : chat.main.thought,
    };
  }
  const selector = chat.roles[role];
  if (!selector) return fallback;
  // 型号可以包含冒号，必须优先完整匹配，不能把路由或版本号误拆成思考档位。
  const exact = view.models.find((m) => modelKey(m) === selector);
  const model =
    exact ?? view.models.find((m) => m.thoughts.some((t) => modelKey(m) + ":" + t === selector));
  if (!model) return null;
  return {
    providerId: model.providerId,
    modelId: model.modelId,
    thought: exact ? model.defaultThought : selector.slice(modelKey(model).length + 1),
  };
}

function ModelLevels(props: LevelProps) {
  const settings = props.scope === "defaults" ? props.settings : undefined;
  const chat = props.scope === "session" ? props.chat : undefined;
  const service = settings?.service ?? chat?.service;
  const { scope, version } = useContext(LevelContext);
  const [open, setOpen] = useState(!!settings);
  const [editing, edit] = useState<ModelLevelRole>();
  const [data, setData] = useState<ModelLevelsView>();
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const [reading, setReading] = useState(false);
  const [reload, setReload] = useState(0);
  const current = useRef<AbortController | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const { workspacePath, workspaceIdentity, sessionId, historyProjectSessionId } =
    chat?.workspace ?? {};
  const modelVersion = chat ? version : 0;
  const blocked = !!chat?.disabled;
  const recentKey = "omp-recent-models:" + scope;
  function readRecent(): string[] {
    try {
      const saved: unknown = JSON.parse(localStorage.getItem(recentKey) ?? "[]");
      return Array.isArray(saved)
        ? saved.filter((item): item is string => typeof item === "string").slice(0, 4)
        : [];
    } catch {
      return [];
    }
  }
  const [recent, setRecent] = useState(readRecent);
  useLayoutEffect(() => {
    if (!open) return;
    const node = dialog.current!;
    node.showModal();
    return () => node.close();
  }, [open]);
  // 同一会话打开面板时只在后台核对目录。原先每次点按都清空已预读的四行，
  // 弹层会先缩成加载提示，再等 OMP 返回后撑开。只有读取范围或默认版本变化才丢弃旧值。
  useLayoutEffect(() => {
    setData(undefined);
    setPending(false);
  }, [service, workspacePath, workspaceIdentity, sessionId, historyProjectSessionId, modelVersion]);
  useEffect(() => {
    const controller = new AbortController();
    current.current = controller;
    setError("");
    setReading(false);
    if (service && !chatScopeMissing(workspacePath)) {
      setReading(true);
      const request =
        workspacePath === undefined
          ? service.getModelLevels()
          : service.getModelLevels({
              workspacePath,
              workspaceIdentity,
              sessionId,
              historyProjectSessionId,
            });
      void request
        .then(
          (view) => {
            if (!controller.signal.aborted) setData(view);
          },
          () => {
            if (!controller.signal.aborted) setError("无法读取模型，请检查电脑连接和工作目录。");
          },
        )
        .finally(() => {
          if (!controller.signal.aborted) setReading(false);
        });
    } else if (service) setError("请先选择项目目录。");
    return () => controller.abort();
  }, [
    service,
    workspacePath,
    workspaceIdentity,
    sessionId,
    historyProjectSessionId,
    modelVersion,
    reload,
  ]);

  const busy = pending || !data;
  const selected = (role: ModelLevelRole) => (data ? resolveChoice(data, role, chat) : undefined);
  const modified = (role: ModelLevelRole) =>
    !!chat && (role === "default" ? chat.mainOverridden : !!chat.roles[role]);
  function back() {
    if (pending) return;
    if (editing) {
      edit(undefined);
      return;
    }
    if (settings) settings.close();
    else setOpen(false);
  }
  async function apply(role: ModelLevelRole, selection: ModelLevelChoice | null) {
    const signal = current.current?.signal;
    if (!signal || signal.aborted || !service || !data || busy || blocked || error) return;
    setPending(true);
    try {
      if (chat) await chat.apply(role, selection);
      else if (settings && selection) {
        const updated = await service.setModelLevel({ revision: data.revision, role, selection });
        if (signal.aborted) return;
        setData(updated);
        settings.changed();
      }
      if (!signal.aborted && selection) {
        const key = modelKey(selection);
        const list = [key, ...recent.filter((id) => id !== key)].slice(0, 4);
        setRecent(list);
        try {
          localStorage.setItem(recentKey, JSON.stringify(list));
        } catch {
          /* 最近使用记录不影响实际选择。 */
        }
      }
    } catch (cause) {
      if (!signal.aborted)
        setError(
          cause instanceof Error && /[一-龥]/.test(cause.message)
            ? cause.message
            : "无法确认更改结果，请重新读取。",
        );
    } finally {
      if (!signal.aborted) setPending(false);
    }
  }
  const main = selected("default") ?? chat?.main;
  const title = editing ? labels[editing] + "模型" : settings ? "设置" : "当前会话模型";
  const status = !service ? "连接已断开，重连后将读取最新配置。" : error;
  return (
    <>
      {chat && (
        <button
          type="button"
          aria-label="当前会话模型"
          aria-haspopup="dialog"
          className="chat-model-trigger level-trigger"
          onClick={() => {
            setOpen(true);
            if (!reading) setReload((n) => n + 1);
          }}
        >
          <span>{main?.modelId ?? (reading ? "读取模型…" : "选择模型")}</span>
          {main && <small>· {thoughtLabel(main.thought)}</small>}
          <ChevronDown size={15} aria-hidden="true" />
        </button>
      )}
      {open &&
        createPortal(
          <dialog
            className={"level-dialog" + (chat && !editing ? " level-sheet" : "")}
            ref={dialog}
            aria-label={title}
            onCancel={(e) => {
              e.preventDefault();
              back();
            }}
            onKeyDown={(event) => event.stopPropagation()}
          >
            {chat && !editing && <div className="level-handle" />}
            <header className="level-header">
              {(editing || settings) && (
                <button
                  type="button"
                  className="android-chat-icon"
                  aria-label="返回"
                  disabled={pending}
                  onClick={back}
                >
                  <ArrowLeft size={22} />
                </button>
              )}
              <div>
                <h2>{title}</h2>
                {editing && <p>{settings ? "更改立即写入电脑的 OMP 配置" : "仅对本次会话生效"}</p>}
                {!editing && chat && <p>仅对本次会话生效</p>}
              </div>
              {pending && (
                <span role="status" className="level-progress">
                  应用中…
                </span>
              )}
              {!editing && chat && (
                <button
                  type="button"
                  className="android-chat-icon"
                  aria-label="关闭"
                  disabled={pending}
                  onClick={back}
                >
                  <X size={21} />
                </button>
              )}
            </header>
            {status && (
              <div className="level-error" role="alert">
                <span>{status}</span>
                {service && (
                  <button type="button" onClick={() => setReload((n) => n + 1)}>
                    <RefreshCw size={16} />
                    重新读取
                  </button>
                )}
              </div>
            )}
            {reading && !data && (
              <p role="status" className="level-loading">
                读取模型中…
              </p>
            )}
            {editing ? (
              data && (
                <LevelEditor
                  key={editing}
                  view={data}
                  value={selected(editing) ?? null}
                  recent={recent}
                  disabled={busy || blocked || !!error}
                  restore={modified(editing) ? inheritedChoice(data, editing, chat) : undefined}
                  apply={(choice) => apply(editing, choice)}
                />
              )
            ) : (
              <div className="level-body">
                {settings && (
                  <>
                    <h3>默认模型</h3>
                    <p>保存在所连电脑的 OMP 配置中，同一账号共享。</p>
                  </>
                )}
                {data && (
                  <div className="level-list">
                    {roles.map((role) => {
                      const choice = selected(role);
                      const active = modified(role);
                      return (
                        <button
                          type="button"
                          aria-label={labels[role]}
                          className="level-row"
                          key={role}
                          disabled={busy || blocked || !!error}
                          onClick={() => {
                            setRecent(readRecent());
                            edit(role);
                          }}
                        >
                          <span className="level-role">
                            {labels[role]}
                            {active && <i role="img" aria-label="本次会话已修改" />}
                          </span>
                          <span className="level-model">
                            {choice?.modelId ?? "暂无可用模型"}
                            <small>{choice?.providerId ?? "点按选择"}</small>
                          </span>
                          <span className="level-thought">
                            {choice && thoughtLabel(choice.thought)}
                          </span>
                          <ChevronRight size={18} aria-hidden="true" />
                        </button>
                      );
                    })}
                  </div>
                )}
                {settings && (
                  <>
                    <h3>连接</h3>
                    <button
                      type="button"
                      className="level-server"
                      aria-label="服务器设置"
                      onClick={settings.openConnection}
                    >
                      <Monitor size={20} />
                      <span>服务器设置</span>
                      <small>{settings.connectionName}</small>
                      <ChevronRight size={18} />
                    </button>
                  </>
                )}
              </div>
            )}
          </dialog>,
          document.body,
        )}
    </>
  );
}
function chatScopeMissing(path: string | undefined) {
  return path !== undefined && !path.trim();
}
export function AndroidLevelPicker(chat: ChatLevelPickerProps) {
  return <ModelLevels scope="session" chat={chat} />;
}
export function DefaultModels(settings: DefaultsProps) {
  return <ModelLevels scope="defaults" settings={settings} />;
}
