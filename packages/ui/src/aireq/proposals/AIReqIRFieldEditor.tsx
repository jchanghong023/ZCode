import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Flag, LoaderCircle, Pencil } from "lucide-react";
import { Button } from "@/components/ui/button.js";
import { Input } from "@/components/ui/input.js";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover.js";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select.js";
import { toast } from "@/components/ui/toast.js";
import { formatUserFacingError } from "@/lib/errorMessage.js";
import type {
  AIReqDataSource,
  AIReqEditableRequirementField,
  AIReqObjectRef,
  AIReqRequirementEditReceipt,
} from "../contract.js";
import { useAIReqDataSource } from "../data-source.js";
import {
  AIReqIRFieldForm,
  displayIRFieldValue,
  initialIRDraft,
  type IRFieldDraft,
} from "./AIReqIRFieldForm.js";
import { proposalProcessLabel } from "./proposalColumns.js";

const fieldGroups = [
  {
    zh: "计划与工作量",
    en: "Planning and workload",
    keys: ["domain", "pi", "iterateId", "estimatedWorkloadManday", "sumWorkloadManday"],
  },
  {
    zh: "进展与属性",
    en: "Progress and attributes",
    keys: [
      "process",
      "priorityLevel",
      "health_degree",
      "implTracingState",
      "serviceName",
      "pmsNetworkSecurityIdentity",
    ],
  },
  { zh: "责任分工", en: "Responsibility", keys: ["owner", "seId", "de", "te", "delivererOwner"] },
  {
    zh: "交付时间",
    en: "Delivery dates",
    keys: ["developEndTime", "testingEndTime", "expectedImplementationDate"],
  },
  {
    zh: "来源与开发要求",
    en: "Source and development requirements",
    keys: ["demandSource", "correspondingCategory", "needBreak", "needDevelop"],
  },
];
const groupedKeys = new Set(fieldGroups.flatMap(({ keys }) => keys));

// 详情、展开行和单元格可独立卸载。同一数据源内，草稿按项目、IR 和字段归属。
const irDrafts = new WeakMap<AIReqDataSource, Map<string, IRFieldDraft>>();
function draftKey(projectId: string, irId: string, field: string) {
  return JSON.stringify([projectId, irId, field]);
}

function receiptMessage(status: AIReqRequirementEditReceipt["status"], zh: boolean) {
  if (status === "conflict")
    return zh
      ? "云龙中的值已变化，已保留你的草稿。"
      : "CloudDragon changed this value. Your draft is kept.";
  if (status === "unconfirmed")
    return zh
      ? "云龙未确认本次修改，已保留你的草稿。"
      : "CloudDragon did not confirm the update. Your draft is kept.";
  return zh ? "已保存到云龙。" : "Saved to CloudDragon.";
}

