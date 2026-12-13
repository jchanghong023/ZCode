import { displayEmployeeNumber } from "../identity.js";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Check, ChevronDown, X } from "lucide-react";
import { Button } from "@/components/ui/button.js";
import { Command, CommandInput, CommandItem, CommandList } from "@/components/ui/command.js";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover.js";
import type { AIReqDirectoryPerson } from "../contract.js";
import { useAIReqDataSource } from "../data-source.js";

export function AIReqPersonPicker({
  id,
  label,
  selected,
  preservedOptions,
  irCandidates,
  multiple = false,
  clearable = true,
  disabled,
  autoFocus,
  zh,
  onChange,
}: {
  id?: string;
  label: string;
  selected: string[];
  preservedOptions?: ReadonlyMap<string, string>;
  irCandidates?: readonly { value: string; label: string }[];
  multiple?: boolean;
  clearable?: boolean;
  disabled?: boolean;
  autoFocus?: boolean;
  zh: boolean;
  onChange(value: string[]): void;
}) {
  const source = useAIReqDataSource();
  const hintId = useId();
  const search = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [response, setResponse] = useState<{
    query: string;
    people: AIReqDirectoryPerson[];
    failed?: boolean;
  }>();
  const [names, setNames] = useState<Record<string, string>>({});
  const [attempt, setAttempt] = useState(0);
  const current = response?.query === query ? response : undefined;
  // 云龙候选限制 IR 可选范围，但只允许提交仍在平台白名单中的账号。
  const candidateLabels = useMemo(
    () =>
      irCandidates?.length
        ? new Map(irCandidates.map(({ value, label }) => [value.toLowerCase(), label]))
        : undefined,
    [irCandidates],
  );
  const people = candidateLabels
    ? current?.people.filter(
        ({ account, employeeNumber }) =>
          candidateLabels.has(account) || candidateLabels.has(employeeNumber),
      )
    : current?.people;
  const hint =
    irCandidates && !candidateLabels
      ? zh
        ? "可用 8 位数字或 wx 加 7 位数字搜索工号。"
        : "Search by an 8-digit employee ID or wx followed by 7 digits."
      : undefined;

  useEffect(() => {
    if (!open) return;
    let active = true;
    const timer = setTimeout(() => {
      void source.searchDirectoryPeople(query).then(
        (people) => {
          if (active) setResponse({ query, people });
        },
        () => {
          if (active) setResponse({ query, people: [], failed: true });
        },
      );
    }, 120);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [attempt, open, query, source]);

  const selectedLabel = (account: string) =>
    preservedOptions?.get(account) || names[account] || displayEmployeeNumber(account);
  const text = selected.map(selectedLabel).join(zh ? "、" : ", ");
  // 云龙候选改变后，关联责任人仍可逐一移除，不必清空其他已选人员。
  const removeOnly =
    multiple && candidateLabels
      ? selected.filter(
          (account) =>
            preservedOptions?.has(account) ||
            (!candidateLabels.has(account.toLowerCase()) &&
              !candidateLabels.has(displayEmployeeNumber(account)) &&
              !people?.some((person) => person.account === account)),
        )
      : preservedOptions?.keys();
  return (
    <div className="flex min-w-0 flex-1 items-center gap-1">
      <Popover
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (next) {
            setQuery("");
            setResponse(undefined);
          }
        }}
      >
        <PopoverTrigger asChild>
          <Button
            id={id}
            type="button"
            variant="outline"
            aria-label={label}
            autoFocus={autoFocus}
            disabled={disabled}
            title={text}
            className="min-w-0 flex-1 justify-between"
          >
            <span className="truncate">{text || (zh ? "选择人员" : "Select people")}</span>
            <ChevronDown aria-hidden="true" />
          </Button>
        </PopoverTrigger>
        <PopoverContent
          className="z-[90] w-80 max-w-[calc(100vw-2rem)] gap-0 p-0"
          align="start"
          aria-label={label}
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            search.current?.focus();
          }}
        >
          <Command shouldFilter={false}>
            <CommandInput
              ref={search}
              aria-label={zh ? "搜索人员" : "Search people"}
              maxLength={100}
              placeholder={zh ? "搜索姓名或工号" : "Search names or IDs"}
              aria-describedby={hint ? hintId : undefined}
              value={query}
              onValueChange={setQuery}
            />
            {hint && (
              <p id={hintId} className="px-3 py-1 text-ui-caption text-foreground-subtle">
                {hint}
              </p>
            )}
            <CommandList>
              {!current && (
                <p role="status" className="p-3 text-foreground-subtle">
                  {zh ? "正在读取人员…" : "Loading people…"}
                </p>
              )}
              {current?.failed && (
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() => {
                    setResponse(undefined);
                    setAttempt((value) => value + 1);
                  }}
                >
                  {zh ? "读取失败，重试" : "Could not load people. Retry"}
                </Button>
              )}
              {current && !current.failed && !people?.length && (
                <p role="status" className="p-3 text-foreground-subtle">
                  {candidateLabels
                    ? zh
                      ? "未找到在白名单中的云龙候选人员。请尝试输入完整工号。"
                      : "No matching CloudDragon candidates are on the allowlist. Try the full employee ID."
                    : zh
                      ? "没有匹配人员。"
                      : "No matching people."}
                </p>
              )}
              {removeOnly &&
                Array.from(removeOnly, (account) => {
                  const caption = selectedLabel(account);
                  return (
                    <CommandItem
                      key={account}
                      value={account}
                      onSelect={() => onChange(selected.filter((item) => item !== account))}
                    >
                      <span className="min-w-0 flex-1 truncate" title={caption}>
                        {caption}
                      </span>
                      <X aria-label={zh ? "移除此人员" : "Remove this person"} />
                    </CommandItem>
                  );
                })}
              {people?.map((person) => {
                const candidateLabel =
                  candidateLabels?.get(person.account) ?? candidateLabels?.get(person.employeeNumber);
                const name =
                  (candidateLabel &&
                    candidateLabel.toLowerCase() !== person.account &&
                    candidateLabel.toLowerCase() !== person.employeeNumber &&
                    candidateLabel) ||
                  (zh ? person.nameZh || person.nameEn : person.nameEn || person.nameZh) ||
                  person.nickname;
                const picked = selected.includes(person.account);
                return (
                  <CommandItem
                    key={person.account}
                    value={person.account}
                    onSelect={() => {
                      setNames((prior) => ({
                        ...prior,
                        [person.account]: [name, person.employeeNumber].filter(Boolean).join(" "),
                      }));
                      onChange(
                        multiple
                          ? picked
                            ? selected.filter((account) => account !== person.account)
                            : [...selected, person.account]
                          : [person.account],
                      );
                      if (!multiple) setOpen(false);
                    }}
                  >
                    <span className="flex min-w-0 flex-1 flex-col">
                      {name && <span className="truncate">{name}</span>}
                      <span className="truncate font-mono text-ui-caption text-foreground-subtle">
                        {person.employeeNumber}
                      </span>
                    </span>
                    {picked && <Check aria-label={zh ? "已选" : "Selected"} />}
                  </CommandItem>
                );
              })}
            </CommandList>
          </Command>
        </PopoverContent>
      </Popover>
      {selected.length > 0 && clearable && (
        <Button
          type="button"
          size="icon-sm"
          variant="ghost"
          disabled={disabled}
          aria-label={zh ? "清除所选人员" : "Clear selected people"}
          onClick={() => onChange([])}
        >
          <X aria-hidden="true" />
        </Button>
      )}
    </div>
  );
}
