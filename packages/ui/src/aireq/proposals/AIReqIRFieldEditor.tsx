import { useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { CircleAlert, Flag, LoaderCircle, Pencil } from "lucide-react";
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
import { useAIReqDataSource, useIRFieldDrafts, type IRFieldDraft } from "../data-source.js";
import { AIReqIRFieldForm, displayIRFieldValue, initialIRDraft } from "./AIReqIRFieldForm.js";
import { proposalProcessLabel } from "./proposalColumns.js";

const fieldGroups = [
  { zh: "标题与描述", en: "Title and description", keys: ["name", "description"] },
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
const searchAliases: Record<string, readonly string[]> = {
  description: ["描述", "详情", "原始描述", "description"],
  pi: ["PI", "版本", "release", "version"],
};

function draftKey(projectId: string, irId: string, field?: string) {
  return JSON.stringify([projectId, irId, field]);
}

function useIRFieldWrite(source: AIReqDataSource, key: string) {
  const scope = useMemo(() => ({ source, key }), [source, key]);
  const pending = useRef<(() => void) | undefined>(undefined);
  const [savingScope, setSavingScope] = useState<typeof scope>();
  useLayoutEffect(() => {
    return () => {
      // 面板卸载或数据源被替换时，先保留待核对草稿，不让旧回执再改草稿或当前界面。
      pending.current?.();
      pending.current = undefined;
    };
  }, [scope]);
  return {
    saving: savingScope === scope,
    start(abandon: () => void) {
      if (pending.current) return;
      pending.current = abandon;
      setSavingScope(scope);
      return {
        current: () => pending.current === abandon,
        finish() {
          if (pending.current !== abandon) return;
          pending.current = undefined;
          setSavingScope(undefined);
        },
      };
    },
  };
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
  onFieldsRead,
  readonlyWorkload,
  singleField,
  onCancel,
}: {
  target: AIReqObjectRef;
  zh: boolean;
  onReceipt?: (receipt: AIReqRequirementEditReceipt) => void;
  onFieldsRead?: (fields: AIReqEditableRequirementField[]) => void;
  readonlyWorkload?: string | number;
  singleField?: string;
  onCancel?: () => void;
}) {
  const source = useAIReqDataSource();
  const drafts = useIRFieldDrafts();
  const { projectId, irId } = target;
  const scopeKey = draftKey(projectId, irId, singleField);
  const { saving, start } = useIRFieldWrite(source, scopeKey);
  const searchId = useId();
  const searchInput = useRef<HTMLInputElement>(null);
  const [attempt, setAttempt] = useState(0);
  const [read, setRead] = useState<{
    source: AIReqDataSource;
    scopeKey: string;
    fields?: AIReqEditableRequirementField[];
    error?: string;
  }>();
  const currentRead = read?.source === source && read.scopeKey === scopeKey ? read : undefined;
  const fields = currentRead?.fields;
  const loadError = currentRead?.error;
  const [query, setQuery] = useState("");
  const [editing, setEditing] = useState<string>();
  const [feedback, setFeedback] = useState<{ error: boolean; text: string }>();
  const [, renderDraft] = useState(0);

  function setDraft(field: string, draft: IRFieldDraft | undefined) {
    const key = draftKey(projectId, irId, field);
    if (draft) drafts.set(key, draft);
    else drafts.delete(key);
    renderDraft((version) => version + 1);
  }

  useLayoutEffect(() => {
    let live = true;
    void source.readRequirementEditFields({ projectId, irId }).then(
      (fields) => {
        if (!live) return;
        for (const { field } of fields) {
          const key = draftKey(projectId, irId, field);
          const draft = drafts.get(key);
          if (draft?.review === "read-required") drafts.set(key, { ...draft, review: "ready" });
        }
        setRead({
          source,
          scopeKey,
          fields: fields.map((field) =>
            field.field === "description"
              ? { ...field, label: zh ? "描述" : "Description" }
              : field,
          ),
        });
        onFieldsRead?.(fields);
      },
      (cause: unknown) => {
        if (!live) return;
        const error = formatUserFacingError(
          cause,
          zh ? "无法读取云龙字段。" : "Could not load CloudDragon fields.",
        );
        setRead((previous) => ({
          source,
          scopeKey,
          fields:
            previous?.source === source && previous.scopeKey === scopeKey
              ? previous.fields
              : undefined,
          error,
        }));
      },
    );
    return () => {
      live = false;
    };
  }, [attempt, drafts, irId, onFieldsRead, projectId, scopeKey, source, zh]);

  function reload() {
    if (currentRead?.error) setRead({ ...currentRead, error: undefined });
    setAttempt((prior) => prior + 1);
  }

  async function save(field: AIReqEditableRequirementField, draft: IRFieldDraft) {
    const key = draftKey(projectId, irId, field.field);
    if (draft.review === "read-required" || drafts.get(key) !== draft) return;
    // 草稿身份也必须匹配：其他入口可能已改写或放弃本次提交所用的草稿。
    const write = start(() => {
      if (drafts.get(key) === draft) drafts.set(key, { ...draft, review: "read-required" });
    });
    if (!write) return;
    setFeedback(undefined);
    try {
      const receipt = await source.editRequirementField(target, {
        field: field.field,
        value: draft.value,
        format: draft.json ? "json" : "text",
        expected: draft.review === "ready" ? field.value : draft.expected,
      });
      if (!write.current() || drafts.get(key) !== draft) return;
      if (receipt.status === "confirmed") {
        setDraft(field.field, undefined);
        returnToField(field.field);
      } else {
        setDraft(field.field, { ...draft, review: "read-required" });
      }
      setFeedback({
        error: receipt.status !== "confirmed",
        text:
          receipt.status === "confirmed"
            ? zh
              ? `${field.label}已保存到云龙。`
              : `Saved ${field.label} to CloudDragon.`
            : receiptMessage(receipt.status, zh),
      });
      onReceipt?.(receipt);
      if (receipt.target.irId === irId && receipt.target.projectId === projectId) reload();
    } catch (cause) {
      if (!write.current() || drafts.get(key) !== draft) return;
      setDraft(field.field, { ...draft, review: "read-required" });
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
      write.finish();
    }
  }

  function returnToField(field: string) {
    setEditing(undefined);
    // 描述模式会卸载字段列表，等列表重新挂载后再恢复焦点。
    requestAnimationFrame(() => {
      document.getElementById(`${searchId}-${field}`)?.focus();
    });
  }

  function renderForm(field: AIReqEditableRequirementField, expanded = false) {
    const draft = drafts.get(draftKey(projectId, irId, field.field)) ?? initialIRDraft(field);
    return (
      <AIReqIRFieldForm
        key={field.field}
        field={field}
        draft={draft}
        zh={zh}
        saving={saving}
        expanded={expanded}
        onChange={(next) => setDraft(field.field, next)}
        onSave={() => void save(field, draft)}
        onRead={reload}
        onDiscard={() => {
          setDraft(field.field, undefined);
          setFeedback(undefined);
          if (onCancel) onCancel();
          else returnToField(field.field);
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
        !needle ||
        [field, label, ...(searchAliases[field] ?? [])].some((word) =>
          word.toLowerCase().includes(needle),
        ),
    );
  const byField = new Map(visible?.map((field) => [field.field, field]));
  const other = visible?.filter(({ field }) => !groupedKeys.has(field)) ?? [];
  const selected = singleField && fields?.find(({ field }) => field === singleField);
  const focusedDescription =
    !singleField && editing === "description"
      ? fields?.find(({ field }) => field === editing)
      : undefined;
  const hasDrafts = fields?.some(({ field }) => drafts.has(draftKey(projectId, irId, field)));

  function rows(list: AIReqEditableRequirementField[]) {
    return (
      <dl className="divide-y divide-border">
        {list.map((field) => {
          const active = editing === field.field;
          const current = displayIRFieldValue(field, zh);
          const hasDraft = drafts.has(draftKey(projectId, irId, field.field));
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
                    <span className="min-w-0 truncate">
                      {current || "—"}
                      {current &&
                        field.field === "estimatedWorkloadManday" &&
                        (zh ? " 人天" : " person-days")}
                    </span>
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
    <div
      className={`flex min-h-0 min-w-0 flex-col gap-3 ${focusedDescription ? "flex-1" : ""}`}
      data-aireq-description-editing={focusedDescription ? "" : undefined}
    >
      {(!singleField || feedback || hasDrafts) && (
        <div className="shrink-0 space-y-2">
          {focusedDescription ? (
            <Button
              variant="ghost"
              size="sm"
              disabled={saving}
              onClick={() => returnToField("description")}
            >
              {zh ? "返回字段" : "Back to fields"}
            </Button>
          ) : (
            !singleField && (
              <>
                <label htmlFor={searchId} className="sr-only">
                  {zh ? "搜索字段" : "Find a field"}
                </label>
                <Input
                  ref={searchInput}
                  id={searchId}
                  autoFocus
                  placeholder={zh ? "搜索字段" : "Find a field"}
                  value={query}
                  readOnly={saving}
                  onChange={(event) => setQuery(event.currentTarget.value)}
                />
              </>
            )
          )}
          {hasDrafts && (
            <p className="text-ui-caption text-foreground-subtle">
              {zh
                ? "草稿保留在当前页面，刷新会清除。"
                : "Drafts are kept on this page until it is reloaded."}
            </p>
          )}
          {!singleField && !focusedDescription && !hasDrafts && (
            <p className="text-ui-caption text-foreground-subtle">
              {zh ? "此处修改云龙 IR 字段。" : "Edits here update the CloudDragon IR."}
            </p>
          )}
          {feedback && (
            <p
              role={feedback.error ? "alert" : "status"}
              className={feedback.error ? "text-destructive" : "text-foreground-subtle"}
            >
              {feedback.text}
            </p>
          )}
          {focusedDescription && loadError && (
            <p role="alert" className="text-destructive">
              {loadError}
            </p>
          )}
        </div>
      )}
      {focusedDescription ? (
        renderForm(focusedDescription, true)
      ) : (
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
              <Button
                type="button"
                variant="ghost"
                onClick={() => {
                  setQuery("");
                  searchInput.current?.focus();
                }}
              >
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
      )}
    </div>
  );
}

export function AIReqIRCellEdit({
  target,
  field,
  label,
  zh,
  enabled,
  children,
}: {
  target: AIReqObjectRef;
  field: string;
  label: string;
  zh: boolean;
  enabled: boolean;
  children?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const name = zh ? `编辑${label}` : `Edit ${label}`;
  const slot = `relative flex min-h-6 min-w-0 items-center ${children ? "w-full" : "w-6 shrink-0 justify-center"}`;
  const display = children && <span className="min-w-0 w-full">{children}</span>;
  if (!enabled) return <span className={slot}>{display}</span>;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={name}
          title={name}
          className={`${slot} cursor-pointer rounded-sm [text-align:inherit] outline-none hover:bg-hover focus-visible:ring-1 focus-visible:ring-input-border-focused`}
        >
          {display}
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
  readOnly,
}: {
  target: AIReqObjectRef;
  field: keyof typeof quickOptions;
  value?: string | number;
  zh: boolean;
  readOnly?: ReactNode;
}) {
  const source = useAIReqDataSource();
  const drafts = useIRFieldDrafts();
  const key = draftKey(target.projectId, target.irId, field);
  const { saving, start } = useIRFieldWrite(source, key);
  const [open, setOpen] = useState(false);
  const [reviewOpen, setReviewOpen] = useState(false);
  const quickTrigger = useRef<HTMLButtonElement>(null);
  const hintId = useId();
  const priority = field === "priorityLevel";
  const fieldLabel = priority ? (zh ? "优先级" : "priority") : zh ? "进展" : "status";
  const label = zh ? `编辑${fieldLabel}` : `Edit ${fieldLabel}`;
  const reviewLabel = zh ? `核对${fieldLabel}` : `Review ${fieldLabel}`;
  const pendingDraft = !saving && drafts.has(key);
  const hint = pendingDraft
    ? zh
      ? "有待核对的修改"
      : "An edit is awaiting review"
    : zh
      ? "选择后立即保存到云龙"
      : "Choosing an option saves it to CloudDragon immediately";
  function closeReview() {
    setReviewOpen(false);
    requestAnimationFrame(() => quickTrigger.current?.focus());
  }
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
    if (saving || next === value) return;
    if (drafts.has(key)) {
      setReviewOpen(true);
      return;
    }
    const draft: IRFieldDraft = { value: next, json: false, expected: value ?? null };
    function preserveSelection() {
      if (drafts.get(key) === draft) drafts.set(key, { ...draft, review: "read-required" });
    }
    const write = start(preserveSelection);
    if (!write) return;
    drafts.set(key, draft);
    try {
      const result = await source.editRequirementField(target, {
        field,
        value: next,
        format: "text",
        expected: value ?? null,
      });
      if (!write.current() || drafts.get(key) !== draft) return;
      if (result.status === "confirmed") {
        drafts.delete(key);
        const confirmed = result.detail.fields.find(({ name }) => name === field)?.value;
        const message = confirmed
          ? zh
            ? `已将${fieldLabel}保存为「${valueLabel(confirmed)}」`
            : `Saved ${fieldLabel} as “${valueLabel(confirmed)}”`
          : receiptMessage(result.status, zh);
        toast(message, { variant: "success", position: "bottom-center" });
      } else {
        preserveSelection();
        toast(receiptMessage(result.status, zh), { variant: "warning", position: "bottom-center" });
      }
    } catch (cause) {
      if (!write.current() || drafts.get(key) !== draft) return;
      preserveSelection();
      toast(
        formatUserFacingError(
          cause,
          zh
            ? "无法确认保存。已保留选择，请核对当前值。"
            : "Save not confirmed. Review your retained selection.",
        ),
        { variant: "warning", position: "bottom-center" },
      );
    } finally {
      write.finish();
    }
  }
  const shown = value === undefined ? "" : String(value);
  const placeholder = shown ? renderValue(shown) : "—";
  const slot = "inline-flex min-h-7 w-16 max-w-full flex-wrap items-center gap-1";
  if (readOnly !== undefined) {
    return (
      <span className={slot}>
        <span className="max-w-full truncate">{readOnly}</span>
      </span>
    );
  }
  return (
    <span className={slot}>
      <Select
        open={open}
        onOpenChange={(next) => {
          if (!next || !saving) setOpen(next);
        }}
        value={quickOptions[field].includes(shown) ? shown : ""}
        onValueChange={(next) => void change(next)}
      >
        <SelectTrigger
          ref={quickTrigger}
          aria-label={label}
          aria-description={hint}
          aria-busy={saving}
          aria-disabled={saving || undefined}
          size="sm"
          variant="outline"
          className="min-h-7 w-16 max-w-full gap-1 px-1.5 text-ui-caption"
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
      {pendingDraft && (
        <Popover open={reviewOpen} onOpenChange={setReviewOpen}>
          <PopoverTrigger asChild>
            <Button
              type="button"
              size="icon-xs"
              variant="ghost"
              aria-label={reviewLabel}
              title={reviewLabel}
            >
              <CircleAlert aria-hidden="true" className="text-warning" />
            </Button>
          </PopoverTrigger>
          <PopoverContent
            align="start"
            aria-label={reviewLabel}
            className="z-[75] w-80 max-w-[calc(100vw-2rem)] gap-2 p-3"
          >
            <h2 className="text-ui-base font-semibold">
              {reviewLabel} · {target.irId}
            </h2>
            <AIReqIRFieldEditor
              target={target}
              zh={zh}
              singleField={field}
              onCancel={closeReview}
              onReceipt={({ status }) => {
                if (status === "confirmed") {
                  closeReview();
                  toast(
                    zh ? `${fieldLabel}已保存到云龙。` : `Saved ${fieldLabel} to CloudDragon.`,
                    { variant: "success" },
                  );
                }
              }}
            />
          </PopoverContent>
        </Popover>
      )}
    </span>
  );
}
