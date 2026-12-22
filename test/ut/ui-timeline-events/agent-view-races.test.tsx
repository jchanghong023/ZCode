// @vitest-environment jsdom
import { act, useState } from "react";
import { expect, it, vi } from "bun:test";
import type {
  IZCodeAgentService,
  ZCodeAgentSessionTarget,
  ZCodeAgentSubagentRowsRangeResult,
  ZCodeAgentSubagentSummary,
} from "../../../packages/services/src/zcode-agent/zcodeAgent.js";
import { ZCodeIntlProvider } from "../../../packages/ui/src/i18n/IntlProvider.js";
import { useConversationAgentView } from "../../../packages/ui/src/v4/useConversationAgentView.js";
import { render } from "../support/render.js";
import { text } from "../ui-timeline/fixtures.js";

type Reader = Pick<
  IZCodeAgentService,
  "listConversationSubagentsV4" | "conversationSubagentRowsRangeV4"
>;
const parentA = { sessionId: "parent-a", workspacePath: "/workspace" };
const parentB = { ...parentA, sessionId: "parent-b" };
const assigned = (id: string): ZCodeAgentSubagentSummary => ({
  id,
  name: `Reviewer ${id}`,
  status: "success",
  canSend: true,
});
const range = (
  rows: ZCodeAgentSubagentRowsRangeResult["rows"],
  hasMore = false,
): ZCodeAgentSubagentRowsRangeResult => ({
  rows,
  hasMore,
  atRevision: 1,
  atLogEpoch: "child-epoch-1",
  status: "success",
});

type ProbeProps = {
  reader: Reader;
  target: ZCodeAgentSessionTarget;
  revision?: number;
  beforeRead?: (reader: Reader) => Promise<unknown>;
};
function Probe({ reader, target, revision = 0, beforeRead }: ProbeProps) {
  const view = useConversationAgentView(reader, target, revision, undefined, beforeRead);
  const [finishedPages, setFinishedPages] = useState(0);
  return (
    <>
      {view.agents.map(({ id, label }) => (
        <button key={id} data-select={id} onClick={() => view.selectAgent(id)}>
          {label}
        </button>
      ))}
      <button
        data-older
        onClick={() => void view.loadOlder().then(() => setFinishedPages((n) => n + 1))}
      >
        Earlier
      </button>
      <button
        data-refresh
        onClick={() => view.selectedAgentId && view.refresh(view.selectedAgentId)}
      >
        Refresh
      </button>
      <span data-selected>{view.selectedAgentId ?? "none"}</span>
      <span data-error>{view.error?.message ?? ""}</span>
      <span data-rows>
        {view.rows.map((row) => (row.kind === "assistantText" ? row.text : row.kind)).join("|")}
      </span>
      <span data-loading>{String(view.loading)}</span>
      <span data-older-available>{String(view.hasOlder)}</span>
      <span data-finished-pages>{finishedPages}</span>
    </>
  );
}
const view = (props: ProbeProps) => (
  <ZCodeIntlProvider>
    <Probe {...props} />
  </ZCodeIntlProvider>
);
const contents = (container: HTMLElement, selector: string) =>
  container.querySelector(selector)?.textContent;
async function click(container: HTMLElement, selector: string) {
  const button = container.querySelector<HTMLButtonElement>(selector);
  if (!button) throw new Error(`Missing button ${selector}`);
  await act(async () => {
    button.click();
  });
}

