import * as React from "react";

import { cn } from "../lib/utils.js";

const Textarea = React.forwardRef<HTMLTextAreaElement, React.ComponentProps<"textarea">>(
  function Textarea({ className, ...props }, ref) {
    return (
      <textarea
        ref={ref}
        data-slot="textarea"
        className={cn(
          // 浅色表面上填充色不能标示输入边界，沿用单行输入框的三态边框。
          "flex field-sizing-content min-h-16 w-full resize-none rounded-md border border-input-border bg-input px-2 py-2 text-ui-base transition-colors outline-none placeholder:text-placeholder hover:border-input-border-hover focus-visible:border-input-border-focused focus-visible:bg-input-focused disabled:cursor-not-allowed disabled:border-input-border disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-2 aria-invalid:ring-destructive/20 md:text-ui-base/relaxed",
          className,
        )}
        {...props}
      />
    );
  },
);
Textarea.displayName = "Textarea";

export { Textarea };
