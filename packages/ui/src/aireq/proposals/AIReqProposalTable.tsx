import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import { ChevronDown, ChevronLeft, ChevronRight, ChevronUp, ChevronsUpDown } from "lucide-react";
import { Button } from "@/components/ui/button.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { useAIReq } from "../AIReqContext.js";
import { EMPTY_PROPOSAL_QUERY } from "../navigationState.js";
import { useAIReqSplitToolbar } from "../side-pane/useAIReqSplitToolbar.js";
import { AIReqProposalColumnFilter } from "./AIReqProposalColumnFilter.js";
import { AIReqProposalColumnConfig } from "./AIReqProposalColumnConfig.js";
import { AIReqProposalFilters } from "./AIReqProposalFilters.js";
import { AIReqProposalRow } from "./AIReqProposalRow.js";
import { useProposalTablePreferences } from "./useProposalTablePreferences.js";

import {
  compareProposalValues,
  defaultProposalPreferences,
  defaultProposalSort,
  isFilterableProposalColumn,
  proposalFilterValues,
  proposalColumns,
  proposalColumnValue,
  proposalDwellTime,
  visibleProposalColumns,
  type ProposalColumn,
  type ProposalTablePreferences,
} from "./proposalColumns.js";

const EMPTY_SELECTION: string[] = [];
const PAGE_SIZE = 20;

