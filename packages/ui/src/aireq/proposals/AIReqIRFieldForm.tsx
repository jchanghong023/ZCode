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
import type { AIReqEditableRequirementField } from "../contract.js";

export interface IRFieldDraft {
  value: string;
  json: boolean;
  expected: unknown;
  review?: "read-required" | "ready";
}

const people = new Set(["owner", "seId", "de", "te", "delivererOwner"]);
const numbers = new Set(["estimatedWorkloadManday", "pmsWorkloadKloc"]);
const structured = new Set(["labels", "relatedOwner", "board"]);

export function displayIRFieldValue(field: AIReqEditableRequirementField, zh: boolean): string {
  const raw = field.value;
  return (
    field.currentLabel ??
    field.options.find(({ value }) => value === raw)?.label ??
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
  return field.type === "boolean" || typeof field.value === "boolean";
}

export function initialIRDraft(field: AIReqEditableRequirementField): IRFieldDraft {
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
  onChange,
  onSave,
  onDiscard,
  onRead,
}: {
  field: AIReqEditableRequirementField;
  draft: IRFieldDraft;
  zh: boolean;
  saving: boolean;
  onChange: (draft: IRFieldDraft) => void;
  onSave: () => void;
  onDiscard: () => void;
  onRead: () => void;
}) {
  const id = useId();
  const control = useRef<HTMLDivElement>(null);
  const [error, setError] = useState<string>();
  const { value, json, review } = draft;
  const numeric = isNumeric(field);
  const boolean = isBoolean(field);
  const isPerson = people.has(field.field) && !field.options.length;
  const choices = boolean
    ? [
        { value: "true", label: zh ? "是" : "Yes" },
        { value: "false", label: zh ? "否" : "No" },
      ]
    : json
      ? []
      : field.options;
  const allowJson =
    !numeric && !boolean && field.field !== "process" && !field.options.length && !isPerson;
  const current = displayIRFieldValue(field, zh);
  const parsed = draftValue(draft);
  const proposed = typeof parsed === "string" ? parsed : value;
  const original = initialIRDraft(field);
  const unchanged = JSON.stringify(parsed) === JSON.stringify(draftValue(original));

  useEffect(() => {
    control.current?.querySelector<HTMLElement>("input, textarea, button")?.focus();
  }, []);

  function change(next: string) {
    setError(undefined);
    onChange({ ...draft, value: next });
  }

  function switchFormat() {
    if (json && parsed !== null && typeof parsed !== "string") {
      setError(zh ? "此值需要保留为 JSON。" : "Keep this value in JSON format.");
      return;
    }
    setError(undefined);
    onChange({ ...draft, json: !json, value: json ? String(parsed ?? "") : JSON.stringify(value) });
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    if (saving || review === "read-required") return;
    if (numeric && parsed !== null && (typeof parsed !== "number" || !Number.isFinite(parsed))) {
      setError(zh ? "请输入数字，例如 2.5。" : "Enter a number, for example 2.5.");
    } else if (parsed === undefined) {
      setError(zh ? "请输入有效的 JSON，例如 []。" : "Enter valid JSON, for example [].");
    } else if (
      field.required &&
      (parsed === null || (typeof parsed === "string" && !parsed.trim()))
    ) {
      setError(zh ? "此字段为必填项。" : "This field is required.");
    } else {
      setError(undefined);
      onSave();
    }
  }

  const describedBy = error ? id + "-error" : isPerson ? id + "-help" : undefined;
  return (
    <form className="space-y-2.5" onSubmit={submit}>
      {review && (
        <dl
          aria-label={zh ? "比较云龙值与草稿" : "Compare CloudDragon and draft"}
          className="grid grid-cols-2 gap-2 rounded-md border border-border p-2 text-ui-caption"
        >
          <div className="min-w-0">
            <dt className="text-foreground-subtle">
              {zh ? "云龙当前值" : "Current CloudDragon value"}
            </dt>
            <dd className="wrap-anywhere">
              {review === "read-required" ? (zh ? "待回读" : "Awaiting read-back") : current || "—"}
            </dd>
          </div>
          <div className="min-w-0">
            <dt className="text-foreground-subtle">{zh ? "你填写的值" : "Your draft"}</dt>
            <dd className="wrap-anywhere whitespace-pre-wrap">{proposed || "—"}</dd>
          </div>
        </dl>
      )}
      <div ref={control}>
        <label htmlFor={id} className="sr-only">
          {field.label}
        </label>
        {choices.length ? (
          <Select
            value={choices.some((choice) => choice.value === value) ? value : ""}
            onValueChange={change}
            disabled={saving}
          >
            <SelectTrigger
              id={id}
              className="w-full"
              aria-describedby={describedBy}
              aria-invalid={error ? true : undefined}
            >
              <SelectValue placeholder={field.currentLabel || (zh ? "请选择" : "Select")} />
            </SelectTrigger>
            <SelectContent position="popper" align="start" className="z-[90]">
              {choices.map(({ value, label }) => (
                <SelectItem key={value} value={value}>
                  {label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        ) : (json && !numeric) || field.field === "description" ? (
          <Textarea
            id={id}
            value={value}
            onChange={(event) => change(event.currentTarget.value)}
            readOnly={saving}
            required={field.required}
            aria-invalid={error ? true : undefined}
            aria-describedby={describedBy}
            className={json ? "min-h-20 font-mono" : "min-h-24"}
          />
        ) : (
          <Input
            id={id}
            inputMode={numeric ? "decimal" : undefined}
            value={numeric && value === "null" ? "" : value}
            onChange={(event) => change(event.currentTarget.value || (numeric ? "null" : ""))}
            readOnly={saving}
            required={field.required}
            aria-invalid={error ? true : undefined}
            aria-describedby={describedBy}
          />
        )}
        {isPerson && (
          <p id={id + "-help"} className="mt-1 text-ui-caption text-foreground-subtle">
            {zh
              ? "输入云龙工号，例如 00908672。"
              : "Enter a CloudDragon employee ID, for example 00908672."}
          </p>
        )}
      </div>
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
      <div className="flex flex-wrap items-center justify-end gap-2">
        {!field.required && (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="mr-auto"
            disabled={saving || value === (json ? "null" : "")}
            onClick={() => change(json ? "null" : "")}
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
          <Button type="submit" size="sm" disabled={saving || unchanged}>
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