it.each(["resolved", "rejected"] as const)(
  "ignores %s roster and transcript reads from the previous parent",
  async (outcome) => {
    const oldRoster = Promise.withResolvers<ZCodeAgentSubagentSummary[]>();
    const oldRows = Promise.withResolvers<ZCodeAgentSubagentRowsRangeResult | null>();
    const reader = {
      listConversationSubagentsV4: vi
        .fn<Reader["listConversationSubagentsV4"]>()
        .mockResolvedValueOnce([assigned("old")])
        .mockReturnValueOnce(oldRoster.promise)
        .mockResolvedValue([assigned("current")]),
      conversationSubagentRowsRangeV4: vi
        .fn<Reader["conversationSubagentRowsRangeV4"]>()
        .mockReturnValueOnce(oldRows.promise)
        .mockResolvedValue(range([text({ text: "Only the current parent's review" })])),
    };
    const { container, rerender } = render(view({ reader, target: parentA }));
    await act(async () => {});
    await click(container, '[data-select="old"]');
    expect(contents(container, "[data-loading]")).toBe("true");
    await act(async () => {
      rerender(view({ reader, target: parentA, revision: 1 }));
    });
    expect(reader.listConversationSubagentsV4).toHaveBeenCalledTimes(2);

    await act(async () => {
      rerender(view({ reader, target: parentB }));
    });
    await click(container, '[data-select="current"]');
    await act(async () => {
      if (outcome === "resolved") {
        oldRoster.resolve([assigned("obsolete")]);
        oldRows.resolve(range([text({ text: "Obsolete conversation" })]));
      } else {
        oldRoster.reject("old roster disconnected");
        oldRows.reject("old transcript disconnected");
      }
    });
    expect(container.querySelectorAll("[data-select]")).toHaveLength(1);
    expect(contents(container, '[data-select="current"]')).toBe("Reviewer current");
    expect(contents(container, "[data-selected]")).toBe("current");
    expect(contents(container, "[data-rows]")).toBe("Only the current parent's review");
    expect(contents(container, "[data-loading]")).toBe("false");
    expect(contents(container, "[data-error]")).toBe("");
  },
);

it("never issues a roster or transcript RPC that lost its scope while waiting for readiness", async () => {
  const oldRosterReady = Promise.withResolvers<void>();
  const oldChildReady = Promise.withResolvers<void>();
  const beforeRead = vi
    .fn<NonNullable<ProbeProps["beforeRead"]>>()
    .mockReturnValueOnce(oldRosterReady.promise)
    .mockResolvedValueOnce(undefined)
    .mockReturnValueOnce(oldChildReady.promise)
    .mockResolvedValue(undefined);
  const reader = {
    listConversationSubagentsV4: vi
      .fn<Reader["listConversationSubagentsV4"]>()
      .mockImplementation(async ({ sessionId }) => [
        assigned(sessionId === parentA.sessionId ? "a" : "b"),
      ]),
    conversationSubagentRowsRangeV4: vi
      .fn<Reader["conversationSubagentRowsRangeV4"]>()
      .mockResolvedValue(range([text({ text: "Ready review" })])),
  };
  const { container, rerender } = render(view({ reader, target: parentA, beforeRead }));
  await act(async () => {
    rerender(view({ reader, target: parentB, beforeRead }));
  });
  await click(container, '[data-select="b"]');
  expect(contents(container, "[data-loading]")).toBe("true");
  await act(async () => {
    rerender(view({ reader, target: parentA, beforeRead }));
  });
  await act(async () => {
    oldRosterReady.resolve();
    oldChildReady.resolve();
  });
  expect(reader.listConversationSubagentsV4.mock.calls).toEqual([
    [expect.objectContaining(parentB)],
    [expect.objectContaining(parentA)],
  ]);
  await click(container, '[data-select="a"]');
  expect(reader.conversationSubagentRowsRangeV4).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ ...parentA, agentId: "a" }),
  );
  expect(contents(container, "[data-rows]")).toBe("Ready review");
  expect(contents(container, "[data-error]")).toBe("");
});

