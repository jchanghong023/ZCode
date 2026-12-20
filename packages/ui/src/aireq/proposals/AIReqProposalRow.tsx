import { getEmployeeId } from "../identity.js";
import { AIReqPersonLabel } from "../AIReqEmployeeAvatar.js";
import { useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import {
  CircleCheck,
  Ellipsis,
  FileSearch,
  FileText,
  MessagesSquare,
  Pencil,
  Trash2,
  X,
} from "lucide-react";
import { ControlHintTooltip } from "@/ControlHintTooltip.js";
import { Button } from "@/components/ui/button.js";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover.js";
import { useAIReq, useAIReqProposalPageActions } from "../AIReqContext.js";
import { hasDevelopmentOrTestingRole, type AIReqRequirementGroup } from "../contract.js";
import { primaryDiscussionAgent } from "../proposalRoutes.js";
import { solutionReadOnlyReason } from "./solution-discussion.js";
import { AIReqProposalDwell } from "./AIReqProposalDwell.js";
import { useAIReqSidePane } from "../side-pane/AIReqSidePaneContext.js";
import { AIReqCopyDocumentLinkButton } from "./AIReqCopyDocumentLinkButton.js";
import {
  AIReqProposalDeleteControl,
  type AIReqProposalDeleteControlHandle,
} from "./AIReqProposalDeleteControl.js";
import { AIReqProposalDetails, AIReqProposalText } from "./AIReqProposalText.js";
import { AIReqIRCellEdit, AIReqIRFieldEditor, AIReqIRQuickEdit } from "./AIReqIRFieldEditor.js";
import { useAIReqDataSource } from "../data-source.js";
import {
  proposalColumns,
  proposalDate,
  proposalDwellTime,
  proposalPerson,
  proposalProcessLabel,
  type ProposalColumn,
} from "./proposalColumns.js";
import { useProposalQuickEditFields } from "./useProposalQuickEditFields.js";

// Layer translucent row states over the card surface so pinned cells cover scrolling columns.
const pinnedSurface =
  "bg-card [background-image:linear-gradient(var(--pinned-tint,transparent),var(--pinned-tint,transparent))]";
const pinnedIdentity =
  "first:@min-[760px]/conversation:sticky first:@min-[760px]/conversation:left-0 first:@min-[760px]/conversation:z-10 first:@min-[760px]/conversation:bg-card first:@min-[760px]/conversation:[background-image:linear-gradient(var(--pinned-tint,transparent),var(--pinned-tint,transparent))]";

const sourceFieldByColumn: Partial<Record<ProposalColumn, string>> = {
  title: "name",
  release: "pi",
  owner: "delivererOwner",
  requester: "owner",
  designOwner: "seId",
  developmentOwner: "de",
  testingOwner: "te",
};
export function AIReqProposalRow({
  item,
  columns,
  dwellPlacement,
  longestDwell,
  showProcessInTitle,
  showIdInTitle,
  showOwnerInTitle,
  releaseTitle,
  search,
  now,
  zh,
}: {
  item: AIReqRequirementGroup;
  columns: ProposalColumn[];
  dwellPlacement?: "dwellTime" | "process" | "title";
  longestDwell?: number;
  showProcessInTitle: boolean;
  showIdInTitle: boolean;
  showOwnerInTitle: boolean;
  releaseTitle: string;
  search: string;
  now: number;
  zh: boolean;
}) {
  const ai = useAIReq()!;
  const source = useAIReqDataSource();
  const { open, isOpen, activeTab } = useAIReqSidePane();
  const selection = { projectId: item.projectId, irId: item.id };
  const documentsOpen =
    isOpen &&
    activeTab?.selection.projectId === item.projectId &&
    activeTab.selection.irId === item.id &&
    activeTab.releaseId === item.releaseId;
  const [actionsOpen, setActionsOpen] = useState(false);
  const [editorOpen, setEditorOpen] = useState(false);
  const deleteControl = useRef<AIReqProposalDeleteControlHandle>(null);
  const deleteReasonId = useId();
  const editorId = useId();
  const rowRef = useRef<HTMLTableRowElement>(null);
  const focusDocuments = useRef(false);
  const actionTrigger = useRef<HTMLButtonElement>(null);
  const openingDocumentsFromMenu = useRef(false);
  const openingEditorFromMenu = useRef(false);
  useLayoutEffect(() => {
    if (!documentsOpen || !activeTab || !focusDocuments.current) return;
    focusDocuments.current = false;
    document.getElementById(`aireq-tab-${activeTab.id}`)?.focus({ preventScroll: true });
    if (rowRef.current) return revealAfterPaneLayout(rowRef.current);
  }, [activeTab, documentsOpen]);
  const primaryAgent = primaryDiscussionAgent(item);
  const hasAlternateSolution =
    primaryAgent === "requirements" &&
    item.sessions.some((session) => session.phase === "solution");
  const requirementsLabel = zh ? "讨论需求" : "Discuss requirements";
  const handoff = useAIReqProposalPageActions()?.handoff;
  const solutionReason =
    !item.basis?.landed && (primaryAgent === "solution" || hasAlternateSolution || handoff?.value?.zone === "red")
      ? solutionReadOnlyReason(item.basis, zh)
      : undefined;
  const solutionLabel = solutionReason
    ? zh ? "查看方案讨论" : "Read solution discussion"
    : zh ? "讨论方案" : "Discuss solution";
  const primaryLabel = primaryAgent === "solution" ? solutionLabel : requirementsLabel;
  const documentsLabel = zh ? "查看文档" : "View documents";
  const detailsLabel = zh ? "查看需求详情" : "View requirement details";
  const moreLabel = zh ? "更多操作" : "More actions";
  const editLabel = zh ? "编辑字段" : "Edit fields";
  const canEdit =
    source.capabilities.canEditCloudRequirements &&
    hasDevelopmentOrTestingRole(ai.view, item.projectId, getEmployeeId());
  const canDelete = canEdit && source.capabilities.canDeleteCloudRequirements;
  const { editable, metadataReadFailed, rememberFields, retryMetadata } =
    useProposalQuickEditFields(source, item, canEdit, rowRef);
  const totalWorkload = item.cloudFields?.sumWorkloadManday;
  const locale = zh ? "zh-CN" : "en-US";
  const elapsed = dwellPlacement && proposalDwellTime(item, now);
  const longest = elapsed !== undefined && item.process !== "完成" && elapsed === longestDwell;
  const dwell = <AIReqProposalDwell elapsed={elapsed} longest={longest} zh={zh} />;
  const stageValue = item.process ? (
    <span data-aireq-theme-stage={item.process}>{proposalProcessLabel(item.process, zh)}</span>
  ) : (
    "—"
  );
  const stage = canEdit ? (
    <AIReqIRQuickEdit
      target={selection}
      field="process"
      value={item.process}
      zh={zh}
      readOnly={editable?.has("process") ? undefined : stageValue}
    />
  ) : (
    stageValue
  );
  function discussPrimary() {
    if (primaryAgent) ai.select({ ...selection, discussionPhase: primaryAgent });
  }
  function openDocuments(trigger: HTMLButtonElement, initialVersion?: number) {
    trigger.focus({ preventScroll: true });
    focusDocuments.current = true;
    open({ selection, releaseId: item.releaseId, title: item.title, initialVersion });
  }
  function closeEditor() {
    setEditorOpen(false);
    actionTrigger.current?.focus({ preventScroll: true });
  }
  function cellEditor(column: ProposalColumn, display?: ReactNode) {
    const field = sourceFieldByColumn[column] ?? column;
    if (!canEdit) return display;
    const label =
      column === "estimatedWorkloadManday"
        ? zh
          ? "预估工作量"
          : "Estimated workload"
        : proposalColumns[column][zh ? "zh" : "en"];
    return (
      <AIReqIRCellEdit
        target={selection}
        field={field}
        label={label}
        zh={zh}
        enabled={editable?.has(field) === true}
      >
        {display}
      </AIReqIRCellEdit>
    );
  }
  function renderCell(column: Exclude<ProposalColumn, "title">) {
    switch (column) {
      case "process":
        return (
          <span className="flex flex-col items-start gap-0.5">
            {stage}
            {dwellPlacement === "process" && dwell}
          </span>
        );
      case "dwellTime":
        return dwell;
      case "version":
        return <DocumentVersion item={item} zh={zh} onOpen={openDocuments} />;
      case "priorityLevel": {
        const display = (
          <RequirementCell
            column={column}
            item={item}
            releaseTitle={releaseTitle}
            zh={zh}
            locale={locale}
          />
        );
        const priority = item.cloudFields?.priorityLevel;
        return canEdit ? (
          <AIReqIRQuickEdit
            target={selection}
            field="priorityLevel"
            value={
              typeof priority === "string" || typeof priority === "number" ? priority : undefined
            }
            zh={zh}
            readOnly={editable?.has("priorityLevel") ? undefined : display}
          />
        ) : (
          display
        );
      }
      default:
        return cellEditor(
          column,
          <RequirementCell
            column={column}
            item={item}
            releaseTitle={releaseTitle}
            zh={zh}
            locale={locale}
          />,
        );
    }
  }
  return (
    <>
      <tr
        ref={rowRef}
        role="row"
        aria-current={documentsOpen || undefined}
        data-aireq-motion-row=""
        className="group/row border-b border-border/60 last:border-b-0 hover:bg-hover hover:[--pinned-tint:var(--color-hover)] focus-within:bg-hover focus-within:[--pinned-tint:var(--color-hover)] aria-[current=true]:bg-selected aria-[current=true]:[--pinned-tint:var(--color-selected)]"
      >
        {columns.map((column) =>
          column === "title" ? (
            <th
              key={column}
              scope="row"
              data-aireq-motion-cell=""
              data-pinned={columns[0] === column ? "start" : undefined}
              className={`min-w-0 px-3 py-2.5 font-normal first:pl-4 ${pinnedIdentity}`}
            >
              <div className="flex min-w-0 items-start gap-1">
                <div className="min-w-0 flex-1">
                  <AIReqProposalText
                    item={item}
                    search={search}
                    scopeTitle={ai.selection.releaseId ? releaseTitle : undefined}
                    zh={zh}
                    onFieldsRead={rememberFields}
                  />
                </div>
                {cellEditor("title")}
              </div>
              {(showProcessInTitle || dwellPlacement === "title") && (
                <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-ui-caption text-foreground-subtle">
                  {showProcessInTitle && stage}
                  {dwellPlacement === "title" && dwell}
                </div>
              )}
              {showIdInTitle && (
                <p className="mt-1 wrap-anywhere font-mono text-ui-sm text-foreground-subtle">
                  {item.id}
                </p>
              )}
              {showOwnerInTitle && (
                <div className="mt-1 wrap-anywhere text-ui-sm text-foreground-subtle">
                  {cellEditor(
                    "owner",
                    <>
                      {zh ? "当前责任人" : "Current owner"} ·{" "}
                      <AIReqPersonLabel value={proposalPerson(item, "owner")} />
                    </>,
                  )}
                </div>
              )}
            </th>
          ) : (
            <td
              key={column}
              data-pinned={column === "id" && columns[0] === column ? "start" : undefined}
              className={`min-w-0 px-3 py-2.5 text-ui-caption wrap-anywhere text-foreground-subtle first:pl-4 group-hover/row:text-foreground group-aria-[current=true]/row:text-foreground ${column === "id" ? pinnedIdentity : ""} ${proposalColumns[column].group === "number" ? "text-right tabular-nums" : ""}`}
            >
              {renderCell(column)}
            </td>
          ),
        )}
        <td role="presentation" aria-hidden="true" />
        <td
          data-pinned="end"
          className={`sticky right-0 z-10 border-l border-border/60 px-3 py-2 @max-[620px]/conversation:px-0 ${pinnedSurface}`}
        >
          <div className="flex items-center justify-end gap-1 @max-[620px]/conversation:justify-center @max-[620px]/conversation:gap-0">
            {!columns.includes("title") && (
              <AIReqProposalDetails item={item} zh={zh} onFieldsRead={rememberFields}>
                <Button
                  type="button"
                  size="icon"
                  variant="ghost"
                  className="@max-[620px]/conversation:hidden"
                  title={detailsLabel}
                  aria-label={`${detailsLabel} · ${item.title}`}
                >
                  <FileSearch aria-hidden="true" />
                </Button>
              </AIReqProposalDetails>
            )}
            {primaryAgent && (
              <ControlHintTooltip title={primaryLabel} description={primaryAgent === "solution" ? solutionReason : undefined}>
                <Button
                  type="button"
                  variant="ghost"
                  data-aireq-proposal-entry={item.id}
                  data-aireq-theme-discuss
                  data-aireq-agent={primaryAgent}
                  aria-label={`${primaryLabel} · ${item.title}`}
                  className="font-medium group-hover/row:bg-secondary group-focus-within/row:bg-secondary @max-[620px]/conversation:w-6 @max-[620px]/conversation:px-0"
                  onClick={discussPrimary}
                >
                  <MessagesSquare
                    aria-hidden="true"
                    className="hidden size-4 @max-[620px]/conversation:block"
                  />
                  <span className="@max-[620px]/conversation:hidden">
                    {zh ? primaryLabel : "Discuss"}
                  </span>
                </Button>
              </ControlHintTooltip>
            )}
            <ControlHintTooltip title={documentsLabel} description={!primaryAgent ? solutionReason : undefined}>
              <Button
                type="button"
                size="icon"
                variant="ghost"
                aria-label={`${documentsLabel} · ${item.title}`}
                aria-controls="aireq-document-workspace"
                aria-expanded={documentsOpen}
                className="@max-[620px]/conversation:w-6 @max-[520px]/conversation:hidden"
                onClick={(event) => openDocuments(event.currentTarget)}
              >
                <FileText aria-hidden="true" />
              </Button>
            </ControlHintTooltip>
            <Popover open={actionsOpen} onOpenChange={setActionsOpen}>
              <PopoverTrigger asChild>
                <Button
                  ref={actionTrigger}
                  type="button"
                  size="icon"
                  variant="ghost"
                  data-aireq-proposal-entry={item.id}
                  data-aireq-agent={hasAlternateSolution ? "solution" : primaryAgent}
                  aria-label={`${moreLabel} · ${item.title}`}
                  title={moreLabel}
                  className="@max-[620px]/conversation:w-6"
                >
                  <Ellipsis aria-hidden="true" />
                </Button>
              </PopoverTrigger>
              <PopoverContent
                align="end"
                aria-label={moreLabel}
                className="w-60 gap-0.5 p-1.5"
                onCloseAutoFocus={(event) => {
                  if (openingEditorFromMenu.current) {
                    openingEditorFromMenu.current = false;
                    event.preventDefault();
                    return;
                  }
                  if (!openingDocumentsFromMenu.current) return;
                  openingDocumentsFromMenu.current = false;
                  event.preventDefault();
                  if (actionTrigger.current) openDocuments(actionTrigger.current);
                }}
              >
                {canEdit && (
                  <Button
                    type="button"
                    size="lg"
                    variant="ghost"
                    className="w-full justify-start gap-2"
                    onClick={() => {
                      openingEditorFromMenu.current = !editorOpen;
                      setActionsOpen(false);
                      setEditorOpen((open) => !open);
                    }}
                    aria-expanded={editorOpen}
                    aria-controls={editorOpen ? editorId : undefined}
                  >
                    <Pencil aria-hidden="true" />
                    {editorOpen ? (zh ? "收起字段编辑" : "Collapse field editor") : editLabel}
                  </Button>
                )}
                {metadataReadFailed && (
                  <Button
                    type="button"
                    size="lg"
                    variant="ghost"
                    className="w-full justify-start gap-2"
                    onClick={() => {
                      setActionsOpen(false);
                      retryMetadata();
                    }}
                  >
                    {zh ? "重新读取快捷编辑字段" : "Reload quick-edit fields"}
                  </Button>
                )}
                {hasAlternateSolution && (
                  <Button
                    type="button"
                    size="lg"
                    variant="ghost"
                    aria-label={`${solutionLabel} · ${item.title}`}
                    title={solutionReason}
                    className="w-full justify-start gap-2"
                    onClick={() => {
                      setActionsOpen(false);
                      ai.select({ ...selection, discussionPhase: "solution" });
                    }}
                  >
                    <MessagesSquare aria-hidden="true" />
                    {solutionLabel}
                  </Button>
                )}
                {primaryAgent && (
                  <Button
                    type="button"
                    size="lg"
                    variant="ghost"
                    className="w-full justify-start gap-2"
                    onClick={() => {
                      setActionsOpen(false);
                      discussPrimary();
                    }}
                  >
                    <MessagesSquare aria-hidden="true" />
                    {primaryLabel}
                  </Button>
                )}
                <Button
                  type="button"
                  size="lg"
                  variant="ghost"
                  className="w-full justify-start gap-2"
                  onClick={() => {
                    openingDocumentsFromMenu.current = true;
                    setActionsOpen(false);
                  }}
                >
                  <FileText aria-hidden="true" />
                  {documentsLabel}
                </Button>
                <AIReqProposalDetails item={item} zh={zh} onFieldsRead={rememberFields}>
                  <Button
                    type="button"
                    size="lg"
                    variant="ghost"
                    className="w-full justify-start gap-2"
                  >
                    <FileSearch aria-hidden="true" />
                    {detailsLabel}
                  </Button>
                </AIReqProposalDetails>
                {canEdit && (
                  <div>
                    <Button
                      type="button"
                      size="lg"
                      variant="ghost"
                      className="w-full justify-start gap-2 text-destructive"
                      disabled={!canDelete}
                      aria-describedby={canDelete ? undefined : deleteReasonId}
                      onClick={() => {
                        setActionsOpen(false);
                        deleteControl.current?.open();
                      }}
                    >
                      <Trash2 aria-hidden="true" />
                      {zh ? "删除云龙需求" : "Delete IR in CloudDragon"}
                    </Button>
                    {!canDelete && (
                      <p
                        id={deleteReasonId}
                        className="px-2.5 pb-1 text-ui-caption text-foreground-subtle"
                      >
                        {zh
                          ? "正式删除接口尚未确认，暂不可用。"
                          : "Deletion is unavailable until CloudDragon’s production interface is confirmed."}
                      </p>
                    )}
                  </div>
                )}
                <AIReqCopyDocumentLinkButton
                  workDirectory={
                    ai.view?.projects.find((project) => project.id === item.projectId)
                      ?.workDirectory
                  }
                  title={item.title}
                  zh={zh}
                />
              </PopoverContent>
            </Popover>
          </div>
        </td>
      </tr>
      {canDelete && (
        <AIReqProposalDeleteControl
          ref={deleteControl}
          item={item}
          zh={zh}
          actionTrigger={actionTrigger}
        />
      )}
      {canEdit && editorOpen && (
        <tr className="border-b border-border bg-surface">
          <td colSpan={columns.length + 2} className="p-0">
            <section
              id={editorId}
              aria-label={`${editLabel} · ${item.title}`}
              className="sticky left-0 flex max-h-[min(28rem,55dvh)] w-full max-w-xl flex-col gap-3 px-4 py-3"
              onKeyDown={(event) => {
                if (event.key === "Escape" && !event.defaultPrevented) closeEditor();
              }}
            >
              <div className="flex items-center justify-between gap-3">
                <h2 className="min-w-0 truncate text-ui-base font-semibold">
                  {editLabel} · {item.id}
                </h2>
                <Button
                  type="button"
                  size="icon-sm"
                  variant="ghost"
                  aria-label={zh ? "收起字段编辑" : "Collapse field editor"}
                  onClick={closeEditor}
                >
                  <X aria-hidden="true" />
                </Button>
              </div>
              <AIReqIRFieldEditor
                target={selection}
                zh={zh}
                onFieldsRead={rememberFields}
                readonlyWorkload={
                  typeof totalWorkload === "string" || typeof totalWorkload === "number"
                    ? totalWorkload
                    : undefined
                }
                onReceipt={(receipt) => {
                  if (
                    receipt.target.irId !== item.id ||
                    receipt.target.projectId !== item.projectId
                  )
                    closeEditor();
                }}
              />
            </section>
          </td>
        </tr>
      )}
    </>
  );
}

function RequirementCell({
  column,
  item,
  releaseTitle,
  zh,
  locale,
}: {
  column: Exclude<ProposalColumn, "title" | "version" | "process" | "dwellTime">;
  item: AIReqRequirementGroup;
  releaseTitle: string;
  zh: boolean;
  locale: string;
}) {
  switch (column) {
    case "id":
      return (
        <span title={item.id} className="block truncate font-mono text-ui-sm">
          {item.id}
        </span>
      );
    case "release":
      return (
        <span title={releaseTitle} className="line-clamp-2">
          {releaseTitle}
        </span>
      );
    case "owner":
    case "requester":
    case "designOwner":
    case "developmentOwner":
    case "testingOwner":
      return <AIReqPersonLabel value={proposalPerson(item, column)} />;
    case "submitter":
      return <AIReqPersonLabel value={item.submittedBy} />;
    case "date":
      return <ProposalDateCell value={item.createdAt} zh={zh} locale={locale} />;
    case "estimatedWorkloadManday": {
      const estimate = item.cloudFields?.estimatedWorkloadManday;
      const total = item.cloudFields?.sumWorkloadManday;
      if (estimate === undefined && total === undefined) return "—";
      return (
        <span className="tabular-nums">
          {String(estimate ?? "—")} | {String(total ?? "—")}{" "}
          <span className="text-ui-sm">{zh ? "人天" : "person-days"}</span>
        </span>
      );
    }
    case "srCount":
      return <span className="tabular-nums">{item.srIds.length}</span>;
    default: {
      const value = item.cloudFields?.[column];
      if (value === undefined) return "—";
      if (proposalColumns[column].group === "date")
        return <ProposalDateCell value={value} zh={zh} locale={locale} />;
      if (proposalColumns[column].group === "people") {
        if (Array.isArray(value)) {
          return (
            <span className="flex flex-col items-start gap-1">
              {value.map((entry, index) => (
                <AIReqPersonLabel key={index} value={entry} />
              ))}
            </span>
          );
        }
        return <AIReqPersonLabel value={String(value)} />;
      }
      const text = Array.isArray(value)
        ? value.join("、")
        : typeof value === "boolean"
          ? value
            ? zh
              ? "是"
              : "Yes"
            : zh
              ? "否"
              : "No"
          : String(value);
      return (
        <span title={text} className="line-clamp-2">
          {text}
        </span>
      );
    }
  }
}

function ProposalDateCell({
  value,
  zh,
  locale,
}: {
  value: string | number | boolean | string[];
  zh: boolean;
  locale: string;
}) {
  const timestamp = proposalDate(value);
  if (timestamp === undefined) return value === "" ? "—" : String(value);
  const date = new Date(timestamp);
  const display = /^\d{4}-\d{2}-\d{2}$/.test(String(value))
    ? date.toLocaleDateString(locale, { timeZone: "Asia/Shanghai" })
    : date.toLocaleString(locale, { timeZone: "Asia/Shanghai", hour12: false });
  return (
    <time
      dateTime={date.toISOString()}
      className="tabular-nums"
      title={zh ? "北京时间" : "Beijing time"}
    >
      {display}
    </time>
  );
}

function DocumentVersion({
  item,
  zh,
  onOpen,
}: {
  item: AIReqRequirementGroup;
  zh: boolean;
  onOpen(trigger: HTMLButtonElement, version: number): void;
}) {
  const version = item.documentVersion;
  if (!version) return zh ? "暂无文档" : "No documents";

  const previous = !version.confirmation && item.documentHistory.at(-1);
  const status = version.confirmation ? (zh ? "已定版" : "Confirmed") : zh ? "草稿" : "Draft";
  const label = `V${version.number} · ${status}`;
  const previousLabel =
    previous && (zh ? `上次定版 V${previous.number}` : `Last confirmed V${previous.number}`);
  const linkClass =
    "h-auto min-h-6 max-w-full justify-start gap-1 px-0 text-left text-ui-caption whitespace-normal tabular-nums";
  return (
    <div className="flex flex-col items-start">
      <Button
        variant="link"
        size="sm"
        className={`${linkClass} ${version.confirmation ? "font-semibold" : "text-foreground-subtle"}`}
        aria-label={`${label} · ${item.title}`}
        aria-controls="aireq-document-workspace"
        onClick={(event) => onOpen(event.currentTarget, version.number)}
      >
        {version.confirmation && <CircleCheck className="size-3.5" aria-hidden="true" />}
        {label}
      </Button>
      {previous && (
        <Button
          variant="link"
          size="sm"
          className={linkClass}
          aria-label={`${previousLabel} · ${item.title}`}
          aria-controls="aireq-document-workspace"
          onClick={(event) => onOpen(event.currentTarget, previous.number)}
        >
          {previousLabel}
        </Button>
      )}
    </div>
  );
}

function revealAfterPaneLayout(row: HTMLTableRowElement) {
  const table = row.closest("table");
  const scrollport = table?.parentElement;
  if (!table || !scrollport || !["auto", "scroll"].includes(getComputedStyle(scrollport).overflowY))
    return;

  const controller = new AbortController();
  let frame = 0;
  const cancel = () => {
    controller.abort();
    cancelAnimationFrame(frame);
  };
  for (const event of ["wheel", "pointerdown", "keydown"]) {
    scrollport.addEventListener(event, cancel, { passive: true, signal: controller.signal });
  }

  const reveal = () => {
    if (controller.signal.aborted) return;
    cancel();
    if (!row.isConnected || row.closest("[hidden], [inert]")) return;
    const header = table.tHead;
    const stickyBottom =
      header && getComputedStyle(header).position === "sticky"
        ? header.getBoundingClientRect().bottom
        : 0;
    const viewportTop = scrollport.getBoundingClientRect().top + scrollport.clientTop;
    const top = Math.max(viewportTop, stickyBottom);
    const bottom = viewportTop + scrollport.clientHeight;
    const rect = row.getBoundingClientRect();
    if (rect.top < top || rect.height > bottom - top) {
      scrollport.scrollBy({ top: rect.top - top, behavior: "instant" });
    } else if (rect.bottom > bottom) {
      scrollport.scrollBy({ top: rect.bottom - bottom, behavior: "instant" });
    }
  };

  // 右栏宿主在下一帧调整面板尺寸。等布局写入及实际宽度过渡完成后，只定位一次表格内部。
  frame = requestAnimationFrame(() => {
    frame = requestAnimationFrame(() => {
      const panels = row
        .closest("[data-panel]")
        ?.parentElement?.querySelectorAll(":scope > [data-panel]");
      const transitions = Array.from(panels ?? []).flatMap((panel) =>
        panel
          .getAnimations()
          .filter(
            (animation) =>
              animation instanceof CSSTransition && animation.transitionProperty === "flex-grow",
          ),
      );
      void Promise.allSettled(transitions.map((transition) => transition.finished)).then(reveal);
    });
  });
  return cancel;
}
