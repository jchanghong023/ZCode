import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { AIREQ_EMPLOYEE_ACCOUNT_PATTERN as EMPLOYEE_ID } from "@zcode/shared/employee-account";
import { loadPerformanceMode, logger } from "@zcode/ui";
import { Button } from "@zcode/ui/button";
import { Input } from "@zcode/ui/input";
import { Label } from "@zcode/ui/label";
import { Alert, AlertDescription } from "@zcode/ui/alert";
import { ThemeHeroVisual } from "@zcode/ui/theme-hero";
import { DEFAULT_AIREQ_THEME, useTheme } from "@zcode/ui/useTheme";
import { TriangleAlertIcon } from "lucide-react";
import type { EmployeeEntryContract } from "./contract.js";

export { createEmployeeEntry } from "./employeeEntryController.js";

const ACCOUNT_FORMAT =
  "账号为 1 个英文字母加工号，或 9 位纯数字。工号为 8 位数字或 wx 加 7 位数字。";

export type EmployeeEntryConnection =
  | { status: "connecting" }
  | { status: "failed"; admissionDenied?: true; message: string; retry(): void };

export function EmployeeEntry({
  owner,
  connection,
  children,
}: {
  owner: EmployeeEntryContract;
  connection: EmployeeEntryConnection | null;
  children: ReactNode;
}) {
  const employeeNumber = useSyncExternalStore(owner.subscribe, () => owner.employeeNumber);
  if (!employeeNumber || connection) {
    return (
      <EmployeeLoginScreen owner={owner} employeeNumber={employeeNumber} connection={connection} />
    );
  }
  // 入口中间层保持 flex 高度约束，避免长表将侧栏页脚推出视口。
  // 连接成功可能早于用户看到入口提示；保存失败仍须告知用户刷新后可能要重输。
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {owner.persistenceError && (
        <div className="mx-4 mt-2 shrink-0">
          <EntryError>{owner.persistenceError}</EntryError>
        </div>
      )}
      {children}
    </div>
  );
}

function EntryError({ id, children }: { id?: string; children: ReactNode }) {
  // 入口错误原先使用实心红底与半透明白字，动效主题下普通文本对比度不足。
  return (
    <Alert
      id={id}
      className="border-destructive/40 bg-destructive-surface text-destructive-surface-foreground"
    >
      <TriangleAlertIcon aria-hidden="true" className="size-4" />
      <AlertDescription className="text-inherit">{children}</AlertDescription>
    </Alert>
  );
}

