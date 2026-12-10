import { useLayoutEffect, useRef } from "react";
import { Bold, Italic, List, ListOrdered } from "lucide-react";
import { originalDescriptionHtml } from "@zcode/shared/aireq-original";
import { Button } from "@/components/ui/button.js";

const tags = new Set(
  "a b blockquote br code dd del div dl dt em h1 h2 h3 h4 h5 h6 hr i img li ol p pre s span strong sub sup table tbody td th thead tr u ul".split(
    " ",
  ),
);
const commands = [
  { command: "bold", icon: Bold, zh: "加粗", en: "Bold" },
  { command: "italic", icon: Italic, zh: "斜体", en: "Italic" },
  { command: "insertUnorderedList", icon: List, zh: "无序列表", en: "Bulleted list" },
  { command: "insertOrderedList", icon: ListOrdered, zh: "有序列表", en: "Numbered list" },
];

function safeUrl(value: string, image: boolean): boolean {
  if (image && /^data:image\/(?:png|jpeg|gif|webp|bmp|avif);base64,/i.test(value)) return true;
  try {
    return ["http:", "https:"].includes(new URL(value, "https://example.invalid/").protocol);
  } catch {
    return false;
  }
}

function descriptionMarkup(value: string, editable: boolean) {
  // template 中的门户 HTML 不执行，也不加载图片。重新生成允许的标记后才显示。
  const template = document.createElement("template");
  template.innerHTML = value;
  for (const element of template.content.querySelectorAll("*")) {
    const tag = element.localName;
    if (["script", "style", "iframe", "svg", "math", "template", "object"].includes(tag)) {
      element.remove();
      continue;
    }
    if (!tags.has(tag) || element.namespaceURI !== "http://www.w3.org/1999/xhtml") {
      element.replaceWith(...element.childNodes);
      continue;
    }
    const url =
      tag === "a"
        ? element.getAttribute("href")
        : tag === "img"
          ? (element.getAttribute("data-ir-image") ?? element.getAttribute("src"))
          : null;
    for (const attr of element.getAttributeNames()) {
      if (
        !(tag === "img" && attr === "alt") &&
        !(
          (tag === "td" || tag === "th") &&
          /^(?:colspan|rowspan)$/.test(attr) &&
          /^\d{1,3}$/.test(element.getAttribute(attr) ?? "")
        )
      )
        element.removeAttribute(attr);
    }
    if (url && safeUrl(url, tag === "img")) {
      if (tag === "a") element.setAttribute("href", url);
      if (tag === "img") element.setAttribute(editable ? "data-ir-image" : "src", url);
    }
  }
  return template.innerHTML;
}

export function AIReqIRDescriptionEditor({
  id,
  label,
  value,
  expanded = false,
  disabled,
  zh,
  onChange,
}: {
  id: string;
  label: string;
  value: string;
  expanded?: boolean;
  disabled: boolean;
  zh: boolean;
  onChange(value: string): void;
}) {
  const editor = useRef<HTMLDivElement>(null);
  const localValue = useRef<string | undefined>(undefined);
  useLayoutEffect(() => {
    if (!editor.current || localValue.current === value) return;
    editor.current.innerHTML = descriptionMarkup(originalDescriptionHtml(value), true);
    localValue.current = value;
  }, [value]);

  function publish() {
    const element = editor.current;
    if (!element) return;
    const next =
      element.textContent?.trim() || element.querySelector("img")
        ? descriptionMarkup(element.innerHTML, false)
        : "";
    localValue.current = next;
    onChange(next);
  }

  return (
    <div
      className={`overflow-hidden rounded-md border border-input-border bg-input focus-within:border-input-border-focused ${expanded ? "flex min-h-0 flex-1 flex-col" : ""}`}
    >
      <div
        role="group"
        aria-label={zh ? "文本格式" : "Text formatting"}
        className="flex shrink-0 gap-1 border-b border-border bg-surface p-1"
      >
        {commands.map(({ command, icon: Icon, zh: chinese, en }) => (
          <Button
            key={command}
            type="button"
            size="icon-sm"
            variant="ghost"
            aria-label={zh ? chinese : en}
            title={zh ? chinese : en}
            disabled={disabled}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => {
              editor.current?.focus();
              document.execCommand(command);
              publish();
            }}
          >
            <Icon aria-hidden="true" />
          </Button>
        ))}
      </div>
      <div
        ref={editor}
        id={id}
        role="textbox"
        aria-label={label}
        aria-multiline="true"
        aria-readonly={disabled}
        contentEditable={!disabled}
        tabIndex={0}
        className={`overflow-auto overscroll-contain wrap-anywhere whitespace-pre-wrap px-3 py-2 text-ui-base outline-none [&_:is(h1,h2,h3,h4,h5,h6)]:font-semibold [&_ol]:list-decimal [&_ol]:ps-5 [&_ul]:list-disc [&_ul]:ps-5 ${expanded ? "min-h-0 flex-1" : "min-h-28 max-h-72"}`}
        onInput={publish}
        onPaste={(event) => {
          event.preventDefault();
          document.execCommand("insertText", false, event.clipboardData.getData("text/plain"));
        }}
        onDrop={(event) => event.preventDefault()}
      />
    </div>
  );
}
