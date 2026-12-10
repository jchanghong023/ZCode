import { Plus } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button.js";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog.js";
import { Input } from "@/components/ui/input.js";
import { Label } from "@/components/ui/label.js";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { useAIReq } from "../AIReqContext.js";
import { AIReqEmployeeAvatar } from "../AIReqEmployeeAvatar.js";
import { hasProjectRole, type AIReqProjectRole } from "../contract.js";
import { displayEmployeeNumber, getEmployeeId } from "../identity.js";
import { AIREQ_PAGE_CONTENT_CLASSNAME, AIREQ_PAGE_TITLE_CLASSNAME } from "./pageLayout.js";
import { AIReqPersonPicker } from "./AIReqPersonPicker.js";
import { AIReqRoleImportDialog } from "./AIReqRoleImportDialog.js";

const roles = ["development", "testing"] as const;
type RoleEdit =
  | { type: "addProjectRoleMember"; role: AIReqProjectRole }
  | {
      type: "removeProjectRoleMember";
      role: AIReqProjectRole;
      employeeId: string;
      employeeNumber: string;
    };

export function AIReqRolesPage() {
  const ai = useAIReq()!;
  const { locale } = useZCodeIntl();
  const zh = locale === "zh-CN";
  const [chosenProject, setChosenProject] = useState<string>();
  const [edit, setEdit] = useState<RoleEdit>();
  const [employee, setEmployee] = useState("");
  const [error, setError] = useState("");
  const [requestFailed, setRequestFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [search, setSearch] = useState<Record<AIReqProjectRole, string>>({
    development: "",
    testing: "",
  });
  const submitting = useRef(false);
  const listScroll = useRef<Partial<Record<AIReqProjectRole, HTMLDivElement>>>({});
  const addButtons = useRef<Partial<Record<AIReqProjectRole, HTMLButtonElement>>>({});
  const returnFocus = useRef<{ role: AIReqProjectRole; trigger: HTMLButtonElement } | null>(null);
  const restoreFocusWhenReady = useRef(false);
  const projects = ai.view?.projects ?? [];
  const project =
    projects.find((item) => item.id === (chosenProject ?? ai.selection.projectId)) ?? projects[0];
  const administrator = ai.view?.roleAdministrator === true;
  const currentEmployee = getEmployeeId();
  // 复用业务入口的角色判断，管理员的隐含权限与当前项目名单使用同一口径。
  const currentRoles = roles.filter((role) =>
    hasProjectRole(ai.view, project?.id, currentEmployee, role),
  );
  const roleNames = currentRoles.map((role) =>
    role === "development" ? (zh ? "开发" : "Developer") : zh ? "测试" : "Tester",
  );
  const roleSummary = administrator
    ? zh
      ? "管理员（拥有开发与测试权限）"
      : "Administrator (developer and tester permissions)"
    : roleNames.join(zh ? "、" : ", ") ||
      (zh ? "未加入开发或测试名单" : "No developer or tester role");
  const canEdit = administrator && Boolean(project) && ai.selectionReady && !ai.pending && !busy;
  const deleting = edit?.type === "removeProjectRoleMember" ? edit : undefined;
  const roleTitle = (role: AIReqProjectRole) =>
    role === "development" ? (zh ? "开发名单" : "Developers") : zh ? "测试名单" : "Testers";
  const errorMessage = requestFailed
    ? (ai.error ?? (zh ? "名单修改失败，请重试。" : "Could not update the list. Try again."))
    : error;

  function startEdit(action: RoleEdit, trigger: HTMLButtonElement) {
    if (!canEdit || submitting.current) return;
    returnFocus.current = { role: action.role, trigger };
    setEdit(action);
    setEmployee("");
    setError("");
    setRequestFailed(false);
  }

  useEffect(() => {
    if (!restoreFocusWhenReady.current || edit || !canEdit) return;
    restoreFocusWhenReady.current = false;
    const target = returnFocus.current;
    returnFocus.current = null;
    if (!target) return;
    requestAnimationFrame(() => {
      const { trigger, role } = target;
      (trigger.isConnected && !trigger.disabled ? trigger : addButtons.current[role])?.focus();
    });
  }, [canEdit, edit]);

  function closeAdd() {
    setEdit(undefined);
    restoreFocusWhenReady.current = true;
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!edit || !project || !canEdit || submitting.current) return;
    const employeeId = deleting?.employeeId ?? employee.trim();
    if (!employeeId) {
      setError(zh ? "请从系统白名单选择人员。" : "Select a person from the system allowlist.");
      setRequestFailed(false);
      return;
    }
    submitting.current = true;
    setBusy(true);
    setError("");
    setRequestFailed(false);
    try {
      const result = await ai.command({
        type: edit.type,
        projectId: project.id,
        role: edit.role,
        employeeId,
      });
      if (result) {
        if (deleting) {
          restoreFocusWhenReady.current = true;
          setEdit(undefined);
        } else closeAdd();
      } else setRequestFailed(true);
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  return (
    <main className="flex min-h-0 flex-1 flex-col">
      <div className={`${AIREQ_PAGE_CONTENT_CLASSNAME} flex min-h-0 flex-1 flex-col gap-7`}>
        <header className="flex shrink-0 flex-wrap items-end justify-between gap-4">
          <div className="min-w-0 space-y-1.5">
            <h1 className={AIREQ_PAGE_TITLE_CLASSNAME}>{zh ? "项目角色" : "Project roles"}</h1>
            {!administrator && (
              <p className="text-ui-sm text-foreground-subtle">
                {zh
                  ? "申请项目权限时，请向项目负责人提供工号和所需角色，由 AIReq 管理员添加。"
                  : "To request access, give the project lead your employee ID and the role you need. An AIReq administrator maintains these lists."}
              </p>
            )}
          </div>
          <div className="min-w-0 w-full max-w-xs space-y-1.5">
            <Label htmlFor="role-project">{zh ? "项目" : "Project"}</Label>
            <Select
              value={project?.id ?? ""}
              disabled={busy || !projects.length}
              onValueChange={(value) => {
                setChosenProject(value);
                setSearch({ development: "", testing: "" });
                for (const list of Object.values(listScroll.current)) list.scrollTop = 0;
                setEdit(undefined);
                setError("");
                setRequestFailed(false);
                returnFocus.current = null;
              }}
            >
              <SelectTrigger id="role-project" className="w-full">
                <SelectValue placeholder={zh ? "选择项目" : "Choose a project"} />
              </SelectTrigger>
              <SelectContent>
                {projects.map((item) => (
                  <SelectItem key={item.id} value={item.id}>
                    {item.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </header>

        {project && (
          <div role="status" className="shrink-0 space-y-1 border-y border-border py-3">
            <p className="font-medium">
              {zh ? `我的项目角色：${roleSummary}` : `My project role: ${roleSummary}`}
            </p>
            <p className="text-ui-base text-foreground-subtle">
              {zh
                ? "所有人都可参与本区讨论和查阅文档；在黄区可发起需求评审。"
                : "Everyone can join discussions and view documents in the current zone. Requirements reviews are open to everyone in the yellow zone."}
            </p>
            <p className="text-ui-base text-foreground-subtle">
              {currentRoles.length
                ? zh
                  ? "你还可以发起方案评审，并确认符合定版条件的最新版。"
                  : "You can also request solution reviews, and confirm the latest eligible document version."
                : zh
                  ? "加入开发或测试名单后，可发起方案评审，并确认符合定版条件的最新版。"
                  : "A developer or tester role lets you request solution reviews, and confirm the latest eligible document version."}
            </p>
          </div>
        )}

        <div className="grid min-h-0 min-w-0 flex-1 grid-rows-2 gap-6 @min-[640px]/conversation:grid-cols-2 @min-[640px]/conversation:grid-rows-1">
          {roles.map((role) => {
            const title = roleTitle(role);
            const heading = `role-list-${role}`;
            const adding = edit?.type === "addProjectRoleMember" && edit.role === role;
            const term = search[role].trim().toLowerCase();
            const members =
              ai.view?.projectRoleMembers
                .filter(({ projectId, role: memberRole, employeeId, employeeNumber, name }) => {
                  if (projectId !== project?.id || memberRole !== role) return false;
                  return (
                    !term ||
                    [
                      employeeId,
                      employeeNumber ?? displayEmployeeNumber(employeeId),
                      name?.zh,
                      name?.en,
                    ].some((value) => value?.toLowerCase().includes(term))
                  );
                })
                .sort((a, b) => a.employeeId.localeCompare(b.employeeId)) ?? [];
            return (
              <section
                key={role}
                className="flex min-h-0 min-w-0 flex-col gap-3"
                aria-labelledby={heading}
              >
                <div className="flex shrink-0 items-center justify-between gap-3">
                  <h2 id={heading} className="text-ui-lg font-semibold">
                    {title}
                  </h2>
                  <div className="flex shrink-0 items-center gap-2">
                    <AIReqRoleImportDialog
                      projectId={project?.id}
                      projectName={project?.name}
                      role={role}
                      title={title}
                      zh={zh}
                      disabled={!canEdit || Boolean(edit)}
                      busy={busy}
                      onBusyChange={setBusy}
                    />
                    <Button
                      ref={(button) => {
                        if (button) addButtons.current[role] = button;
                        else delete addButtons.current[role];
                      }}
                      variant="outline"
                      disabled={!canEdit || adding}
                      aria-label={
                        zh
                          ? `添加${role === "development" ? "开发" : "测试"}成员`
                          : `Add a member to ${title.toLowerCase()}`
                      }
                      onClick={(event) =>
                        startEdit({ type: "addProjectRoleMember", role }, event.currentTarget)
                      }
                    >
                      <Plus aria-hidden="true" className="size-4" />
                      {zh ? "添加" : "Add"}
                    </Button>
                  </div>
                </div>
                <Input
                  type="search"
                  aria-label={zh ? `搜索${title}` : `Search ${title.toLowerCase()}`}
                  placeholder={zh ? "搜索姓名、工号或账号" : "Search name, employee ID or account"}
                  value={search[role]}
                  onChange={(event) => {
                    const value = event.currentTarget.value;
                    setSearch((current) => ({ ...current, [role]: value }));
                    const list = listScroll.current[role];
                    if (list) list.scrollTop = 0;
                  }}
                  className="shrink-0"
                />
                <div
                  ref={(list) => {
                    if (list) listScroll.current[role] = list;
                    else delete listScroll.current[role];
                  }}
                  role="region"
                  aria-label={zh ? `${title}成员` : `${title} list`}
                  tabIndex={0}
                  className="min-h-0 overflow-auto overscroll-contain rounded-xl border border-card-border bg-card focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-input-border-focused [scrollbar-gutter:stable]"
                >
                  <table aria-labelledby={heading} className="w-full text-left text-ui-base">
                    <thead className="sticky top-0 z-10 bg-card text-ui-sm text-foreground shadow-[0_1px_0_var(--color-border)]">
                      <tr>
                        <th scope="col" className="px-4 py-3 font-medium">
                          {zh ? "名称" : "Name"}
                        </th>
                        <th scope="col" className="px-4 py-3 font-medium">
                          {zh ? "工号" : "Employee ID"}
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border">
                      {adding && (
                        <tr>
                          <td colSpan={2} className="px-4 py-3">
                            <form onSubmit={(event) => void submit(event)} className="space-y-2">
                              <div className="flex flex-wrap items-center gap-2">
                                <AIReqPersonPicker
                                  autoFocus
                                  zh={zh}
                                  label={zh ? "选择成员" : "Select member"}
                                  selected={employee ? [employee] : []}
                                  onChange={([account]) => {
                                    setEmployee(account ?? "");
                                    setError("");
                                    setRequestFailed(false);
                                  }}
                                  disabled={busy}
                                />
                                <Button
                                  type="button"
                                  variant="ghost"
                                  disabled={busy}
                                  onClick={closeAdd}
                                >
                                  {zh ? "取消" : "Cancel"}
                                </Button>
                                <Button type="submit" disabled={!canEdit || !employee.trim()}>
                                  {busy
                                    ? zh
                                      ? "添加中…"
                                      : "Adding…"
                                    : zh
                                      ? "确认添加"
                                      : "Add member"}
                                </Button>
                              </div>
                              {errorMessage && (
                                <p
                                  id="role-member-error"
                                  role="alert"
                                  className="text-ui-sm text-destructive"
                                >
                                  {errorMessage}
                                </p>
                              )}
                            </form>
                          </td>
                        </tr>
                      )}
                      {members.map(
                        ({
                          employeeId,
                          employeeNumber = displayEmployeeNumber(employeeId),
                          name,
                        }) => (
                          <tr key={employeeId} className="hover:bg-surface-hover">
                            <td className="wrap-anywhere px-4 py-3 text-foreground">
                              <span className="flex items-center gap-2">
                                <AIReqEmployeeAvatar employeeNumber={employeeNumber} />
                                <span>
                                  {name?.[zh ? "zh" : "en"] || "—"}
                                  {employeeId === currentEmployee && (
                                    <span className="ml-2 text-ui-sm text-foreground-subtle">
                                      {zh ? "本人" : "You"}
                                    </span>
                                  )}
                                </span>
                              </span>
                            </td>
                            <td className="px-4 py-2">
                              <div className="flex items-center justify-between gap-2">
                                <span className="font-mono">{employeeNumber}</span>
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  disabled={!canEdit}
                                  aria-label={
                                    zh
                                      ? `从${title}删除 ${employeeNumber}`
                                      : `Remove ${employeeNumber} from ${title.toLowerCase()}`
                                  }
                                  onClick={(event) =>
                                    startEdit(
                                      {
                                        type: "removeProjectRoleMember",
                                        role,
                                        employeeId,
                                        employeeNumber,
                                      },
                                      event.currentTarget,
                                    )
                                  }
                                >
                                  {zh ? "删除" : "Remove"}
                                </Button>
                              </div>
                            </td>
                          </tr>
                        ),
                      )}
                      {!members.length && !adding && (
                        <tr>
                          <td
                            colSpan={2}
                            className="px-4 py-7 text-center text-ui-sm text-foreground-subtle"
                          >
                            {project
                              ? zh
                                ? term
                                  ? "没有匹配的成员。"
                                  : "暂无成员"
                                : term
                                  ? "No matching members."
                                  : "No members"
                              : ai.pending
                                ? zh
                                  ? "正在读取项目…"
                                  : "Loading projects…"
                                : zh
                                  ? "暂无项目"
                                  : "No projects"}
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </section>
            );
          })}
        </div>
      </div>

      <Dialog
        open={Boolean(deleting)}
        onOpenChange={(open) => {
          if (!open && !submitting.current) {
            restoreFocusWhenReady.current = true;
            setEdit(undefined);
          }
        }}
      >
        {deleting && (
          <DialogContent
            className="sm:max-w-sm"
            showCloseButton={false}
            onCloseAutoFocus={(event) => {
              event.preventDefault();
            }}
          >
            <form onSubmit={(event) => void submit(event)} className="space-y-4">
              <DialogHeader>
                <DialogTitle>{zh ? "删除角色成员" : "Remove role member"}</DialogTitle>
                <DialogDescription>
                  {zh
                    ? `从「${project?.name}」的${roleTitle(deleting.role)}删除 ${deleting.employeeNumber}？`
                    : `Remove ${deleting.employeeNumber} from the ${roleTitle(deleting.role).toLowerCase()} list in ${project?.name}?`}
                </DialogDescription>
              </DialogHeader>
              {errorMessage && (
                <p role="alert" className="text-ui-sm text-destructive">
                  {errorMessage}
                </p>
              )}
              <DialogFooter>
                <Button
                  type="button"
                  variant="outline"
                  disabled={busy}
                  onClick={() => setEdit(undefined)}
                >
                  {zh ? "取消" : "Cancel"}
                </Button>
                <Button type="submit" variant="destructive" disabled={!canEdit}>
                  {busy ? (zh ? "删除中…" : "Removing…") : zh ? "确认删除" : "Remove member"}
                </Button>
              </DialogFooter>
            </form>
          </DialogContent>
        )}
      </Dialog>
    </main>
  );
}
