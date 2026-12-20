// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { AIReqProposalRow } from "../../../packages/ui/src/aireq/proposals/AIReqProposalRow.js";
import { useAIReq } from "../../../packages/ui/src/aireq/AIReqContext.js";
import { useAIReqSidePane } from "../../../packages/ui/src/aireq/side-pane/AIReqSidePaneContext.js";
import {
  buttonByLabel,
  buttonByText,
  click,
  flushAsync,
  makeRequirement,
  makeSource,
  makeView,
  renderWith,
  waitFor,
} from "../ui-proposals/helpers.js";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function ActiveDestination() {
  const ai = useAIReq();
  const { activeTab, isOpen } = useAIReqSidePane();
  return (
    <>
      <output aria-label="Discussion phase">{ai?.selection.discussionPhase}</output>
      {isOpen && activeTab && (
        <button id={`aireq-tab-${activeTab.id}`}>
          {activeTab.selection.irId} · {activeTab.initialVersion ?? "Current version"}
        </button>
      )}
    </>
  );
}

function renderRow() {
  const item = makeRequirement({
    title: "Audit exports",
    sessions: [
      {
        projectId: "project-a",
        irId: "IR001",
        sessionId: "requirements-session",
        phase: "requirements",
      },
      { projectId: "project-a", irId: "IR001", sessionId: "solution-session", phase: "solution" },
    ],
    documentVersion: { number: 4 },
    basis: { id: "basis-v1", version: 1, landed: true, requiresAcknowledgement: false },
    documentHistory: [
      {
        number: 3,
        confirmation: { employeeId: "s11111111", confirmedAt: "2026-10-01" },
        materials: [],
        srs: [],
      },
    ],
  });
  return renderWith(
    makeSource(makeView({ requirements: [item] })),
    <>
      <ActiveDestination />
      <div aria-label="Scrollable requirements" style={{ overflowY: "auto" }}>
        <table>
          <thead style={{ position: "sticky" }}>
            <tr>
              <th>Requirements</th>
            </tr>
          </thead>
          <tbody>
            <AIReqProposalRow
              item={item}
              columns={["title", "version"]}
              showProcessInTitle={false}
              showIdInTitle={false}
              showOwnerInTitle={false}
              releaseTitle="January PI"
              search=""
              now={Date.now()}
              zh={false}
            />
          </tbody>
        </table>
      </div>
    </>,
  );
}

it("行菜单的方案和需求入口切到各自讨论，文档入口关闭菜单后打开当前版本", async () => {
  const { container } = renderRow();
  const more = buttonByLabel(container, "More actions · Audit exports");
  const phase = container.querySelector('[aria-label="Discussion phase"]');
  await flushAsync();
  click(more);
  click(buttonByLabel(document.body, "Discuss solution · Audit exports"));
  await waitFor(() => expect(phase?.textContent).toBe("solution"));
  click(more);
  const menu = document.querySelector('[aria-label="More actions"]')!;
  click(buttonByText(menu, "Discuss requirements"));
  await waitFor(() => expect(phase?.textContent).toBe("requirements"));
  click(more);
  click(buttonByText(document.querySelector('[aria-label="More actions"]')!, "View documents"));
  await waitFor(() => expect(document.activeElement?.textContent).toBe("IR001 · Current version"));
  expect(more.getAttribute("aria-expanded")).toBe("false");
});

it("查看上次定版把焦点交给指定版本，并把被表头盖住的需求行滚动到表头下", async () => {
  const { container } = renderRow();
  const scrollport = container.querySelector<HTMLElement>(
    '[aria-label="Scrollable requirements"]',
  )!;
  const row = scrollport.querySelector("tbody tr")!;
  const header = scrollport.querySelector("thead")!;
  const scroll = vi.fn();
  Object.defineProperty(scrollport, "scrollBy", { value: scroll });
  vi.spyOn(scrollport, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 100, 600, 800));
  vi.spyOn(header, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 100, 600, 40));
  vi.spyOn(row, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 115, 600, 50));
  await flushAsync();
  click(buttonByLabel(container, "Last confirmed V3 · Audit exports"));
  expect(document.activeElement?.textContent).toBe("IR001 · 3");
  await waitFor(() => expect(scroll).toHaveBeenCalledWith({ top: -25, behavior: "instant" }), 100);
  expect(scroll).toHaveBeenCalledTimes(1);
});
