// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { AIReqTeamModelSettings } from "../../../packages/ui/src/aireq/settings/AIReqTeamModelSettings.js";
import type { AIReqTeamModels } from "@zcode/services/aireq";
import { click, makeSource, renderWith, waitFor } from "../ui-proposals/helpers.js";

const fixture: AIReqTeamModels = {
  revision: "initial",
  roles: [],
  models: [],
  providers: [{ id: "isolated-provider", enabled: true }],
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("preserves a pending provider change after disconnect; explicit retry keeps its original identity", async () => {
  const source = makeSource();
  const read = vi.mocked(source.readTeamModels);
  const update = vi.mocked(source.updateTeamModels);
  read.mockResolvedValue(fixture);
  update.mockRejectedValueOnce(new Error("connection lost"));
  update.mockResolvedValueOnce({
    ...fixture,
    revision: "saved",
    providers: [{ id: "isolated-provider", enabled: false }],
  });
  const { container, unmount } = renderWith(
    source,
    <AIReqTeamModelSettings onDraftActionsChange={() => {}} />,
  );
  const provider = () => container.querySelector('[role="checkbox"]');
  const save = () =>
    Array.from(container.querySelectorAll("button")).find((button) =>
      /保存团队配置|Save team settings/.test(button.textContent ?? ""),
    );
  try {
    await waitFor(() => expect(provider()?.getAttribute("aria-checked")).toBe("true"));
    click(provider());
    click(save());
    await waitFor(() =>
      expect(container.querySelector('[role="alert"]')?.textContent).toMatch(
        /未能确认保存|Could not confirm the save/,
      ),
    );
    expect(provider()?.getAttribute("aria-checked")).toBe("false");
    expect(update).toHaveBeenCalledTimes(1);
    click(save());
    await waitFor(() => expect(save()).toBeUndefined());
    const [first, retry] = update.mock.calls;
    expect(retry).toEqual(first);
    expect(retry?.[0]).toMatchObject({
      revision: "initial",
      operationId: expect.any(String),
      changes: { kind: "provider", providerId: "isolated-provider", enabled: false },
    });
    expect(provider()?.getAttribute("aria-checked")).toBe("false");
    expect(read).toHaveBeenCalledTimes(1);
  } finally {
    unmount();
  }
});

it("reloads a conflicted snapshot without submitting the stale draft again", async () => {
  const source = makeSource();
  const read = vi.mocked(source.readTeamModels);
  const update = vi.mocked(source.updateTeamModels);
  read
    .mockResolvedValueOnce(fixture)
    .mockResolvedValueOnce({ ...fixture, revision: "the-other-admin" });
  update.mockRejectedValueOnce(
    Object.assign(new Error("团队模型设置已变化，请重新读取后再保存。"), {
      code: "BUSINESS_RULE_VIOLATION",
    }),
  );
  const { container, unmount } = renderWith(
    source,
    <AIReqTeamModelSettings onDraftActionsChange={() => {}} />,
  );
  const provider = () => container.querySelector('[role="checkbox"]');
  const button = (name: RegExp) =>
    Array.from(container.querySelectorAll("button")).find((element) =>
      name.test(element.textContent ?? ""),
    );
  try {
    await waitFor(() => expect(provider()?.getAttribute("aria-checked")).toBe("true"));
    click(provider());
    click(button(/保存团队配置|Save team settings/));
    await waitFor(() =>
      expect(container.querySelector('[role="alert"]')?.textContent).toContain(
        "团队模型设置已变化",
      ),
    );
    click(button(/丢弃修改并重新读取|Discard and reload/));
    await waitFor(() => expect(provider()?.getAttribute("aria-checked")).toBe("true"));
    expect(update).toHaveBeenCalledTimes(1);
    expect(button(/保存团队配置|Save team settings/)).toBeUndefined();
  } finally {
    unmount();
  }
});
