import { useRef, useState } from "react";
import { TriangleAlertIcon, FolderIcon, SquareTerminalIcon, GlobeIcon } from "lucide-react";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogCancel,
  AlertDialogAction,
} from "@/components/ui/alert-dialog.js";
import { Checkbox } from "@/components/ui/checkbox.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { useConfirmDialogStore } from "@/store/confirmDialogStore.js";
import { cn } from "@/components/lib/utils.js";

export function ConfirmDialogHost() {
  const { intl } = useZCodeIntl();
  const pendingRequest = useConfirmDialogStore((state) => state.pendingRequest);
  const settleConfirmation = useConfirmDialogStore((state) => state.settleConfirmation);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const displayedRequestRef = useRef(pendingRequest);
  // Radix 退场动画仍会保留内容；继续显示该请求的勾选状态，直到下一次打开。
  if (pendingRequest) displayedRequestRef.current = pendingRequest;
  const displayedRequest = displayedRequestRef.current;
  const [checkedRequest, setCheckedRequest] = useState<typeof pendingRequest>();
  // 勾选只属于本次请求，关闭后再次打开不能沿用上次的风险确认。
  const checkboxChecked = displayedRequest !== undefined && checkedRequest === displayedRequest;

  return (
    <AlertDialog
      open={Boolean(pendingRequest)}
      onOpenChange={(open) => {
        if (!open) settleConfirmation(false);
      }}
    >
      <AlertDialogContent
        data-testid="yolo-confirmation-dialog"
        className="max-h-[calc(100dvh-2rem)] gap-4 overflow-y-auto bg-popover p-4 shadow-md sm:p-5"
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          cancelRef.current?.focus();
        }}
      >
        <AlertDialogHeader className="gap-2">
          <AlertDialogTitle className="flex items-center gap-3">
            <TriangleAlertIcon className="size-5 shrink-0" aria-hidden="true" />
            {intl.formatMessage({ id: "mode.yoloConfirmation.title" })}
          </AlertDialogTitle>
          <AlertDialogDescription className="leading-relaxed sm:leading-6">
            {intl.formatMessage({ id: "mode.yoloConfirmation.description" })}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <ul className="divide-y divide-border rounded-xl bg-surface px-3">
          {(
            [
              ["files", FolderIcon, "text-icon-blue"],
              ["commands", SquareTerminalIcon, "text-foreground-subtle"],
              ["network", GlobeIcon, "text-icon-blue"],
            ] as const
          ).map(([category, Icon, iconColor]) => (
            <li key={category} className="flex items-center gap-3 py-2">
              <Icon className={cn("size-5 shrink-0", iconColor)} aria-hidden="true" />
              <div className="min-w-0 space-y-0.5">
                <p className="text-ui-base font-semibold">
                  {intl.formatMessage({ id: `mode.yoloConfirmation.${category}` })}
                </p>
                <p className="text-ui-base text-foreground-subtle sm:text-ui-sm">
                  {intl.formatMessage({ id: `mode.yoloConfirmation.${category}.description` })}
                </p>
              </div>
            </li>
          ))}
        </ul>
        <p className="text-ui-base leading-relaxed text-foreground-subtle sm:text-ui-sm sm:leading-5">
          {intl.formatMessage({ id: "mode.yoloConfirmation.risk" })}
        </p>
        <label className="flex cursor-pointer items-start gap-2 text-ui-base leading-relaxed text-foreground">
          <Checkbox
            data-testid="yolo-confirmation-risk"
            className="mt-1"
            checked={checkboxChecked}
            onCheckedChange={(value) =>
              setCheckedRequest(value === true ? displayedRequest : undefined)
            }
          />
          <span>{intl.formatMessage({ id: "mode.yoloConfirmation.acknowledgement" })}</span>
        </label>
        {/* 手机沿用切换账号弹窗的等宽触控按钮；桌面保留紧凑、按内容宽度的操作区。 */}
        <AlertDialogFooter className="grid grid-cols-2 gap-3 sm:flex sm:gap-2">
          <AlertDialogCancel
            ref={cancelRef}
            variant="secondary"
            size="lg"
            className="h-auto min-h-11 whitespace-normal px-4 sm:h-9 sm:min-h-0 sm:whitespace-nowrap"
            data-testid="yolo-confirmation-cancel"
            onClick={() => settleConfirmation(false)}
          >
            {intl.formatMessage({ id: "common.cancel" })}
          </AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            size="lg"
            className="h-auto min-h-11 whitespace-normal px-4 sm:h-9 sm:min-h-0 sm:whitespace-nowrap"
            data-testid="yolo-confirmation-confirm"
            disabled={!checkboxChecked}
            onClick={() => settleConfirmation(true)}
          >
            {intl.formatMessage({ id: "mode.yoloConfirmation.confirm" })}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
