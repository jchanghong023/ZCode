import { useRef, useState } from "react";
import { Check, Search, RotateCcw, X } from "lucide-react";
import type { ModelLevelChoice, ModelLevelsView } from "@zcode/services/model-selection";

const efforts: Record<string, string> = {
  off: "关闭",
  default: "无思考",
  auto: "自动",
  min: "最低",
  minimal: "最低",
  low: "低",
  medium: "中",
  high: "高",
  xhigh: "极高",
  max: "最高",
};
export function thoughtLabel(level: string) {
  return efforts[level] ?? level;
}
type Model = ModelLevelsView["models"][number];
function modelKey(m: Pick<Model, "providerId" | "modelId">) {
  return m.providerId + "/" + m.modelId;
}

export function LevelEditor({
  models,
  value,
  recent,
  disabled,
  restore,
  thoughtIsDefault,
  apply,
}: {
  models: Model[];
  value: ModelLevelChoice | null;
  recent: string[];
  disabled: boolean;
  restore?: ModelLevelChoice | null;
  thoughtIsDefault?: boolean;
  apply: (choice: ModelLevelChoice | null) => Promise<void>;
}) {
  const [query, setQuery] = useState("");
  const [provider, setProvider] = useState("");
  const [limit, setLimit] = useState(50);
  // 点选后不重排手指下方的列表，下次进入再显示新的最近使用顺序。
  const [pinned] = useState(recent);
  const list = useRef<HTMLDivElement>(null);
  const tabs = useRef<HTMLDivElement>(null);
  const swipe = useRef<{ x: number; y: number } | null>(null);
  const search = useRef<HTMLInputElement>(null);
  const key = value && modelKey(value);
  const active = models.find((m) => modelKey(m) === key);
  const providers = ["", ...new Set(models.map((m) => m.providerId))];
  const tokens = query.trim().toLowerCase().split(/\s+/);
  const matches = models.filter(
    (m) =>
      (!provider || m.providerId === provider) &&
      tokens.every((token) => modelKey(m).toLowerCase().includes(token)),
  );
  const favorites = pinned.flatMap((id) => matches.filter((m) => modelKey(m) === id));
  const rest = matches.filter((m) => !pinned.includes(modelKey(m)));
  function filter(text: string, id: string) {
    setQuery(text);
    setProvider(id);
    setLimit(50);
    list.current?.scrollTo(0, 0);
    if (id !== provider) {
      tabs.current?.children[providers.indexOf(id)]?.scrollIntoView({
        block: "nearest",
        inline: "center",
        behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth",
      });
    }
  }
  function renderModel(m: Model) {
    const id = modelKey(m);
    return (
      <button
        type="button"
        key={id}
        className="level-option"
        aria-label={id}
        aria-pressed={key === id}
        disabled={disabled}
        onClick={() => {
          search.current?.blur();
          if (key !== id)
            void apply({
              providerId: m.providerId,
              modelId: m.modelId,
              thought: "default",
            });
        }}
      >
        <span className="level-model">
          {m.modelId}
          <small>{m.providerId}</small>
        </span>
        {key === id && <Check size={21} aria-hidden="true" />}
      </button>
    );
  }
  const thoughts = active?.thoughts.filter((id) => id !== "default") ?? [];
  return (
    <>
      <div className="level-filters">
        <div className="level-search">
          <Search size={19} aria-hidden="true" />
          <input
            type="search"
            ref={search}
            autoCapitalize="off"
            autoComplete="off"
            spellCheck={false}
            placeholder="搜索模型或供应商"
            aria-label="搜索模型或供应商"
            value={query}
            onChange={(e) => filter(e.target.value, provider)}
          />
          {query && (
            <button
              type="button"
              className="level-icon"
              aria-label="清空搜索"
              onClick={() => filter("", provider)}
            >
              <X size={18} />
            </button>
          )}
        </div>
        <div ref={tabs} className="level-providers" role="group" aria-label="供应商筛选">
          {providers.map((id) => (
            <button
              type="button"
              key={id}
              aria-label={id ? "供应商 " + id : "全部供应商"}
              aria-pressed={provider === id}
              onClick={() => filter(query, id)}
            >
              <span>{id || "全部"}</span>
            </button>
          ))}
        </div>
      </div>
      <div
        ref={list}
        className="level-results"
        onTouchStart={({ touches }) => {
          const first = touches[0];
          swipe.current =
            touches.length === 1 && first ? { x: first.clientX, y: first.clientY } : null;
        }}
        onTouchCancel={() => {
          swipe.current = null;
        }}
        onTouchEnd={(event) => {
          const start = swipe.current;
          swipe.current = null;
          const end = event.changedTouches[0];
          if (!start || !end || event.touches.length) return;
          const dx = end.clientX - start.x;
          const dy = end.clientY - start.y;
          if (Math.abs(dx) < Math.max(48, Math.abs(dy) * 1.5)) return;
          // 模型点按立即生效。横滑即便到达首尾，也不能让松手合成一次选中。
          event.preventDefault();
          const next = providers[providers.indexOf(provider) + (dx < 0 ? 1 : -1)];
          if (next !== undefined) filter(query, next);
        }}
      >
        {favorites.length > 0 && (
          <>
            <h3>最近使用</h3>
            {favorites.map(renderModel)}
          </>
        )}
        {rest.length > 0 && (
          <>
            <h3>
              {favorites.length ? "更多模型" : "可用模型"} · {rest.length}
            </h3>
            {rest.slice(0, limit).map(renderModel)}
          </>
        )}
        {rest.length > limit && (
          <button type="button" className="level-more" onClick={() => setLimit((n) => n + 50)}>
            显示更多模型
          </button>
        )}
        {!matches.length && (
          <p>
            {models.length
              ? "没有匹配的模型，试试其他名称或供应商。"
              : "暂无可用模型，请在电脑上检查 OMP 供应商配置。"}
          </p>
        )}
      </div>
      <div className="level-footer">
        <div className="level-active">
          <strong>{thoughts.length ? "思考强度" : "当前模型"}</strong>
          <span>
            {value?.modelId ?? "未选择"}
            {active && !thoughts.length ? " · 无思考" : ""}
          </span>
        </div>
        {value && thoughts.length > 0 && (
          <div
            className="level-efforts"
            role="group"
            aria-label="思考强度"
            data-count={thoughts.length + 1}
          >
            <button
              type="button"
              disabled={disabled}
              aria-pressed={thoughtIsDefault}
              onClick={() => {
                if (!thoughtIsDefault) void apply({ ...value, thought: "default" });
              }}
            >
              默认思考档位
            </button>
            {thoughts.map((id) => (
              <button
                type="button"
                key={id}
                disabled={disabled}
                aria-pressed={!thoughtIsDefault && id === value.thought}
                onClick={() => {
                  if (thoughtIsDefault || id !== value.thought) void apply({ ...value, thought: id });
                }}
              >
                {thoughtLabel(id)}
              </button>
            ))}
          </div>
        )}
        {restore !== undefined && (
          <button
            className="level-restore"
            type="button"
            disabled={disabled}
            aria-label="恢复默认模型"
            onClick={() => void apply(null)}
          >
            <RotateCcw size={16} aria-hidden="true" />
            <span>
              恢复默认模型
              {restore
                ? `：${restore.modelId} · ${restore.providerId} · ${thoughtLabel(restore.thought)}`
                : "（目标暂无法确定）"}
            </span>
          </button>
        )}
      </div>
    </>
  );
}
