import { afterAll, beforeEach, describe, expect, it } from "bun:test";
import { withAIReqIdentity } from "../../../packages/server/src/aireq/identity.js";
import { syncProjectNames } from "../../../packages/server/src/aireq/project-settings.js";
import { SessionRuntime, type SessionRecord } from "../../../packages/server/src/native/runtime.js";
import { ProjectDirectoryService } from "../../../packages/server/src/project-directory.js";

// Synthetic identities only — never a real employee account.
const EMPLOYEE = "a12345678";
const CLIENT = "test-client-1";
const ACTOR = `${EMPLOYEE}:${CLIENT}`;

const PROJECTS = [
  { id: "proj-a", name: "Alpha" },
  { id: "proj-b", name: "Beta" },
] as const;

function workspaceOf(projectId: string): { workspacePath: string; workspaceIdentity: string } {
  return {
    workspacePath: `/aireq/projects/${projectId}`,
    workspaceIdentity: `aireq-workspace:${projectId}`,
  };
}

function makeSession(
  overrides: Partial<SessionRecord> & Pick<SessionRecord, "sessionId">,
): SessionRecord {
  const workspace = workspaceOf("proj-a");
  return {
    workspaceKey: workspace.workspaceIdentity,
    workspaceRef: { ...workspace },
    draftCreatorActor: ACTOR,
    skills: [],
    logEpoch: "epoch-test",
    seq: 0,
    revision: 0,
    phase: "idle",
    createdAt: 111,
    lastActivityAt: 222,
    meta: { title: "A task", titleSource: "custom" },
    rows: [],
    usage: {},
    plan: null,
    queuedInputs: [],
    nextAdmissionSeq: 0,
    activeTurn: null,
    config: {
      provider: "p",
      model: "m",
      thought: "t",
      thoughtLevels: [],
      followupMode: "queue",
      mode: "agent",
    },
    ...overrides,
  } as unknown as SessionRecord;
}

let runtime: SessionRuntime;
let service: ProjectDirectoryService;

function asIdentity<T>(run: () => Promise<T>): Promise<T> {
  return withAIReqIdentity({ employeeId: EMPLOYEE, clientId: CLIENT }, run);
}

beforeEach(() => {
  syncProjectNames([...PROJECTS]);
  runtime = new SessionRuntime();
  service = new ProjectDirectoryService(runtime);
});

afterAll(() => {
  syncProjectNames([]);
});

describe("ProjectDirectoryService.readTree", () => {
  it("rejects callers without a connection identity", async () => {
    await expect(service.readTree()).rejects.toMatchObject({
      code: "BUSINESS_RULE_VIOLATION",
      publicMessage: true,
    });
  });

  it("projects configured projects even when there are no sessions", async () => {
    const tree = await asIdentity(() => service.readTree());
    expect(tree.projects).toEqual([
      { id: "proj-a", name: "Alpha" },
      { id: "proj-b", name: "Beta" },
    ]);
    expect(tree.tasks).toEqual([]);
  });

  it("lists an own listed session in its project workspace with a title fallback", async () => {
    runtime.sessions.set(
      "sess-1",
      makeSession({ sessionId: "sess-1", meta: { title: "", titleSource: "default" } }),
    );
    runtime.sessions.set(
      "sess-2",
      makeSession({
        sessionId: "sess-2",
        workspaceKey: "aireq-workspace:proj-b",
        workspaceRef: { ...workspaceOf("proj-b") },
        meta: { title: "Beta work", titleSource: "custom" },
        createdAt: 10,
        lastActivityAt: 20,
      }),
    );
    const tree = await asIdentity(() => service.readTree());
    expect(tree.tasks).toEqual([
      {
        taskId: "sess-1",
        title: "新任务",
        workspacePath: "/aireq/projects/proj-a",
        workspaceIdentity: "aireq-workspace:proj-a",
        createdAt: 111,
        updatedAt: 222,
        projectId: "proj-a",
      },
      {
        taskId: "sess-2",
        title: "Beta work",
        workspacePath: "/aireq/projects/proj-b",
        workspaceIdentity: "aireq-workspace:proj-b",
        createdAt: 10,
        updatedAt: 20,
        projectId: "proj-b",
      },
    ]);
  });

  it("hides drafts, other actors' drafts, and sessions outside configured workspaces", async () => {
    runtime.sessions.set("draft-sess", makeSession({ sessionId: "draft-sess", phase: "draft" }));
    runtime.sessions.set(
      "other-actor",
      makeSession({ sessionId: "other-actor", draftCreatorActor: "b87654321:other-client" }),
    );
    runtime.sessions.set(
      "wrong-path",
      makeSession({
        sessionId: "wrong-path",
        workspaceRef: {
          workspacePath: "/aireq/projects/proj-a-elsewhere",
          workspaceIdentity: "aireq-workspace:proj-a",
        },
      }),
    );
    runtime.sessions.set(
      "wrong-identity",
      makeSession({
        sessionId: "wrong-identity",
        workspaceRef: {
          workspacePath: "/aireq/projects/proj-a",
          workspaceIdentity: "aireq-workspace:proj-zzz",
        },
        workspaceKey: "aireq-workspace:proj-zzz",
      }),
    );
    runtime.sessions.set(
      "wrong-key",
      makeSession({
        sessionId: "wrong-key",
        workspaceKey: "workspace:somehash",
      }),
    );
    const tree = await asIdentity(() => service.readTree());
    expect(tree.tasks).toEqual([]);
  });
});

