// @vitest-environment jsdom
import { describe, expect, it } from "bun:test";
import {
  clearAIReqObjectLink,
  primaryDiscussionAgent,
  readObjectLink,
  resolveObjectLink,
  selectionFromObjectLink,
  withoutObjectLink,
} from "../../../packages/ui/src/aireq/proposalRoutes.js";
import { makeRequirement, makeView } from "./helpers.js";

const session = (phase: "requirements" | "solution", sessionId: string) => ({
  projectId: "project-a",
  irId: "IR001",
  sessionId,
  phase,
});

describe("primaryDiscussionAgent", () => {
  it("prefers the requirements session even when solution comes first", () => {
    const group = makeRequirement({
      sessions: [session("solution", "s-sol"), session("requirements", "s-req")],
    });
    expect(primaryDiscussionAgent(group)).toBe("requirements");
  });

  it("falls back to the first session, and to undefined when none", () => {
    expect(primaryDiscussionAgent(makeRequirement({ sessions: [session("solution", "s1")] }))).toBe(
      "solution",
    );
    expect(
      primaryDiscussionAgent(makeRequirement({ sessions: [session("requirements", "s1")] })),
    ).toBe("requirements");
    expect(primaryDiscussionAgent(makeRequirement({ sessions: [] }))).toBeUndefined();
  });
});

describe("readObjectLink validation", () => {
  const base = "https://example.test/app";

  it("returns null when no aireq keys are present", () => {
    expect(readObjectLink(`${base}?foo=1`)).toBeNull();
    expect(readObjectLink(base)).toBeNull();
  });

  it("is invalid when project or ir is missing or blank after trim", () => {
    expect(readObjectLink(`${base}?aireqIr=IR1`)).toBe("invalid");
    expect(readObjectLink(`${base}?aireqProject=p1`)).toBe("invalid");
    expect(readObjectLink(`${base}?aireqProject=%20%20&aireqIr=IR1`)).toBe("invalid");
    expect(readObjectLink(`${base}?aireqProject=p1&aireqIr=`)).toBe("invalid");
    expect(readObjectLink(`${base}?aireqAgent=requirements`)).toBe("invalid");
  });

  it("is invalid when sr key present but blank, and when agent is unknown", () => {
    expect(readObjectLink(`${base}?aireqProject=p1&aireqIr=IR1&aireqSr=`)).toBe("invalid");
    expect(readObjectLink(`${base}?aireqProject=p1&aireqIr=IR1&aireqSr=%20`)).toBe("invalid");
    expect(readObjectLink(`${base}?aireqProject=p1&aireqIr=IR1&aireqAgent=chat`)).toBe("invalid");
    expect(readObjectLink(`${base}?aireqProject=p1&aireqIr=IR1&aireqAgent=`)).toBe("invalid");
  });

  it("trims identifiers and omits absent optional fields", () => {
    expect(readObjectLink(`${base}?aireqProject=%20p1%20&aireqIr=%20IR1%20`)).toEqual({
      projectId: "p1",
      irId: "IR1",
    });
    expect(
      readObjectLink(`${base}?aireqProject=p1&aireqIr=IR1&aireqRelease=&aireqSr=SR-1`),
    ).toEqual({ projectId: "p1", irId: "IR1", srId: "SR-1" });
  });

  it("accepts both agents and a release without sr", () => {
    expect(
      readObjectLink(`${base}?aireqProject=p1&aireqRelease=r1&aireqIr=IR1&aireqAgent=solution`),
    ).toEqual({ projectId: "p1", releaseId: "r1", irId: "IR1", agent: "solution" });
  });
});

describe("withoutObjectLink / clearAIReqObjectLink / selectionFromObjectLink", () => {
  it("strips only aireq keys and keeps other params and hash-less url", () => {
    const url = new URL(
      "https://example.test/app?aireqProject=p&aireqRelease=r&aireqIr=i&aireqSr=s&aireqAgent=solution&keep=1",
    );
    const out = withoutObjectLink(url);
    expect(out.toString()).toBe("https://example.test/app?keep=1");
    expect(withoutObjectLink(new URL("https://example.test/app?keep=1")).toString()).toBe(
      "https://example.test/app?keep=1",
    );
  });

  it("clearAIReqObjectLink rewrites the current jsdom url without aireq params", () => {
    window.history.replaceState({ marker: 7 }, "", "/app?aireqProject=p&aireqIr=IR9&keep=yes#frag");
    clearAIReqObjectLink();
    expect(window.location.search).toBe("?keep=yes");
    expect(window.location.hash).toBe("#frag");
    expect(window.history.state).toEqual({ marker: 7 });
    window.history.replaceState(null, "", "/");
  });

  it("selection maps fields and drops releaseId from the link", () => {
    expect(
      selectionFromObjectLink({
        projectId: "p",
        releaseId: "r-ignored",
        irId: "IR1",
        srId: "SR1",
        agent: "solution",
      }),
    ).toEqual({ projectId: "p", irId: "IR1", srId: "SR1", discussionPhase: "solution" });
    expect(selectionFromObjectLink({ projectId: "p", irId: "IR1" })).toEqual({
      projectId: "p",
      irId: "IR1",
    });
  });
});

describe("resolveObjectLink against a snapshot", () => {
  const ir = makeRequirement({ id: "IR001", projectId: "project-a", releaseId: "release-9" });
  const sr = {
    id: "SR-001",
    projectId: "project-a",
    irId: "IR001",
    title: "导出",
    documentPath: "docs/areq/IR001/SR-001/spec.md",
  };
  const view = makeView({ requirements: [ir], srs: [sr] });

  it("resolves with the IR's actual release, overriding a stale link release", () => {
    expect(
      resolveObjectLink({ projectId: "project-a", releaseId: "stale", irId: "IR001" }, view),
    ).toEqual({ projectId: "project-a", irId: "IR001", releaseId: "release-9" });
  });

  it("unassigned IR resolves without releaseId", () => {
    const unassigned = makeView({
      requirements: [makeRequirement({ releaseId: "" })],
      srs: [],
    });
    expect(resolveObjectLink({ projectId: "project-a", irId: "IR001" }, unassigned)).toEqual({
      projectId: "project-a",
      irId: "IR001",
    });
  });

  it("rejects unknown project, unknown IR, and SR not under the IR", () => {
    expect(resolveObjectLink({ projectId: "ghost", irId: "IR001" }, view)).toBeUndefined();
    expect(resolveObjectLink({ projectId: "project-a", irId: "IR404" }, view)).toBeUndefined();
    expect(
      resolveObjectLink({ projectId: "project-a", irId: "IR001", srId: "SR-404" }, view),
    ).toBeUndefined();
    // SR exists but under a different IR
    const other = makeView({
      requirements: [ir, makeRequirement({ id: "IR002", releaseId: "release-9" })],
      srs: [{ ...sr, irId: "IR002" }],
    });
    expect(
      resolveObjectLink({ projectId: "project-a", irId: "IR001", srId: "SR-001" }, other),
    ).toBeUndefined();
  });

  it("keeps sr and agent when resolvable", () => {
    expect(
      resolveObjectLink(
        { projectId: "project-a", irId: "IR001", srId: "SR-001", agent: "requirements" },
        view,
      ),
    ).toEqual({
      projectId: "project-a",
      irId: "IR001",
      srId: "SR-001",
      discussionPhase: "requirements",
      releaseId: "release-9",
    });
  });
});