export function AIReqIRFieldEditor({
  target,
  zh,
  onReceipt,
  readonlyWorkload,
  singleField,
  onCancel,
}: {
  target: AIReqObjectRef;
  zh: boolean;
  onReceipt?: (receipt: AIReqRequirementEditReceipt) => void;
  readonlyWorkload?: string | number;
  singleField?: string;
  onCancel?: () => void;
}) {
  const source = useAIReqDataSource();
  const { projectId, irId } = target;
  const searchId = useId();
  const [attempt, setAttempt] = useState(0);
  const [fields, setFields] = useState<AIReqEditableRequirementField[]>();
  const [loadError, setLoadError] = useState<string>();
  const [query, setQuery] = useState("");
  const [editing, setEditing] = useState<string>();
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<{ error: boolean; text: string }>();
  const [, renderDraft] = useState(0);
  const inFlight = useRef(false);

  function setDraft(field: string, draft: IRFieldDraft | undefined) {
    const key = draftKey(projectId, irId, field);
    let drafts = irDrafts.get(source);
    if (draft) {
      if (!drafts) {
        drafts = new Map();
        irDrafts.set(source, drafts);
      }
      drafts.set(key, draft);
    } else drafts?.delete(key);
    renderDraft((version) => version + 1);
  }

  useEffect(() => {
    let live = true;
    void source.readRequirementEditFields({ projectId, irId }).then(
      (fields) => {
        if (!live) return;
        const drafts = irDrafts.get(source);
        for (const { field } of fields) {
          const key = draftKey(projectId, irId, field);
          const draft = drafts?.get(key);
          if (draft?.review === "read-required") drafts?.set(key, { ...draft, review: "ready" });
        }
        setFields(fields);
        setLoadError(undefined);
      },
      (cause: unknown) => {
        if (live)
          setLoadError(
            formatUserFacingError(
              cause,
              zh ? "无法读取云龙字段。" : "Could not load CloudDragon fields.",
            ),
          );
      },
    );
    return () => {
      live = false;
    };
  }, [attempt, irId, projectId, source, zh]);

  function reload() {
    setLoadError(undefined);
    setAttempt((prior) => prior + 1);
  }

  async function save(field: AIReqEditableRequirementField, draft: IRFieldDraft) {
    if (inFlight.current || draft.review === "read-required") return;
    inFlight.current = true;
    setSaving(true);
    setFeedback(undefined);
    const key = draftKey(projectId, irId, field.field);
    // 其他入口可能在本次保存期间修改同一字段，不能清掉后来输入的草稿。
    function settleDraft(next: IRFieldDraft | undefined) {
      const current = irDrafts.get(source)?.get(key);
      if (!current || current === draft) setDraft(field.field, next);
    }
    try {
      const receipt = await source.editRequirementField(target, {
        field: field.field,
        value: draft.value,
        format: draft.json ? "json" : "text",
        expected: draft.review === "ready" ? field.value : draft.expected,
      });
      if (receipt.status === "confirmed") {
        settleDraft(undefined);
        setEditing(undefined);
      } else {
        settleDraft({ ...draft, review: "read-required" });
      }
      setFeedback({
        error: receipt.status !== "confirmed",
        text: receiptMessage(receipt.status, zh),
      });
      onReceipt?.(receipt);
      if (receipt.target.irId === irId && receipt.target.projectId === projectId) reload();
    } catch (cause) {
      settleDraft({ ...draft, review: "read-required" });
      setFeedback({
        error: true,
        text: formatUserFacingError(
          cause,
          zh
            ? "无法确认保存。草稿已保留，请重新读取云龙当前值。"
            : "The update could not be confirmed. Reload the current value before retrying.",
        ),
      });
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  }

  function renderForm(field: AIReqEditableRequirementField) {
    const draft =
      irDrafts.get(source)?.get(draftKey(projectId, irId, field.field)) ?? initialIRDraft(field);
    return (
      <AIReqIRFieldForm
        key={field.field}
        field={field}
        draft={draft}
        zh={zh}
        saving={saving}
        onChange={(next) => setDraft(field.field, next)}
        onSave={() => void save(field, draft)}
        onRead={reload}
        onDiscard={() => {
          setDraft(field.field, undefined);
          setFeedback(undefined);
          setEditing(undefined);
          if (onCancel) onCancel();
          else
            document.getElementById(`${searchId}-${field.field}`)?.focus({ preventScroll: true });
        }}
      />
    );
  }

  const needle = query.trim().toLowerCase();
  const workload: AIReqEditableRequirementField = {
    field: "sumWorkloadManday",
    label: zh ? "卷积工作量" : "Total workload",
    value: readonlyWorkload,
    type: "number",
    required: false,
    options: [],
  };
  const visible =
    fields &&
    [...fields, workload].filter(
      ({ field, label }) =>
        !needle || field.toLowerCase().includes(needle) || label.toLowerCase().includes(needle),
    );
  const byField = new Map(visible?.map((field) => [field.field, field]));
  const other = visible?.filter(({ field }) => !groupedKeys.has(field)) ?? [];
  const selected = singleField && fields?.find(({ field }) => field === singleField);

  function rows(list: AIReqEditableRequirementField[]) {
    return (
      <dl className="divide-y divide-border">
        {list.map((field) => {
          const active = editing === field.field;
          const current = displayIRFieldValue(field, zh);
          const hasDraft = irDrafts.get(source)?.has(draftKey(projectId, irId, field.field));
          return (
            <div
              key={field.field}
              className="grid grid-cols-[minmax(5rem,0.8fr)_minmax(0,1.4fr)] items-start gap-x-2 gap-y-2 py-2"
            >
              <dt
                className="min-w-0 wrap-anywhere pt-1 text-ui-caption text-foreground-subtle"
                title={field.field}
              >
                {field.label}
              </dt>
              <dd className="min-w-0">
                {field === workload ? (
                  <span className="inline-flex min-h-7 items-center gap-1 text-ui-caption tabular-nums">
                    {current && current !== "null"
                      ? `${current} ${zh ? "人天" : "person-days"}`
                      : "—"}
                    <span className="text-foreground-subtle">{zh ? "只读" : "Read only"}</span>
                  </span>
                ) : (
                  <Button
                    id={`${searchId}-${field.field}`}
                    type="button"
                    size="sm"
                    variant="outline"
                    aria-label={zh ? `编辑${field.label}` : `Edit ${field.label}`}
                    aria-expanded={active}
                    title={current || undefined}
                    disabled={saving}
                    className="h-auto min-h-7 w-full justify-between gap-2 py-0.5 text-left"
                    onClick={() => {
                      setFeedback(undefined);
                      setEditing(active ? undefined : field.field);
                    }}
                  >
                    <span className="min-w-0 truncate">{current || "—"}</span>
                    {hasDraft ? (
                      <span className="shrink-0 text-ui-caption text-foreground-subtle">
                        {zh ? "草稿" : "Draft"}
                      </span>
                    ) : (
                      <Pencil aria-hidden="true" />
                    )}
                  </Button>
                )}
              </dd>
              {active && (
                <dd className="col-span-2 min-w-0 rounded-md border border-border bg-card p-2.5">
                  {renderForm(field)}
                </dd>
              )}
            </div>
          );
        })}
      </dl>
    );
  }

  return (
    <div className="flex min-h-0 min-w-0 flex-col gap-3">
      {(!singleField || feedback) && (
        <div className="shrink-0 space-y-2">
          {!singleField && (
            <>
              <label htmlFor={searchId} className="sr-only">
                {zh ? "搜索字段" : "Find a field"}
              </label>
              <Input
                id={searchId}
                autoFocus
                placeholder={zh ? "搜索字段" : "Find a field"}
                value={query}
                readOnly={saving}
                onChange={(event) => setQuery(event.currentTarget.value)}
              />
            </>
          )}
          {feedback && (
            <p
              role={feedback.error ? "alert" : "status"}
              className={feedback.error ? "text-destructive" : "text-foreground-subtle"}
            >
              {feedback.text}
            </p>
          )}
        </div>
      )}
      <div className="min-h-0 min-w-0 overflow-y-auto overscroll-contain">
        {loadError && (
          <div className="space-y-2 py-2">
            <p role="alert" className="text-destructive">
              {loadError}
            </p>
            <Button type="button" variant="outline" onClick={reload}>
              {zh ? "重试读取" : "Retry loading"}
            </Button>
          </div>
        )}
        {!fields ? (
          !loadError && (
            <p role="status" className="py-3 text-foreground-subtle">
              {zh ? "正在读取云龙字段…" : "Loading CloudDragon fields…"}
            </p>
          )
        ) : singleField ? (
          selected ? (
            renderForm(selected)
          ) : (
            <p role="status" className="py-1 text-foreground-subtle">
              {zh ? "云龙未将此字段标为可编辑。" : "CloudDragon marks this field as read only."}
            </p>
          )
        ) : !visible?.length ? (
          <div className="space-y-2 py-3 text-foreground-subtle">
            <p role="status">{zh ? "没有匹配字段。" : "No matching fields."}</p>
            <Button type="button" variant="ghost" onClick={() => setQuery("")}>
              {zh ? "清空搜索" : "Clear search"}
            </Button>
          </div>
        ) : (
          <div className="space-y-4 pb-2">
            {fieldGroups.map((group) => {
              const list = group.keys.flatMap((key) => byField.get(key) ?? []);
              return (
                list.length > 0 && (
                  <section key={group.en} aria-label={group[zh ? "zh" : "en"]}>
                    <h3 className="border-b border-border pb-1 text-ui-caption font-semibold">
                      {group[zh ? "zh" : "en"]}
                    </h3>
                    {rows(list)}
                  </section>
                )
              );
            })}
            {other.length > 0 && (
              <details open={needle ? true : undefined}>
                <summary className="cursor-pointer text-ui-caption font-semibold">
                  {zh ? "其他字段" : "Other fields"}
                </summary>
                {rows(other)}
              </details>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

export function AIReqIRCellEdit({
  target,
  field,
  label,
  zh,
  children,
}: {
  target: AIReqObjectRef;
  field: string;
  label: string;
  zh: boolean;
  children?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const name = zh ? `编辑${label}` : `Edit ${label}`;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={name}
          title={name}
          className={`relative flex min-h-6 min-w-0 cursor-pointer items-center rounded-sm text-left outline-none hover:bg-hover focus-visible:ring-1 focus-visible:ring-input-border-focused ${children ? "w-full" : "shrink-0 px-1.5"}`}
        >
          {children && <span className="min-w-0">{children}</span>}
          <Pencil
            aria-hidden="true"
            className={`size-3 shrink-0 text-foreground-subtle ${children ? "pointer-events-none absolute -right-3 opacity-0 group-hover/row:opacity-100 group-focus-within/row:opacity-100" : ""}`}
          />
        </button>
      </PopoverTrigger>
      <PopoverContent
        aria-label={name}
        align="start"
        className="z-[75] w-80 max-w-[calc(100vw-2rem)] gap-2 p-3"
      >
        <h2 className="text-ui-base font-semibold">
          {name} · <span className="font-mono">{target.irId}</span>
        </h2>
        {open && (
          <AIReqIRFieldEditor
            target={target}
            zh={zh}
            singleField={field}
            onCancel={() => setOpen(false)}
            onReceipt={({ status }) => {
              if (status === "confirmed") {
                setOpen(false);
                toast(`${target.irId} · ${receiptMessage(status, zh)}`, {
                  variant: "success",
                  position: "bottom-center",
                });
              }
            }}
          />
        )}
      </PopoverContent>
    </Popover>
  );
}

const quickOptions = {
  process: ["初始", "分析", "开发", "测试", "完成"],
  priorityLevel: ["高", "中", "低"],
};
const priorityLabels = new Map([
  ["高", "High"],
  ["中", "Medium"],
  ["低", "Low"],
]);

export function AIReqIRQuickEdit({
  target,
  field,
  value,
  zh,
}: {
  target: AIReqObjectRef;
  field: keyof typeof quickOptions;
  value?: string | number;
  zh: boolean;
}) {
  const source = useAIReqDataSource();
  const [saving, setSaving] = useState(false);
  const [open, setOpen] = useState(false);
  const inFlight = useRef(false);
  const hintId = useId();
  const hint = zh
    ? "选择后立即保存到云龙"
    : "Choosing an option saves it to CloudDragon immediately";
  const priority = field === "priorityLevel";
  const fieldLabel = priority ? (zh ? "优先级" : "priority") : zh ? "进展" : "status";
  const label = zh ? `编辑${fieldLabel}` : `Edit ${fieldLabel}`;
  function valueLabel(value: string) {
    if (!priority) return proposalProcessLabel(value, zh);
    return zh ? value : (priorityLabels.get(value) ?? value);
  }
  function renderValue(value: string) {
    if (!priority) return valueLabel(value);
    return (
      <>
        <Flag
          aria-hidden="true"
          className={`size-3.5 ${value === "高" ? "text-destructive" : value === "中" ? "text-warning" : "text-foreground-subtle"}`}
        />
        {valueLabel(value)}
      </>
    );
  }
  async function change(next: string) {
    if (inFlight.current || next === value) return;
    inFlight.current = true;
    setSaving(true);
    try {
      const result = await source.editRequirementField(target, {
        field,
        value: next,
        format: "text",
        expected: value ?? null,
      });
      if (result.status === "confirmed") {
        const confirmed = result.detail.fields.find(({ name }) => name === field)?.value;
        const message = confirmed
          ? zh
            ? `已将${fieldLabel}保存为「${valueLabel(confirmed)}」`
            : `Saved ${fieldLabel} as “${valueLabel(confirmed)}”`
          : receiptMessage(result.status, zh);
        toast(message, { variant: "success", position: "bottom-center" });
      } else {
        toast(receiptMessage(result.status, zh), { variant: "warning", position: "bottom-center" });
      }
    } catch (cause) {
      toast(
        formatUserFacingError(
          cause,
          zh ? "无法确认保存，请刷新后核对。" : "Could not confirm the update. Refresh to check.",
        ),
        { variant: "warning", position: "bottom-center" },
      );
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  }
  const shown = value === undefined ? "" : String(value);
  const placeholder = shown ? renderValue(shown) : "—";
  return (
    <Select
      open={open}
      onOpenChange={(next) => {
        if (!next || !inFlight.current) setOpen(next);
      }}
      value={quickOptions[field].includes(shown) ? shown : ""}
      onValueChange={(next) => void change(next)}
    >
      <SelectTrigger
        aria-label={label}
        aria-description={hint}
        aria-busy={saving}
        aria-disabled={saving || undefined}
        size="sm"
        variant="outline"
        className="min-h-7 min-w-14 gap-1 px-1.5 text-ui-caption"
        indicator={
          saving ? (
            <LoaderCircle
              aria-hidden="true"
              className="size-3 animate-spin motion-reduce:animate-none"
            />
          ) : undefined
        }
      >
        <SelectValue placeholder={placeholder} />
      </SelectTrigger>
      <SelectContent
        position="popper"
        align="start"
        aria-describedby={hintId}
        className="z-[90] min-w-44 max-w-64"
      >
        <div
          id={hintId}
          className="border-b border-border px-2 py-1.5 text-ui-caption text-foreground-subtle"
        >
          {hint}
        </div>
        {quickOptions[field].map((option) => (
          <SelectItem key={option} value={option}>
            {renderValue(option)}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
