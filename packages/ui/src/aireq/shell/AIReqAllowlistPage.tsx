import { useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { Download, Upload } from "lucide-react";
import { Button } from "@/components/ui/button.js";
import { Checkbox } from "@/components/ui/checkbox.js";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog.js";
import { Input } from "@/components/ui/input.js";
import { Label } from "@/components/ui/label.js";
import { usePlatform } from "@/hooks/usePlatform.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { formatUserFacingError } from "@/lib/errorMessage.js";
import { AIREQ_ALLOWLIST_UPLOAD_LIMIT, type AIReqAllowlist } from "../contract.js";
import { useAIReqDataSource } from "../data-source.js";
import { useAIReq } from "../AIReqContext.js";
import { AIReqEmployeeAvatar } from "../AIReqEmployeeAvatar.js";
import { AIREQ_PAGE_CONTENT_CLASSNAME, AIREQ_PAGE_TITLE_CLASSNAME } from "./pageLayout.js";

const headers = [
  ["工号", "Employee ID"],
  ["中文名", "Chinese name"],
  ["英文名", "English name"],
  ["昵称", "Nickname"],
  ["部门", "Department"],
];
const pageSize = 50;

export function AIReqAllowlistPage() {
  const admin = useAIReq()?.view?.roleAdministrator === true;
  // 权限撤销即销毁名单、上传文件及替换意图，重新授权时不能复用上一轮的快照或迟到回执。
  return <AllowlistView key={String(admin)} admin={admin} />;
}

function AllowlistView({ admin }: { admin: boolean }) {
  const source = useAIReqDataSource();
  const platform = usePlatform();
  const { locale } = useZCodeIntl();
  const zh = locale === "zh-CN";
  const title = zh ? "系统白名单" : "System allowlist";
  const dialogId = useId();
  const [snapshot, setSnapshot] = useState<AIReqAllowlist>();
  const [attempt, setAttempt] = useState(0);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [importError, setImportError] = useState("");
  const [reloading, setReloading] = useState(false);
  // 重连可以刷新表格，但不能替正在确认替换的管理员接纳新版名单。
  const [importRevision, setImportRevision] = useState<number>();
  const [file, setFile] = useState<File>();
  const [replace, setReplace] = useState(false);
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(0);
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const listScroll = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!admin) return;
    let active = true;
    void source.readSystemAllowlist().then(
      (value) => {
        if (active) setSnapshot((prev) => (prev && prev.revision > value.revision ? prev : value));
      },
      (cause: unknown) => {
        if (active)
          setError(
            formatUserFacingError(cause, zh ? "名单读取失败。" : "Could not load the allowlist."),
          );
      },
    );
    return () => {
      active = false;
    };
  }, [admin, attempt, source, zh]);

  function changeOpen(next: boolean) {
    if (inFlight.current) return;
    setImportRevision(next ? snapshot?.revision : undefined);
    if (next) {
      setFile(undefined);
      setReplace(false);
      setImportError("");
    }
  }

  async function reloadAllowlist() {
    if (inFlight.current) return;
    inFlight.current = true;
    setReloading(true);
    try {
      // 保留选择的表格和替换意图，只更新版本基线，不能自动重放导入。
      const fresh = await source.readSystemAllowlist();
      setSnapshot(fresh);
      setImportRevision(fresh.revision);
      setImportError("");
      setPage(0);
    } catch (cause) {
      setImportError(
        formatUserFacingError(cause, zh ? "名单读取失败。" : "Could not load the allowlist."),
      );
    } finally {
      inFlight.current = false;
      setReloading(false);
    }
  }

  async function importFile(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!file || importRevision === undefined || inFlight.current) return;
    if (!/\.xlsx$/i.test(file.name) || file.size < 1 || file.size > AIREQ_ALLOWLIST_UPLOAD_LIMIT) {
      setImportError(zh ? "请选择不超过 4 MiB 的 XLSX 文件。" : "Choose an XLSX file up to 4 MiB.");
      return;
    }
    inFlight.current = true;
    setBusy(true);
    setImportError("");
    setNotice("");
    try {
      setSnapshot(
        await source.importSystemAllowlist(
          new Uint8Array(await file.arrayBuffer()),
          replace,
          importRevision,
        ),
      );
      setPage(0);
      setImportRevision(undefined);
      setNotice(zh ? "名单已导入。" : "Allowlist imported.");
    } catch (cause) {
      setImportError(
        formatUserFacingError(cause, zh ? "名单导入失败。" : "Could not import the allowlist."),
      );
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  async function exportFile() {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const bytes = await source.exportSystemAllowlist();
      const result = await platform.saveFile({
        data: Uint8Array.from(bytes).buffer,
        suggestedName: "system-allowlist.xlsx",
      });
      if (!result.success && !result.canceled) throw new Error("Export failed");
      if (result.success) setNotice(zh ? "名单已交给浏览器下载。" : "Download started.");
    } catch (cause) {
      setError(
        formatUserFacingError(cause, zh ? "名单导出失败。" : "Could not export the allowlist."),
      );
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  const term = query.trim().toLowerCase();
  const filtered =
    snapshot?.members.filter((member) =>
      Object.values(member).some((part) => part.toLowerCase().includes(term)),
    ) ?? [];
  const lastPage = Math.max(0, Math.ceil(filtered.length / pageSize) - 1);
  const currentPage = Math.min(page, lastPage);
  const visible = filtered.slice(currentPage * pageSize, (currentPage + 1) * pageSize);
  const importLabel = zh ? "导入 XLSX" : "Import XLSX";
  useLayoutEffect(() => {
    // 分页行共用同一个滚动容器，换页时应从新页首行开始。
    if (listScroll.current) listScroll.current.scrollTop = 0;
  }, [currentPage, query, snapshot?.revision]);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className={`${AIREQ_PAGE_CONTENT_CLASSNAME} flex min-h-0 flex-1 flex-col gap-5`}>
        <header className="flex shrink-0 flex-wrap items-end justify-between gap-4">
          <div className="space-y-1.5">
            <h1 className={AIREQ_PAGE_TITLE_CLASSNAME}>{title}</h1>
            <p className="text-ui-caption text-foreground-subtle">
              {zh
                ? "名单在当前部署的所有项目中生效。"
                : "This list applies to every project in this deployment."}
            </p>
          </div>
          {admin && (
            <div className="flex gap-2">
              <Button
                type="button"
                variant="outline"
                disabled={busy || !snapshot}
                onClick={() => void exportFile()}
              >
                <Download aria-hidden="true" />
                {zh ? "导出 XLSX" : "Export XLSX"}
              </Button>
              <Dialog open={importRevision !== undefined} onOpenChange={changeOpen}>
                <DialogTrigger asChild>
                  <Button type="button" disabled={busy || !snapshot}>
                    <Upload aria-hidden="true" />
                    {importLabel}
                  </Button>
                </DialogTrigger>
                <DialogContent className="max-w-lg">
                  <DialogHeader>
                    <DialogTitle>{importLabel}</DialogTitle>
                    <DialogDescription>
                      {zh
                        ? "按工号添加成员或更新资料。部门为空的行会跳过。"
                        : "Employee IDs identify records to add or update. Rows without a department are skipped."}
                    </DialogDescription>
                  </DialogHeader>
                  <form className="space-y-4" onSubmit={(event) => void importFile(event)}>
                    <div className="space-y-1.5">
                      <Label htmlFor={dialogId}>{zh ? "成员表文件" : "Member spreadsheet"}</Label>
                      <Input
                        id={dialogId}
                        type="file"
                        accept=".xlsx"
                        disabled={busy || reloading}
                        onChange={(event) => {
                          setFile(event.currentTarget.files?.[0]);
                          setImportError("");
                        }}
                      />
                    </div>
                    <div className="flex items-start gap-2">
                      <Checkbox
                        id={dialogId + "-replace"}
                        checked={replace}
                        onCheckedChange={(value) => setReplace(value === true)}
                        disabled={busy || reloading}
                      />
                      <div className="space-y-1">
                        <Label htmlFor={dialogId + "-replace"}>
                          {zh ? "替换整份名单" : "Replace the entire allowlist"}
                        </Label>
                        <p className="text-ui-caption text-foreground-subtle">
                          {zh
                            ? "替换后，文件中没有的账号会失去工作台访问权限。"
                            : "Accounts absent from the file will lose access to the workbench."}
                        </p>
                      </div>
                    </div>
                    {importError && (
                      <div className="space-y-2">
                        <p role="alert" className="text-destructive">
                          {importError}
                        </p>
                        <Button
                          type="button"
                          variant="outline"
                          disabled={reloading}
                          onClick={() => void reloadAllowlist()}
                        >
                          {zh ? "重新读取名单" : "Reload allowlist"}
                        </Button>
                      </div>
                    )}
                    <DialogFooter>
                      <Button
                        type="button"
                        variant="outline"
                        disabled={busy || reloading}
                        onClick={() => changeOpen(false)}
                      >
                        {zh ? "取消" : "Cancel"}
                      </Button>
                      <Button type="submit" disabled={!file || busy || reloading}>
                        {busy
                          ? zh
                            ? "正在导入…"
                            : "Importing…"
                          : replace
                            ? zh
                              ? "确认替换"
                              : "Replace allowlist"
                            : zh
                              ? "合并导入"
                              : "Merge import"}
                      </Button>
                    </DialogFooter>
                  </form>
                </DialogContent>
              </Dialog>
            </div>
          )}
        </header>
        {!admin ? (
          <p role="status">
            {zh
              ? "只有管理员可以管理系统白名单。"
              : "Only the administrator can manage the allowlist."}
          </p>
        ) : (
          <>
            {error && (
              <div className="flex items-center gap-2">
                <p role="alert" className="text-destructive">
                  {error}
                </p>
                <Button
                  variant="outline"
                  onClick={() => {
                    setError("");
                    setAttempt((value) => value + 1);
                  }}
                >
                  {zh ? "重新读取" : "Reload"}
                </Button>
              </div>
            )}
            {notice && (
              <p role="status" className="text-foreground-subtle">
                {notice}
              </p>
            )}
            {!snapshot && !error && (
              <p role="status">{zh ? "正在读取名单…" : "Loading the allowlist…"}</p>
            )}
            {snapshot && (
              <section
                aria-label={title}
                className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-border bg-card"
              >
                <div className="flex shrink-0 items-center justify-between gap-3 border-b border-border p-3">
                  <Input
                    aria-label={zh ? "搜索白名单" : "Search allowlist"}
                    placeholder={
                      zh ? "搜索工号、姓名或部门" : "Search employee IDs, names or departments"
                    }
                    value={query}
                    onChange={(event) => {
                      setQuery(event.currentTarget.value);
                      setPage(0);
                    }}
                    className="max-w-sm"
                  />
                  <span className="shrink-0 text-ui-caption text-foreground-subtle">
                    {zh ? `${filtered.length} 人` : `${filtered.length} people`}
                  </span>
                </div>
                <div
                  ref={listScroll}
                  role="region"
                  aria-label={zh ? "白名单成员" : "Allowlist members"}
                  tabIndex={0}
                  className="min-h-0 flex-1 overflow-auto overscroll-contain focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-input-border-focused [scrollbar-gutter:stable]"
                >
                  <table className="w-full min-w-[42rem] text-left text-ui-caption">
                    <thead className="sticky top-0 z-10 bg-surface shadow-[0_1px_0_var(--color-border)]">
                      <tr>
                        {headers.map(([cn, en]) => (
                          <th key={cn} scope="col" className="px-3 py-2 font-medium">
                            {zh ? cn : en}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {visible.map(({ employeeNumber, nameZh, nameEn, nickname, department }) => (
                        <tr key={employeeNumber} className="border-t border-border hover:bg-hover">
                          <td className="wrap-anywhere px-3 py-2 font-mono">{employeeNumber}</td>
                          <td className="wrap-anywhere px-3 py-2">
                            <span className="flex items-center gap-2">
                              <AIReqEmployeeAvatar employeeNumber={employeeNumber} />
                              <span>{nameZh || "—"}</span>
                            </span>
                          </td>
                          <td className="wrap-anywhere px-3 py-2">{nameEn || "—"}</td>
                          <td className="wrap-anywhere px-3 py-2">{nickname || "—"}</td>
                          <td className="wrap-anywhere px-3 py-2">{department || "—"}</td>
                        </tr>
                      ))}
                      {!visible.length && (
                        <tr>
                          <td
                            colSpan={headers.length}
                            className="px-3 py-8 text-center text-foreground-subtle"
                          >
                            {term
                              ? zh
                                ? "没有匹配人员。"
                                : "No matching people."
                              : zh
                                ? "名单为空，当前只有管理员可以进入工作台。"
                                : "The list is empty. Only administrators can enter."}
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
                {lastPage > 0 && (
                  <nav
                    aria-label={zh ? "白名单分页" : "Allowlist pagination"}
                    className="flex shrink-0 items-center justify-end gap-2 border-t border-border p-2"
                  >
                    <Button
                      variant="ghost"
                      disabled={currentPage === 0}
                      onClick={() => setPage(currentPage - 1)}
                    >
                      {zh ? "上一页" : "Previous"}
                    </Button>
                    <span aria-live="polite" className="text-ui-caption">
                      {currentPage + 1} / {lastPage + 1}
                    </span>
                    <Button
                      variant="ghost"
                      disabled={currentPage >= lastPage}
                      onClick={() => setPage(currentPage + 1)}
                    >
                      {zh ? "下一页" : "Next"}
                    </Button>
                  </nav>
                )}
              </section>
            )}
          </>
        )}
      </div>
    </div>
  );
}