function EmployeeLoginScreen({
  owner,
  employeeNumber,
  connection,
}: {
  owner: EmployeeEntryContract;
  employeeNumber: string | null;
  connection: EmployeeEntryConnection | null;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const [showFormatError, setShowFormatError] = useState(false);
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const { theme } = useTheme(DEFAULT_AIREQ_THEME);
  const [performanceMode] = useState(loadPerformanceMode);
  const inputRef = useRef<HTMLInputElement>(null);
  const submitRef = useRef<HTMLButtonElement>(null);
  const connectionStatus = connection?.status;
  const connecting = connectionStatus === "connecting";
  const failure = connection?.status === "failed" ? connection : undefined;
  const canEdit = !connection || failure?.admissionDenied === true;
  const value = (canEdit ? draft : null) ?? employeeNumber ?? "";
  const normalizedAccount = value.trim().toLowerCase();
  const validEmployeeId = EMPLOYEE_ID.test(normalizedAccount);
  const formatError = canEdit && showFormatError && normalizedAccount !== "" && !validEmployeeId;
  const retry =
    failure && (!canEdit || normalizedAccount === employeeNumber) ? failure.retry : undefined;
  const connectionError = retry ? failure?.message : undefined;
  // 名单拒绝时重连同一账号不能解决准入问题；改填账号后仍突出正常提交。
  const suggestSwitch = Boolean(retry && failure?.admissionDenied);

  useEffect(() => {
    // 白名单拒绝后仍停留在同一入口，账号必须能直接改写并重新提交。
    if (canEdit) {
      inputRef.current?.focus();
      if (connectionStatus === "failed") inputRef.current?.select();
    } else if (connectionStatus === "failed") submitRef.current?.focus();
  }, [canEdit, connectionStatus]);
  // 原版入口为居中标题、448px 卡片及独立页脚；不能用左对齐的512px表单替代。
  return (
    <main
      className="relative h-full min-h-dvh overflow-hidden bg-background text-foreground"
      data-testid="aireq-entry"
      data-aireq-color-motion={performanceMode ? undefined : ""}
    >
      <ThemeHeroVisual
        theme={theme}
        className="aireq-entry-backdrop pointer-events-none absolute inset-0"
      />
      <div className="relative z-10 flex h-dvh flex-col items-center overflow-y-auto px-4 pb-6 pt-14 sm:px-6">
        <div className="flex w-full flex-1 shrink-0 items-center justify-center py-6">
          <section
            className="flex w-full max-w-md shrink-0 flex-col gap-7 rounded-2xl bg-card p-8 text-ui-base/relaxed shadow-md sm:p-10"
            aria-labelledby="aireq-entry-title"
          >
            <header className="flex flex-col items-center gap-1 text-center">
              <h1 id="aireq-entry-title" className="text-ui-xl font-semibold tracking-tight">
                AI 需求协作
              </h1>
              <p className="text-ui-base/relaxed text-foreground-subtle">
                与团队一起澄清需求、评审方案并交付正式文档
              </p>
            </header>
            <form
              className="space-y-4"
              noValidate
              onSubmit={async (event) => {
                event.preventDefault();
                if (submitting || connecting) return;
                if (retry) {
                  retry();
                  return;
                }
                if (!validEmployeeId) {
                  setShowFormatError(true);
                  return;
                }
                setSubmitting(true);
                setError("");
                try {
                  owner.enter(value);
                  setDraft(null);
                  setShowFormatError(false);
                } catch (cause) {
                  logger.warn("[web] Employee entry failed", cause);
                  setError("暂时无法进入工作台，请重试。");
                } finally {
                  setSubmitting(false);
                }
              }}
            >
              <div className="space-y-2">
                <Label htmlFor="aireq-employee-id" className="text-ui-base font-medium">
                  账号
                </Label>
                <Input
                  id="aireq-employee-id"
                  ref={inputRef}
                  size="lg"
                  className="h-10 w-full text-ui-base"
                  autoComplete="username"
                  autoCapitalize="none"
                  spellCheck={false}
                  maxLength={32}
                  placeholder="例如 a00000001"
                  aria-describedby={
                    canEdit
                      ? [
                          formatError ? "employee-id-error" : "employee-id-help",
                          connectionError && "employee-id-connection-error",
                        ]
                          .filter(Boolean)
                          .join(" ")
                      : undefined
                  }
                  aria-invalid={formatError}
                  value={value}
                  readOnly={!canEdit || submitting}
                  onBlur={() => setShowFormatError(true)}
                  onChange={(event) => {
                    setDraft(event.target.value);
                    // 非空不代表格式合法；粘贴后立即反馈，逐字输入时等用户离开字段再校验。
                    const inputEvent = event.nativeEvent;
                    setShowFormatError(
                      inputEvent instanceof InputEvent &&
                        inputEvent.inputType === "insertFromPaste",
                    );
                    setError("");
                  }}
                />
                {/* 格式错误就地替换帮助，避免重复朗读同一规则和校验时整张表单跳动。 */}
                {formatError ? (
                  <p
                    id="employee-id-error"
                    role="alert"
                    className="text-ui-caption text-destructive-surface-foreground"
                  >
                    <strong>账号格式不正确。</strong>
                    {ACCOUNT_FORMAT}
                  </p>
                ) : canEdit ? (
                  <p id="employee-id-help" className="text-ui-caption text-foreground-subtle">
                    {ACCOUNT_FORMAT}
                  </p>
                ) : null}
              </div>
              {error && <EntryError>{error}</EntryError>}
              {connectionError && (
                <EntryError id="employee-id-connection-error">{connectionError}</EntryError>
              )}
              {owner.persistenceError && <EntryError>{owner.persistenceError}</EntryError>}
              <div className="flex flex-col items-center gap-2">
                <span role="status" className="sr-only">
                  {connecting && "正在连接工作台…"}
                </span>
                <Button
                  ref={submitRef}
                  type="submit"
                  variant={suggestSwitch ? "outline" : "default"}
                  size="lg"
                  className="h-10 w-full px-6 text-ui-base font-medium aria-disabled:pointer-events-none aria-disabled:opacity-50"
                  disabled={canEdit && (!validEmployeeId || submitting)}
                  aria-disabled={connecting || undefined}
                >
                  {connecting ? "正在连接…" : retry ? "重新连接" : "进入工作台"}
                </Button>
                {connection && (
                  <Button
                    type="button"
                    variant={suggestSwitch ? "default" : "outline"}
                    size="lg"
                    className="w-full"
                    onClick={() => {
                      setDraft(null);
                      setShowFormatError(false);
                      setError("");
                      owner.leave();
                    }}
                  >
                    切换账号
                  </Button>
                )}
              </div>
            </form>
          </section>
        </div>
        <footer className="flex shrink-0 flex-col items-center gap-2 text-center text-ui-xs text-foreground-subtle">
          <p>AIReq</p>
        </footer>
      </div>
    </main>
  );
}
