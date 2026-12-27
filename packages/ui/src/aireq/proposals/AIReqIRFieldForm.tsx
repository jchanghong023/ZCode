import { displayEmployeeNumber } from "../identity.js";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button.js";
import { Input } from "@/components/ui/input.js";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select.js";
import { Textarea } from "@/components/ui/textarea.js";
import { AIREQ_EMPLOYEE_ACCOUNT_PATTERN, type AIReqEditableRequirementField } from "../contract.js";
import type { IRFieldDraft } from "../data-source.js";
import { AIReqPersonPicker } from "../shell/AIReqPersonPicker.js";
import { AIReqIRChoicePicker } from "./AIReqIRChoicePicker.js";
import { AIReqIRDescriptionEditor } from "./AIReqIRDescriptionEditor.js";

const people = new Set(["owner", "seId", "de", "te", "delivererOwner"]);
const numbers = new Set(["estimatedWorkloadManday", "pmsWorkloadKloc"]);
const structured = new Set(["labels", "relatedOwner", "board"]);
const booleanFields: Record<string, true> = {
  needBreak: true,
  needDevelop: true,
  isRelatedMicroService: true,
  isRelatedDoc: true,
  isRelatedArc: true,
};
const dateFields = new Set(["developEndTime", "testingEndTime", "expectedImplementationDate"]);
const searchableChoices = new Set(["domain", "pi", "iterateId", "serviceName"]);
const closedChoices = new Set([
  "process",
  "priorityLevel",
  "health_degree",
  "implTracingState",
  "pmsNetworkSecurityIdentity",
  "correspondingCategory",
  "domain",
  "pi",
  "iterateId",
]);

// 云龙描述是 HTML；列表预览、title 与冲突对照只显示正文，避免直出标签源码。
function descriptionText(value: unknown): string {
  if (typeof value !== "string") return "";
  const template = document.createElement("template");
  // 段落和换行先补空格，否则相邻块的文字会被 textContent 拼在一起。
  template.innerHTML = value.replace(/<\/(?:p|div|li|h[1-6]|tr|blockquote|pre)>|<br\s*\/?>/gi, " ");
  return (template.content.textContent ?? "").replace(/\s+/g, " ").trim();
}

export function displayIRFieldValue(field: AIReqEditableRequirementField, zh: boolean): string {
  const raw = field.value;
  if (field.field === "description") return descriptionText(raw);
  if (people.has(field.field) && typeof raw === "string")
    return displayEmployeeNumber(field.currentLabel ?? raw);
  if (field.field === "relatedOwner" && Array.isArray(raw))
    return JSON.stringify(raw, (_key, entry: unknown) =>
      typeof entry === "string" ? displayEmployeeNumber(entry) : entry,
    );
  return (
    field.currentLabel ??
    field.options.find(({ value }) => value === (typeof raw === "number" ? String(raw) : raw))
      ?.label ??
    (typeof raw === "boolean"
      ? raw
        ? zh
          ? "是"
          : "Yes"
        : zh
          ? "否"
          : "No"
      : raw == null
        ? ""
        : typeof raw === "object"
          ? JSON.stringify(raw)
          : String(raw))
  );
}

function isNumeric(field: AIReqEditableRequirementField) {
  return numbers.has(field.field) || field.type === "number" || typeof field.value === "number";
}
function isBoolean(field: AIReqEditableRequirementField) {
  return (
    Object.hasOwn(booleanFields, field.field) ||
    field.type === "boolean" ||
    typeof field.value === "boolean"
  );
}

export function initialIRDraft(field: AIReqEditableRequirementField): IRFieldDraft {
  if (field.field === "relatedOwner") {
    const selected = Array.isArray(field.value)
      ? field.value
      : typeof field.value === "string"
        ? field.value.split(";").filter(Boolean)
        : [];
    return { json: true, value: JSON.stringify(selected), expected: field.value };
  }
  if (people.has(field.field))
    return { json: false, value: String(field.value ?? ""), expected: field.value };
  if (dateFields.has(field.field) || field.field === "description")
    return { json: false, value: String(field.value ?? ""), expected: field.value };
  const json =
    isNumeric(field) ||
    isBoolean(field) ||
    (field.value != null && typeof field.value === "object") ||
    ["array", "object"].includes(field.type ?? "") ||
    (field.value == null && structured.has(field.field));
  return {
    json,
    value: json ? JSON.stringify(field.value ?? null, null, 2) : String(field.value ?? ""),
    expected: field.value,
  };
}