describe("ProjectDirectoryService.resolveSessionDirectories", () => {
  beforeEach(() => {
    runtime.sessions.set("sess-1", makeSession({ sessionId: "sess-1" }));
  });

  it("resolves an accessible session with or without an explicit identity", async () => {
    const workspace = workspaceOf("proj-a");
    await expect(
      asIdentity(() =>
        service.resolveSessionDirectories({
          taskId: "sess-1",
          workspacePath: workspace.workspacePath,
        }),
      ),
    ).resolves.toEqual({ projectId: "proj-a" });
    await expect(
      asIdentity(() =>
        service.resolveSessionDirectories({
          taskId: "sess-1",
          workspacePath: workspace.workspacePath,
          workspaceIdentity: workspace.workspaceIdentity,
        }),
      ),
    ).resolves.toEqual({ projectId: "proj-a" });
  });

  it("rejects mismatched path or identity and unknown sessions with a business rule", async () => {
    const workspace = workspaceOf("proj-a");
    const expected = {
      code: "BUSINESS_RULE_VIOLATION",
      message: "会话不存在或当前无法访问，请返回需求重新打开。",
    };
    await expect(
      asIdentity(() =>
        service.resolveSessionDirectories({
          taskId: "sess-1",
          workspacePath: "/aireq/projects/proj-b",
        }),
      ),
    ).rejects.toMatchObject(expected);
    await expect(
      asIdentity(() =>
        service.resolveSessionDirectories({
          taskId: "sess-1",
          workspacePath: workspace.workspacePath,
          workspaceIdentity: "aireq-workspace:proj-b",
        }),
      ),
    ).rejects.toMatchObject(expected);
    await expect(
      asIdentity(() =>
        service.resolveSessionDirectories({
          taskId: "no-such-session",
          workspacePath: workspace.workspacePath,
        }),
      ),
    ).rejects.toMatchObject(expected);
  });

  it("rejects requests validated against the strict schema and missing identity", async () => {
    const workspace = workspaceOf("proj-a");
    await expect(
      asIdentity(() =>
        service.resolveSessionDirectories({
          taskId: "sess-1",
          workspacePath: workspace.workspacePath,
          extra: true,
        } as never),
      ),
    ).rejects.toThrow();
    await expect(
      service.resolveSessionDirectories({
        taskId: "sess-1",
        workspacePath: workspace.workspacePath,
      }),
    ).rejects.toMatchObject({ code: "BUSINESS_RULE_VIOLATION" });
  });
});
