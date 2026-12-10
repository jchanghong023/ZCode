import { useState } from "react";
import { Check, ChevronDown } from "lucide-react";
import { Button } from "@/components/ui/button.js";
import {
  Command,
  CommandEmpty,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command.js";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover.js";

export function AIReqIRChoicePicker({
  id,
  label,
  options,
  selected,
  multiple,
  disabled,
  zh,
  onChange,
}: {
  id: string;
  label: string;
  options: { value: string; label: string }[];
  selected: string[];
  multiple: boolean;
  disabled: boolean;
  zh: boolean;
  onChange: (selected: string[]) => void;
}) {
  const [open, setOpen] = useState(false);
  const text = selected
    .map((value) => options.find((option) => option.value === value)?.label ?? value)
    .join(zh ? "、" : ", ");
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          id={id}
          type="button"
          variant="outline"
          role="combobox"
          aria-label={label}
          aria-expanded={open}
          disabled={disabled}
          title={text || undefined}
          className="w-full min-w-0 justify-between"
        >
          <span className="truncate">{text || (zh ? "请选择" : "Select")}</span>
          <ChevronDown aria-hidden="true" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        aria-label={label}
        className="z-[90] w-80 max-w-[calc(100vw-2rem)] gap-0 p-0"
      >
        <Command>
          <CommandInput
            aria-label={zh ? `搜索${label}` : `Search ${label}`}
            placeholder={zh ? "搜索选项" : "Search options"}
          />
          <CommandList className="max-h-64">
            <CommandEmpty>{zh ? "没有匹配的选项" : "No matching options"}</CommandEmpty>
            {options.map(({ value, label }) => {
              const checked = selected.includes(value);
              return (
                <CommandItem
                  key={value}
                  value={value}
                  keywords={[label]}
                  onSelect={() => {
                    if (!multiple) {
                      onChange([value]);
                      setOpen(false);
                    } else {
                      onChange(
                        checked ? selected.filter((item) => item !== value) : [...selected, value],
                      );
                    }
                  }}
                >
                  <Check aria-hidden="true" className={checked ? "" : "opacity-0"} />
                  <span className="min-w-0 wrap-anywhere">{label}</span>
                  {checked && <span className="sr-only">{zh ? "已选" : "Selected"}</span>}
                </CommandItem>
              );
            })}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