function draftValue(draft: IRFieldDraft): unknown {
  if (!draft.json) return draft.value;
  try {
    return JSON.parse(draft.value);
  } catch {
    return undefined;
  }
}

export function AIReqIRFieldForm({
  field,
  draft,
  zh,
  saving,
  expanded = false,
  onChange,
  onSave,
  onDiscard,
  onRead,
}: {
  field: AIReqEditableRequirementField;
  draft: IRFieldDraft;
  zh: boolean;
  saving: boolean;
  expanded?: boolean;
  onChange: (draft: IRFieldDraft) => void;
  onSave: () => void;
  onDiscard: () => void;
  onRead: () => void;
}) {
  const id = useId();
  const control = useRef<HTMLDivElement>(null);
  const [error, setError] = useState<string>();
  const { value, json, review } = draft;
  // 云龙目录可能将进展标为非必填，但写入接口只接受有效进展，不能提交空字符串。
  const required = field.required || field.field === "process";
  const numeric = isNumeric(field);
  const boolean = isBoolean(field);
  const multiplePeople = field.field === "relatedOwner";
  const isPerson = multiplePeople || people.has(field.field);
  const date = dateFields.has(field.field);
  const description = field.field === "description";
  const multipleServices =
    field.field === "serviceName" && (field.type === "array" || Array.isArray(field.value));
  const hasStructuredServices =
    multipleServices &&
    Array.isArray(field.value) &&
    field.value.some((item) => typeof item !== "string");
  const choices = boolean
    ? [
        { value: "true", label: zh ? "是" : "Yes" },
        { value: "false", label: zh ? "否" : "No" },
      ]
    : hasStructuredServices
      ? []
      : field.options;
  const unavailable = closedChoices.has(field.field) && !choices.length;
  const allowJson =
    !numeric && !boolean && !date && !description && !unavailable && !choices.length && !isPerson;
  const current = displayIRFieldValue(field, zh);
  const parsed = draftValue(draft);
  // 门户的人员条目也可能是对象。提供下拉选择键，但提交时必须保留原始值。
  const relatedPeople = new Map<string, unknown>();
  const preservedOptions = new Map<string, string>();
  if (multiplePeople && Array.isArray(parsed)) {
    parsed.forEach((entry: unknown, index) => {
      if (
        typeof entry === "string" &&
        AIREQ_EMPLOYEE_ACCOUNT_PATTERN.test(entry) &&
        !relatedPeople.has(entry)
      ) {
        relatedPeople.set(entry, entry);
      } else {
        const key = `legacy:${index}`;
        relatedPeople.set(key, entry);
        preservedOptions.set(
          key,
          typeof entry === "string"
            ? displayEmployeeNumber(entry)
            : JSON.stringify(entry, (_key, item: unknown) =>
                typeof item === "string" ? displayEmployeeNumber(item) : item,
              ),
        );
      }
    });
  }
  // 对照栏同样只展示描述正文，保存仍使用 HTML 草稿。
  const proposed =
    typeof parsed === "string" ? (description ? descriptionText(parsed) : parsed) : value;
  const selectedChoice = parsed == null || typeof parsed === "object" ? "" : String(parsed);
  const selectedChoices =
    multipleServices && Array.isArray(parsed)
      ? parsed.filter((item): item is string => typeof item === "string")
      : selectedChoice
        ? [selectedChoice]
        : [];
  const existingIterationUnavailable =
    field.field === "iterateId" &&
    selectedChoice &&
    !choices.some(({ value }) => value === selectedChoice);
  const enteredDate = /^\d{4}-\d{2}-\d{2}/.exec(value)?.[0] ?? "";
  const original = initialIRDraft(field);
  const unchanged = JSON.stringify(parsed) === JSON.stringify(draftValue(original));

  useEffect(() => {
    (
      control.current?.querySelector<HTMLElement>("[contenteditable]") ??
      control.current?.querySelector<HTMLElement>("input, textarea, button")
    )?.focus();
  }, []);

  function change(next: string) {
    setError(undefined);
    onChange({ ...draft, value: next });
  }

  function choose(next: string[]) {
    if (multipleServices) {
      setError(undefined);
      onChange({ ...draft, json: true, value: JSON.stringify(next) });
    } else {
      const chosen = next[0] ?? "";
      change(json && !boolean ? JSON.stringify(numeric ? Number(chosen) : chosen) : chosen);
    }
  }

  function switchFormat() {
    // JSON.parse 失败（parsed 为 undefined）说明输入本就不是合法 JSON，应保留原文切回文本；
    // 只有合法的非字符串 JSON 才需要继续以 JSON 格式保存。
    if (json && parsed !== null && parsed !== undefined && typeof parsed !== "string") {
      setError(zh ? "此值需要保留为 JSON。" : "Keep this value in JSON format.");
      return;
    }
    setError(undefined);
    onChange({
      ...draft,
      json: !json,
      value: json ? (parsed === undefined ? value : String(parsed ?? "")) : JSON.stringify(value),
    });
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    if (saving || unavailable || existingIterationUnavailable || review === "read-required") return;
    if (numeric && parsed !== null && (typeof parsed !== "number" || !Number.isFinite(parsed))) {
      setError(zh ? "请输入数字，例如 2.5。" : "Enter a number, for example 2.5.");
    } else if (parsed === undefined) {
      setError(zh ? "请输入有效的 JSON，例如 []。" : "Enter valid JSON, for example [].");
    } else if (required && (parsed === null || (typeof parsed === "string" && !parsed.trim()))) {
      setError(zh ? "此字段为必填项。" : "This field is required.");
    } else {
      setError(undefined);
      onSave();
    }
  }

  const describedBy = error ? id + "-error" : undefined;
  return (
    <form
      className={expanded ? "flex min-h-0 flex-1 flex-col gap-2.5" : "space-y-2.5"}
      onSubmit={submit}
    >
      {review && (
        <dl
          aria-label={zh ? "比较云龙值与草稿" : "Compare CloudDragon and draft"}
          className="grid grid-cols-2 gap-2 rounded-md border border-border p-2 text-ui-caption"
        >
          <div className="min-w-0">
            <dt className="text-foreground-subtle">
              {zh ? "云龙当前值" : "Current CloudDragon value"}
            </dt>
            <dd className={`wrap-anywhere ${expanded ? "max-h-20 overflow-auto" : ""}`}>
              {review === "read-required" ? (zh ? "待回读" : "Awaiting read-back") : current || "—"}
            </dd>
          </div>
          <div className="min-w-0">
            <dt className="text-foreground-subtle">{zh ? "你填写的值" : "Your draft"}</dt>
            <dd
              className={`wrap-anywhere whitespace-pre-wrap ${expanded ? "max-h-20 overflow-auto" : ""}`}
            >
              {proposed || "—"}
            </dd>
          </div>
        </dl>
      )}
      <div ref={control} className={expanded ? "flex min-h-0 flex-1 flex-col" : undefined}>
        <label htmlFor={id} className="sr-only">
          {field.label}
        </label>
        {isPerson ? (
          <AIReqPersonPicker
            id={id}
            label={field.label}
            zh={zh}
            irCandidates={field.options}
            multiple={multiplePeople}
            clearable={!required}
            disabled={saving}
            selected={multiplePeople ? [...relatedPeople.keys()] : value ? [value] : []}
            preservedOptions={multiplePeople ? preservedOptions : undefined}
            onChange={(selected) =>
              change(
                multiplePeople
                  ? JSON.stringify(
                      selected.map((key) =>
                        relatedPeople.has(key) ? relatedPeople.get(key) : key,
                      ),
                    )
                  : (selected[0] ?? ""),
              )
            }
          />
        ) : unavailable ? (
          <p className="text-ui-caption text-foreground-subtle">
            {current && <span className="block wrap-anywhere text-foreground">{current}</span>}
            {zh ? "当前没有可用选项。" : "No options are available."}
          </p>
        ) : choices.length && searchableChoices.has(field.field) ? (
          <AIReqIRChoicePicker
            id={id}
            label={field.label}
            options={choices}
            selected={selectedChoices}
            multiple={multipleServices}
            disabled={saving}
            zh={zh}
            onChange={choose}
          />
        ) : choices.length ? (
          <Select
            value={choices.some((choice) => choice.value === selectedChoice) ? selectedChoice : ""}
            onValueChange={(value) => choose([value])}
            disabled={saving}
          >
            <SelectTrigger
              id={id}
              className="w-full"
              aria-describedby={describedBy}
              aria-invalid={error ? true : undefined}
            >
              <SelectValue placeholder={current || (zh ? "请选择" : "Select")} />
            </SelectTrigger>
            <SelectContent position="popper" align="start" className="z-[90]">
              {choices.map(({ value, label }) => (
                <SelectItem key={value} value={value}>
                  {label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        ) : date ? (
          <Input
            id={id}
            type="date"
            value={enteredDate}
            onChange={(event) => {
              const next = event.currentTarget.value;
              change(next && enteredDate ? next + value.slice(10) : next);
            }}
            readOnly={saving}
            required={required}
            aria-invalid={error ? true : undefined}
            aria-describedby={describedBy}
          />
        ) : description ? (
          <AIReqIRDescriptionEditor
            id={id}
            label={field.label}
            value={value}
            expanded={expanded}
            disabled={saving}
            zh={zh}
            onChange={change}
          />
        ) : json && !numeric ? (
          <Textarea
            id={id}
            value={value}
            onChange={(event) => change(event.currentTarget.value)}
            readOnly={saving}
            required={required}
            aria-invalid={error ? true : undefined}
            aria-describedby={describedBy}
            className="min-h-20 font-mono"
          />
        ) : (
          <div className="flex items-center gap-2">
            <Input
              id={id}
              inputMode={numeric ? "decimal" : undefined}
              value={numeric && value === "null" ? "" : value}
              onChange={(event) => change(event.currentTarget.value || (numeric ? "null" : ""))}
              readOnly={saving}
              required={required}
              aria-invalid={error ? true : undefined}
              aria-describedby={
                field.field === "estimatedWorkloadManday"
                  ? [describedBy, `${id}-unit`].filter(Boolean).join(" ")
                  : describedBy
              }
            />
            {field.field === "estimatedWorkloadManday" && (
              <span id={`${id}-unit`} className="shrink-0 text-ui-caption text-foreground-subtle">
                {zh ? "人天" : "person-days"}
              </span>
            )}
          </div>
        )}
      </div>
      {existingIterationUnavailable && !unavailable && (
        <p className="text-ui-caption text-foreground-subtle">
          {zh
            ? "原迭代不在当前 PI 的选项中，请重新选择。"
            : "Select an iteration available for the current PI."}
        </p>
      )}
      {error && (
        <p id={id + "-error"} role="alert" className="text-destructive">
          {error}
        </p>
      )}
      {allowJson && (
        <details className="text-ui-caption text-foreground-subtle">
          <summary className="cursor-pointer">{zh ? "高级格式" : "Advanced format"}</summary>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            aria-pressed={json}
            disabled={saving}
            onClick={switchFormat}
          >
            JSON
          </Button>
        </details>
      )}
      <div
        className={`flex shrink-0 flex-wrap items-center justify-end gap-2 ${expanded ? "border-t border-border pt-2.5" : ""}`}
      >
        {!required && !isPerson && !unavailable && (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="mr-auto"
            disabled={saving || value === (json ? "null" : "")}
            onClick={() => {
              if (multipleServices && choices.length) choose([]);
              else change(json ? "null" : "");
            }}
          >
            {zh ? "清空" : "Clear"}
          </Button>
        )}
        <Button type="button" size="sm" variant="ghost" disabled={saving} onClick={onDiscard}>
          {review === "ready"
            ? zh
              ? "采用当前值"
              : "Use current value"
            : unchanged && !review
              ? zh
                ? "取消"
                : "Cancel"
              : zh
                ? "放弃草稿"
                : "Discard draft"}
        </Button>
        {review === "read-required" ? (
          <Button type="button" size="sm" disabled={saving} onClick={onRead}>
            {zh ? "重新读取当前值" : "Reload current value"}
          </Button>
        ) : (
          <Button
            type="submit"
            size="sm"
            disabled={saving || unchanged || unavailable || Boolean(existingIterationUnavailable)}
          >
            {saving
              ? zh
                ? "保存中…"
                : "Saving…"
              : review
                ? zh
                  ? "重试保存"
                  : "Retry save"
                : zh
                  ? "保存"
                  : "Save"}
          </Button>
        )}
      </div>
    </form>
  );
}
