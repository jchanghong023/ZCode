import { useCallback, useState } from "react";
import {
  TID_V4_USER_INPUT_DIALOG,
  TID_V4_USER_INPUT_OPTION,
  TID_V4_USER_INPUT_TEXT,
  testId,
} from "@zcode/shared/test-ids";
import { Button } from "@/components/ui/button.js";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog.js";
import { Input } from "@/components/ui/input.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import type { V4UserInputViewModel } from "@/v4/pendingInteractionAdapter.js";

export interface V4UserInputDialogProps {
  model: V4UserInputViewModel;
  onSubmit: (answer: { optionId?: string; freeText?: string }) => void;
  /** 应答命令在途：锁定输入与按钮，避免同一问题被重复提交。 */
  pending?: boolean;
  /** 发送失败的回执文案；保留草稿供用户重试。 */
  error?: string;
}

/** v4 userInput 交互最小弹窗（竖切）。 */
export function V4UserInputDialog({
  model,
  onSubmit,
  pending = false,
  error,
}: V4UserInputDialogProps) {
  const { intl } = useZCodeIntl();
  const [freeText, setFreeText] = useState("");

  const handleFreeTextSubmit = useCallback(() => {
    if (pending) return;
    const trimmed = freeText.trim();
    if (!trimmed) return;
    onSubmit({ freeText: trimmed });
  }, [freeText, onSubmit, pending]);

  return (
    // Bugfix: 自绘遮罩没有 role=dialog/aria-modal/焦点圈定，键盘与读屏用户既无法确认弹窗，
    // 也能 Tab 到遮罩后的页面控件；改用共享 Dialog，保留竖切形态的表面色、圆角与内边距。
    // 该交互必须应答，禁止 Esc 与外部点击关闭（关闭后没有重开入口）。
    <Dialog open>
      <DialogContent
        showCloseButton={false}
        aria-describedby={undefined}
        aria-modal="true"
        className="max-w-lg gap-0 rounded-xl bg-[var(--color-surface)] p-4"
        data-testid={TID_V4_USER_INPUT_DIALOG}
        onEscapeKeyDown={(event) => event.preventDefault()}
        onInteractOutside={(event) => event.preventDefault()}
      >
        <DialogTitle className="mb-3 text-ui-base font-normal text-[var(--color-foreground)]">
          {model.prompt}
        </DialogTitle>
        {model.options.length > 0 ? (
          <div className="mb-3 flex flex-col gap-2">
            {model.options.map((option) => (
              <Button
                key={option.optionId}
                type="button"
                variant="outline"
                disabled={pending}
                data-testid={testId(TID_V4_USER_INPUT_OPTION, option.optionId)}
                onClick={() => {
                  if (pending) return;
                  onSubmit({ optionId: option.optionId });
                }}
              >
                {option.label}
              </Button>
            ))}
          </div>
        ) : null}
        {model.freeText ? (
          <div className="flex flex-col gap-2">
            <Input
              type={model.sensitive ? "password" : "text"}
              value={freeText}
              readOnly={pending}
              aria-label={model.prompt}
              onChange={(event) => setFreeText(event.target.value)}
              onKeyDown={(event) => {
                if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
                event.preventDefault();
                handleFreeTextSubmit();
              }}
              data-testid={TID_V4_USER_INPUT_TEXT}
            />
            <Button type="button" disabled={pending} onClick={handleFreeTextSubmit}>
              {/* 提交按钮跟随界面语言，复用 elicitation 的同义文案 */}
              {intl.formatMessage({ id: "chat.elicitation.submit" })}
            </Button>
          </div>
        ) : null}
        {error ? (
          <p role="alert" className="mt-2 text-ui-sm text-destructive">
            {error}
          </p>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