export function AIReqProposalTable() {
  const ai = useAIReq()!;
  const { locale } = useZCodeIntl();
  const zh = locale === "zh-CN";
  const sortSummaryId = useId();
  const toolbarRef = useAIReqSplitToolbar("proposals");
  const columnConfig = useProposalTablePreferences(zh);
  const { committed } = columnConfig;
  const { columns: configuredColumns, sort } = committed;
  const collator = useMemo(() => new Intl.Collator(locale, { numeric: true }), [locale]);
  const { proposalQuery } = ai;
  const { query, filters } = proposalQuery;
  const [page, setPage] = useState(0);
  const searchInput = useRef<HTMLInputElement>(null);
  const tableScroll = useRef<HTMLDivElement>(null);
  const [{ width: tableViewportWidth, reservedActions, hasStart, hasEnd }, setTableViewport] =
    useState({
      width: 0,
      reservedActions: 0,
      hasStart: false,
      hasEnd: false,
    });
  const tableReady = tableViewportWidth > 0 && columnConfig.ready;
  const autoFit = committed.autoFit === true;
  const actionsWidth = configuredColumns.includes("title") ? 152 : 184;
  const availableActions = reservedActions || actionsWidth;
  const fitted = visibleProposalColumns(committed, tableViewportWidth, availableActions);
  // 固定操作列随面板切换宽度；按实际占用折叠身份字段，避免遮住文档版本入口。
  const neededWidth = fitted.reduce(
    (width, column) => width + proposalColumns[column].width,
    availableActions,
  );
  const canFoldIntoTitle = autoFit && fitted.includes("title") && tableViewportWidth > 0;
  const compactIdentity = canFoldIntoTitle && neededWidth > tableViewportWidth;
  // 编号和当前责任人可能在宽度预算阶段已被排除；精简列仍须把它们显示在标题下。
  const showIdInTitle =
    canFoldIntoTitle &&
    configuredColumns.includes("id") &&
    (compactIdentity || !fitted.includes("id"));
  const foldedIdWidth = showIdInTitle && fitted.includes("id") ? proposalColumns.id.width : 0;
  const showOwnerInTitle =
    canFoldIntoTitle &&
    configuredColumns.includes("owner") &&
    (!fitted.includes("owner") || neededWidth - foldedIdWidth > tableViewportWidth);
  // 极窄分栏中，标题、版本、进展和固定操作已无法同屏时，把进展挪入标题。
  // 分工列仍可横滚查看；手动列配置不参与折叠。
  const showProcessInTitle =
    compactIdentity &&
    fitted.includes("process") &&
    tableViewportWidth <
      availableActions +
        proposalColumns.title.width +
        proposalColumns.process.width +
        (fitted.includes("version") ? proposalColumns.version.width : 0);
  const columns = fitted.filter(
    (column) =>
      !(showIdInTitle && column === "id") &&
      !(showOwnerInTitle && column === "owner") &&
      !(showProcessInTitle && column === "process"),
  );
  const firstColumn = columns[0];
  const pinnedIdentity = firstColumn === "title" || firstColumn === "id" ? firstColumn : undefined;
  const dwellCandidates =
    autoFit && configuredColumns.includes("dwellTime")
      ? (["dwellTime", "process", "title"] as const)
      : (["dwellTime"] as const);
  const dwellPlacement = dwellCandidates.find((column) => columns.includes(column));
  const mergedColumns: Partial<Record<ProposalColumn, ProposalColumn>> = {
    ...(showIdInTitle ? { id: "title" } : {}),
    ...(showOwnerInTitle ? { owner: "title" } : {}),
    ...(dwellPlacement && dwellPlacement !== "dwellTime" ? { dwellTime: dwellPlacement } : {}),
    ...(showProcessInTitle ? { process: "title" } : {}),
  };
  const sortName = proposalColumns[sort.column][zh ? "zh" : "en"];
  const sortDirection =
    sort.direction === "ascending" ? (zh ? "升序" : "ascending") : zh ? "降序" : "descending";
  const showDwell = dwellPlacement !== undefined;
  const showDwellTime = showDwell || sort.column === "dwellTime";
  const [now, setNow] = useState(Date.now);
  const projectId = ai.selection.projectId;
  const releaseTitles = useMemo(
    () =>
      new Map(
        ai.view?.releases
          .filter((item) => item.projectId === projectId)
          .map(({ id, title }) => [id, title]),
      ),
    [ai.view?.releases, projectId],
  );
  // 范围回退由 Context 统一提交；列表不能用缺失版本冒充「全部需求」。
  const releaseId = ai.selection.releaseId;
  const groups = useMemo(
    () => (ai.view?.requirements ?? []).filter((item) => item.projectId === projectId),
    [ai.view?.requirements, projectId],
  );
  const scopedGroups = useMemo(
    () => (releaseId ? groups.filter((item) => item.releaseId === releaseId) : groups),
    [groups, releaseId],
  );
  const search = query.trim().toLocaleLowerCase();
  const applied = useMemo(() => Object.entries(filters) as [ProposalColumn, string[]][], [filters]);
  const hasFilters = Boolean(search || applied.length);
  const sortClock = sort.column === "dwellTime" ? now : 0;
  const filtered = useMemo(() => {
    const selected = applied.map(([column, values]) => [column, new Set(values)] as const);
    return scopedGroups
      .filter(
        (item) =>
          (!search ||
            item.title.toLocaleLowerCase().includes(search) ||
            item.originalText.toLocaleLowerCase().includes(search) ||
            item.id.toLocaleLowerCase().includes(search)) &&
          selected.every(([column, values]) =>
            proposalFilterValues(item, column).some((value) => values.has(value)),
          ),
      )
      .sort(
        (a, b) =>
          compareProposalValues(
            proposalColumnValue(a, sort.column, releaseTitles, sortClock),
            proposalColumnValue(b, sort.column, releaseTitles, sortClock),
            sort.direction,
            collator,
          ) || b.createdAt.localeCompare(a.createdAt),
      );
  }, [applied, scopedGroups, search, sort, releaseTitles, sortClock, collator]);
  const longestDwell = useMemo(() => {
    if (!showDwell) return;
    let longest: number | undefined;
    for (const item of filtered) {
      if (item.process === "完成") continue;
      const elapsed = proposalDwellTime(item, now);
      if (elapsed !== undefined && (longest === undefined || elapsed > longest)) longest = elapsed;
    }
    return longest;
  }, [filtered, now, showDwell]);
  const pageCount = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const currentPage = Math.min(page, pageCount - 1);
  // 结果缩减时把页码同步回钳制后的页，避免刷新恢复行数后无操作跳回旧页并重置滚动。
  useLayoutEffect(() => {
    if (page > currentPage) setPage(currentPage);
  }, [page, currentPage]);
  const pageStart = currentPage * PAGE_SIZE;
  const pageEnd = Math.min(pageStart + PAGE_SIZE, filtered.length);
  const pageRange = pageStart + 1 === pageEnd ? String(pageEnd) : `${pageStart + 1}–${pageEnd}`;
  const countText = hasFilters
    ? zh
      ? `匹配 ${filtered.length} 条 · 当前范围共 ${scopedGroups.length} 条`
      : `${filtered.length} matches · ${scopedGroups.length} in scope`
    : zh
      ? `共 ${scopedGroups.length} 条需求`
      : `${scopedGroups.length} requirements`;
  function updatePreferences(next: ProposalTablePreferences) {
    columnConfig.save(next);
    if (next.sort !== sort) setPage(0);
  }
  function sortBy(column: ProposalColumn) {
    // 有未保存的列草稿时排序提交会覆盖草稿与重试入口，先禁用排序。
    if (columnConfig.hasUnsavedDraft) return;
    updatePreferences({
      ...committed,
      sort: {
        column,
        direction:
          column === sort.column && sort.direction === "ascending" ? "descending" : "ascending",
      },
    });
  }
  function sortButton(column: ProposalColumn) {
    const direction = sort.column === column ? sort.direction : undefined;
    const Indicator =
      direction === "ascending"
        ? ChevronUp
        : direction === "descending"
          ? ChevronDown
          : ChevronsUpDown;
    return (
      <button
        type="button"
        disabled={!columnConfig.ready || columnConfig.hasUnsavedDraft}
        onClick={() => sortBy(column)}
        aria-describedby={direction ? sortSummaryId : undefined}
        data-sorted={direction ? true : undefined}
        className="-mx-1 inline-flex min-h-8 max-w-[calc(100%+0.5rem)] items-center gap-1 rounded-sm px-1 text-left font-medium hover:bg-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-input-border-focused data-[sorted=true]:bg-selected data-[sorted=true]:text-foreground"
      >
        {proposalColumns[column][zh ? "zh" : "en"]}
        <Indicator
          aria-hidden="true"
          className={`size-3.5 shrink-0 ${direction ? "text-foreground" : "text-foreground-subtle"}`}
        />
      </button>
    );
  }
  function setColumnFilter(column: ProposalColumn, values: string[]) {
    ai.updateProposalQuery((current) => {
      const next = { ...current.filters };
      if (values.length) next[column] = values;
      else delete next[column];
      return { ...current, filters: next };
    });
  }
  function filterButton(column: ProposalColumn) {
    return (
      <AIReqProposalColumnFilter
        column={column}
        items={groups}
        selected={filters[column] ?? EMPTY_SELECTION}
        releaseTitles={releaseTitles}
        collator={collator}
        zh={zh}
        onChange={(values) => setColumnFilter(column, values)}
      />
    );
  }
  function clearFilters() {
    ai.updateProposalQuery(() => EMPTY_PROPOSAL_QUERY);
  }
  const tableWidth = columns.reduce((width, column) => width + proposalColumns[column].width, 0);
  const spareWidth = Math.max(0, tableViewportWidth - availableActions - tableWidth);
  const peopleColumnCount = columns.filter(
    (column) => proposalColumns[column].group === "people",
  ).length;
  // 先让姓名和工号使用表格余量，再扩展标题，避免人员换行时操作列前仍留着空白。
  const peopleColumnExtra = Math.min(56, Math.floor(spareWidth / Math.max(1, peopleColumnCount)));
  const titleWidth = Math.min(
    320,
    proposalColumns.title.width + spareWidth - peopleColumnCount * peopleColumnExtra,
  );
  const previousLabel = zh ? "上一页" : "Previous page";
  const nextLabel = zh ? "下一页" : "Next page";
  useLayoutEffect(() => {
    const viewport = tableScroll.current;
    const table = viewport?.firstElementChild;
    if (!viewport || !table) return;
    // 同时监听外部面板尺寸与表格列宽。横滚只在越过固定列边界时更新显示。
    const measure = () => {
      const width = viewport.clientWidth;
      // 导航切页会隐藏列表。保留上次有效尺寸，避免把隐藏状态的零宽当成可见布局。
      if (!width) return;
      const reservedActions = parseFloat(
        getComputedStyle(viewport).getPropertyValue("--actions-width"),
      );
      const hasStart = viewport.scrollLeft > 1;
      const hasEnd = viewport.scrollWidth - width - viewport.scrollLeft > 1;
      setTableViewport((current) =>
        current.width === width &&
        current.reservedActions === reservedActions &&
        current.hasStart === hasStart &&
        current.hasEnd === hasEnd
          ? current
          : { width, reservedActions, hasStart, hasEnd },
      );
    };
    const observer = new ResizeObserver(measure);
    measure();
    observer.observe(viewport);
    observer.observe(table);
    const actionsHeader = table.querySelector("thead [data-pinned=end]");
    if (actionsHeader) observer.observe(actionsHeader);
    viewport.addEventListener("scroll", measure, { passive: true });
    return () => {
      observer.disconnect();
      viewport.removeEventListener("scroll", measure);
    };
  }, []);
  useEffect(() => {
    if (!showDwellTime) return;
    const update = () => setNow(Date.now());
    update();
    const timer = window.setInterval(update, 60_000);
    return () => window.clearInterval(timer);
  }, [showDwellTime]);
  // 按查询槽和范围重置分页；同目标重读不重新定位列表。
  useLayoutEffect(() => setPage(0), [projectId, releaseId, proposalQuery]);
  useLayoutEffect(() => {
    // 表格保留挂载，切页和改变筛选时从新结果的第一行读起。
    if (tableScroll.current) tableScroll.current.scrollTop = 0;
  }, [currentPage, projectId, releaseId, search, filters, sort]);
  return (
    <main
      aria-label={zh ? "需求共创" : "Co-creation"}
      className="@container/conversation h-full min-h-0 min-w-0 flex-1 overflow-hidden bg-background text-ui-base"
    >
      <div className="flex h-full min-h-0 min-w-0 flex-col">
        <section
          aria-label={zh ? "需求列表" : "Requirements list"}
          className="flex min-h-0 flex-col overflow-hidden rounded-xl border border-card-border bg-card text-foreground group-data-[aireq-split]/panes:flex-1 group-data-[aireq-split]/panes:rounded-lg"
        >
          <div
            ref={toolbarRef}
            className="shrink-0 border-b border-border/60 px-3 py-2.5 @min-[760px]/conversation:px-4"
          >
            <AIReqProposalFilters
              query={query}
              applied={applied}
              hasFilters={hasFilters}
              releaseTitles={releaseTitles}
              items={groups}
              collator={collator}
              searchInput={searchInput}
              zh={zh}
              onSearch={(value) =>
                ai.updateProposalQuery((current) => ({ ...current, query: value }))
              }
              onChangeColumn={setColumnFilter}
              onClear={clearFilters}
            >
              <AIReqProposalColumnConfig
                columns={columnConfig.preferences.columns}
                visibleColumns={columns}
                mergedColumns={mergedColumns}
                autoFit={columnConfig.preferences.autoFit === true}
                disabled={!columnConfig.ready}
                saving={columnConfig.saving}
                error={columnConfig.error}
                zh={zh}
                onChange={(next, fit = false) =>
                  updatePreferences({
                    autoFit: fit,
                    columns: next,
                    sort: next.includes(sort.column) ? sort : defaultProposalSort,
                  })
                }
                onReset={() => updatePreferences(defaultProposalPreferences)}
                onRetry={columnConfig.retry}
              />
            </AIReqProposalFilters>
            <p
              hidden={!tableReady}
              id={sortSummaryId}
              aria-live="polite"
              className="mt-1.5 text-ui-caption text-foreground-subtle"
            >
              {zh
                ? `排序：${sortName} · ${sortDirection}`
                : `Sorted by ${sortName} · ${sortDirection}`}
            </p>
            {columnConfig.error && (
              <div className="mt-2 flex items-center gap-2">
                <p role="alert" className="text-ui-caption text-destructive">
                  {columnConfig.error}
                </p>
                <Button type="button" variant="outline" onClick={columnConfig.retry}>
                  {zh ? "重试" : "Retry"}
                </Button>
              </div>
            )}
          </div>
          {!tableReady && !columnConfig.error && (
            <p role="status" className="px-4 py-5 text-foreground-subtle">
              {zh ? "正在准备需求表格…" : "Preparing the requirements table…"}
            </p>
          )}
          {/* 滚动区作为行内 sr-only 文本的定位容器，避免其撑高外层面板并将表头滚出视野。 */}
          <div
            ref={tableScroll}
            role="region"
            aria-label={zh ? "需求表格" : "Requirements table"}
            tabIndex={tableReady ? 0 : undefined}
            data-scrolled-start={hasStart || undefined}
            data-scrolled-end={hasEnd || undefined}
            className="relative min-h-0 overflow-auto scroll-pr-(--actions-width) [scrollbar-gutter:stable] outline-none [--actions-width:var(--wide-actions-width)] focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-input-border-focused data-[scrolled-end=true]:[&_[data-pinned=end]]:shadow-[-4px_0_8px_-5px_var(--color-foreground-subtle)] @min-[520px]/conversation:@max-[620px]/conversation:[--actions-width:72px] @max-[520px]/conversation:[--actions-width:56px] @min-[760px]/conversation:scroll-pl-(--identity-width) @min-[760px]/conversation:data-[scrolled-start=true]:[&_[data-pinned=start]]:shadow-[4px_0_8px_-5px_var(--color-foreground-subtle)]"
            style={
              {
                "--wide-actions-width": `${actionsWidth}px`,
                "--identity-width": `${pinnedIdentity === "title" ? titleWidth : pinnedIdentity ? proposalColumns[pinnedIdentity].width : 0}px`,
              } as CSSProperties
            }
          >
            <table
              hidden={!tableReady}
              role="table"
              className="w-full table-fixed text-left text-ui-base"
              style={{ minWidth: `calc(${tableWidth}px + var(--actions-width))` }}
            >
              <colgroup>
                {columns.map((column) => (
                  <col
                    key={column}
                    style={{
                      width:
                        column === "title"
                          ? titleWidth
                          : proposalColumns[column].width +
                            (proposalColumns[column].group === "people" ? peopleColumnExtra : 0),
                    }}
                  />
                ))}
                {/* 人员与标题列分配后的余量留在固定操作列前。 */}
                <col />
                <col className="w-(--actions-width)" />
              </colgroup>
              <thead
                role="rowgroup"
                className="sticky top-0 z-20 bg-(--aireq-table-heading) text-ui-caption text-foreground-subtle"
              >
                <tr role="row" className="border-b border-border/60">
                  {columns.map((column) => {
                    const numeric = proposalColumns[column].group === "number";
                    const direction = sort.column === column ? sort.direction : undefined;
                    return (
                      <th
                        key={column}
                        scope="col"
                        aria-sort={direction}
                        data-pinned={pinnedIdentity === column ? "start" : undefined}
                        className={`px-3 py-1 first:pl-4 ${numeric ? "text-right" : "text-left"} ${pinnedIdentity === column ? "first:@min-[760px]/conversation:sticky first:@min-[760px]/conversation:left-0 first:@min-[760px]/conversation:z-10 first:@min-[760px]/conversation:bg-(--aireq-table-heading)" : ""}`}
                      >
                        {isFilterableProposalColumn(column) ? (
                          filterButton(column)
                        ) : (
                          <>
                            {sortButton(column)}
                            {column === "title" && showIdInTitle && sortButton("id")}
                            {column === "title" && showProcessInTitle && filterButton("process")}
                          </>
                        )}
                      </th>
                    );
                  })}
                  <th role="presentation" aria-hidden="true" />
                  <th
                    scope="col"
                    data-pinned="end"
                    className="sticky right-0 z-10 border-l border-border/60 bg-(--aireq-table-heading) py-2 pr-4 text-right font-medium @max-[620px]/conversation:pr-0 @max-[620px]/conversation:text-center"
                  >
                    {zh ? "操作" : "Actions"}
                  </th>
                </tr>
              </thead>
              <tbody role="rowgroup">
                {filtered.slice(pageStart, pageEnd).map((item) => (
                  <AIReqProposalRow
                    key={item.id}
                    item={item}
                    columns={columns}
                    dwellPlacement={dwellPlacement}
                    longestDwell={longestDwell}
                    showProcessInTitle={showProcessInTitle}
                    showIdInTitle={showIdInTitle}
                    showOwnerInTitle={showOwnerInTitle}
                    releaseTitle={
                      releaseTitles.get(item.releaseId) ?? (zh ? "未分配" : "Unassigned")
                    }
                    search={search}
                    now={now}
                    zh={zh}
                  />
                ))}
              </tbody>
            </table>
          </div>
          {tableReady && !filtered.length && (
            <div className="border-t border-border/60 px-4 py-8 text-center text-ui-base">
              <p className="font-medium">
                {scopedGroups.length && hasFilters
                  ? zh
                    ? "没有符合筛选条件的需求。"
                    : "No requirements match these filters."
                  : releaseId
                    ? zh
                      ? "当前 PI 暂无需求。"
                      : "No requirements in this PI yet."
                    : zh
                      ? "当前项目暂无需求。"
                      : "No requirements in this project yet."}
              </p>
              {!!scopedGroups.length && hasFilters && (
                <Button
                  type="button"
                  variant="outline"
                  className="mt-3"
                  onClick={() => {
                    clearFilters();
                    searchInput.current?.focus();
                  }}
                >
                  {zh ? "清除筛选" : "Clear filters"}
                </Button>
              )}
            </div>
          )}
          <footer
            hidden={!tableReady}
            className="group-data-[aireq-split]/panes:mt-auto flex min-h-11 shrink-0 flex-wrap items-center justify-between gap-2 border-t border-border/60 px-3 py-1.5 @min-[760px]/conversation:px-4"
          >
            <span className="text-ui-sm tabular-nums text-foreground-subtle" role="status">
              {countText}
              {pageCount > 1 && (
                <span className="ml-2">
                  {zh ? `· 第 ${pageRange} 条` : `· Showing ${pageRange}`}
                </span>
              )}
            </span>
            {pageCount > 1 && (
              <nav
                aria-label={zh ? "需求分页" : "Requirement pages"}
                className="ml-auto flex shrink-0 items-center gap-2"
              >
                <Button
                  type="button"
                  size="icon"
                  variant="ghost"
                  aria-label={previousLabel}
                  title={previousLabel}
                  aria-disabled={currentPage === 0}
                  className="aria-disabled:cursor-not-allowed aria-disabled:opacity-60"
                  onClick={() => {
                    if (currentPage > 0) setPage(currentPage - 1);
                  }}
                >
                  <ChevronLeft aria-hidden="true" />
                </Button>
                <span role="status" className="text-ui-caption tabular-nums text-foreground-subtle">
                  <span aria-hidden="true">
                    {currentPage + 1} / {pageCount}
                  </span>
                  <span className="sr-only">
                    {zh
                      ? `第 ${currentPage + 1} 页，共 ${pageCount} 页`
                      : `Page ${currentPage + 1} of ${pageCount}`}
                  </span>
                </span>
                <Button
                  type="button"
                  size="icon"
                  variant="ghost"
                  aria-label={nextLabel}
                  title={nextLabel}
                  aria-disabled={currentPage + 1 >= pageCount}
                  className="aria-disabled:cursor-not-allowed aria-disabled:opacity-60"
                  onClick={() => {
                    if (currentPage + 1 < pageCount) setPage(currentPage + 1);
                  }}
                >
                  <ChevronRight aria-hidden="true" />
                </Button>
              </nav>
            )}
          </footer>
        </section>
      </div>
    </main>
  );
}