it("completes queued pagination without reusing an obsolete cursor when a tail refresh reaches the beginning", async () => {
  const refresh = Promise.withResolvers<ZCodeAgentSubagentRowsRangeResult>();
  const reader = {
    listConversationSubagentsV4: vi
      .fn<Reader["listConversationSubagentsV4"]>()
      .mockResolvedValue([assigned("a")]),
    conversationSubagentRowsRangeV4: vi
      .fn<Reader["conversationSubagentRowsRangeV4"]>()
      .mockResolvedValueOnce(range([text({ rowId: 5, text: "Original tail" })], true))
      .mockReturnValueOnce(refresh.promise),
  };
  const { container } = render(view({ reader, target: parentA }));
  await act(async () => {});
  await click(container, '[data-select="a"]');
  await click(container, "[data-refresh]");
  await click(container, "[data-older]");
  expect(contents(container, "[data-loading]")).toBe("true");
  expect(contents(container, "[data-finished-pages]")).toBe("0");
  expect(contents(container, "[data-rows]")).toBe("Original tail");
  await act(async () => {
    refresh.resolve(range([text({ rowId: 1, text: "Complete new window" })]));
  });
  expect(reader.conversationSubagentRowsRangeV4.mock.calls.map(([p]) => p.beforeRowId)).toEqual([
    undefined,
    undefined,
  ]);
  expect(contents(container, "[data-finished-pages]")).toBe("1");
  expect(contents(container, "[data-loading]")).toBe("false");
  expect(contents(container, "[data-older-available]")).toBe("false");
  expect(contents(container, "[data-rows]")).toBe("Complete new window");
});

it("stops paging when a response contains only overlapping rows, preserving the latest transcript", async () => {
  const reader = {
    listConversationSubagentsV4: vi
      .fn<Reader["listConversationSubagentsV4"]>()
      .mockResolvedValue([assigned("a")]),
    conversationSubagentRowsRangeV4: vi
      .fn<Reader["conversationSubagentRowsRangeV4"]>()
      .mockResolvedValueOnce(range([text({ rowId: 5, text: "Current transcript" })], true))
      .mockResolvedValueOnce(range([text({ rowId: 5, text: "Stale duplicate" })], true)),
  };
  const { container } = render(view({ reader, target: parentA }));
  await act(async () => {});
  await click(container, '[data-select="a"]');
  await click(container, "[data-older]");
  expect(contents(container, "[data-rows]")).toBe("Current transcript");
  expect(contents(container, "[data-older-available]")).toBe("false");
  await click(container, "[data-older]");
  expect(reader.conversationSubagentRowsRangeV4.mock.calls.map(([p]) => p.beforeRowId)).toEqual([
    undefined,
    5,
  ]);
  expect(contents(container, "[data-finished-pages]")).toBe("2");
});

it("releases pending older-history navigation on selection change even when the old request never returns on time", async () => {
  const paging = Promise.withResolvers<ZCodeAgentSubagentRowsRangeResult>();
  const reader = {
    listConversationSubagentsV4: vi
      .fn<Reader["listConversationSubagentsV4"]>()
      .mockResolvedValue([assigned("a"), assigned("b")]),
    conversationSubagentRowsRangeV4: vi
      .fn<Reader["conversationSubagentRowsRangeV4"]>()
      .mockResolvedValueOnce(range([text({ rowId: 5, text: "A's tail" })], true))
      .mockReturnValueOnce(paging.promise)
      .mockResolvedValueOnce(range([text({ text: "B's tail" })])),
  };
  const { container } = render(view({ reader, target: parentA }));
  await act(async () => {});
  await click(container, '[data-select="a"]');
  await click(container, "[data-older]");
  expect(contents(container, "[data-loading]")).toBe("true");
  expect(contents(container, "[data-finished-pages]")).toBe("0");
  await click(container, '[data-select="b"]');
  expect(contents(container, "[data-finished-pages]")).toBe("1");
  expect(contents(container, "[data-loading]")).toBe("false");
  expect(contents(container, "[data-rows]")).toBe("B's tail");
  await act(async () => {
    paging.resolve(range([text({ rowId: 4, text: "A's older page" })]));
  });
  expect(contents(container, "[data-rows]")).toBe("B's tail");
  expect(contents(container, "[data-error]")).toBe("");
});
