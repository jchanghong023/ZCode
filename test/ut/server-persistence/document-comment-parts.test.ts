import { afterAll, beforeAll, expect, it, vi } from "bun:test";
import type {
  AIReqIdentity,
  AIReqMaterialView,
  AIReqObjectRef,
  AIReqRequirementComment,
} from "@zcode/services/aireq";
import { addDocumentCommentPart } from "../../../packages/server/src/aireq/document-comment-parts.js";
import { withAIReqIdentity } from "../../../packages/server/src/aireq/identity.js";
import { productionStore } from "../../../packages/server/src/aireq/production-store.js";
import type { RequirementGroup } from "../../../packages/server/src/aireq/workflow-state.js";
import {
  createHarness,
  DEV,
  DEV2,
  IR,
  PROJECT,
  REQUIREMENTS_PATH,
  requirementGroup,
  sha256,
  type Harness,
} from "../server-workflow/harness.js";

let harness: Harness;
let seq = 0;
const batchId = (label: string) => `batch-${label}-${++seq}`;
const scope: AIReqObjectRef & { domain: string } = {
  projectId: PROJECT,
  irId: IR,
  domain: "1",
};

beforeAll(async () => {
  harness = await createHarness({ zone: "yellow" });
});

afterAll(async () => {
  await harness.cleanup();
});

function material(overrides: Partial<AIReqMaterialView> = {}): AIReqMaterialView {
  const content = overrides.content ?? "";
  return {
    projectId: PROJECT,
    irId: IR,
    path: REQUIREMENTS_PATH,
    kind: "ir",
    valid: true,
    content,
    sha256: sha256(content),
    size: Buffer.byteLength(content),
    ...overrides,
  };
}

function groupWith(
  entries: { number: number; materials: AIReqMaterialView[] }[],
): RequirementGroup {
  return requirementGroup({
    documentHistory: entries.map((entry) => ({
      number: entry.number,
      confirmation: { employeeId: DEV.employeeId, confirmedAt: "2099-01-01T00:00:00Z" },
      materials: entry.materials,
      srs: [],
    })),
  });
}

function commentSpy(failFirst = false) {
  let calls = 0;
  return vi.fn(
    async (
      _scope: AIReqObjectRef & { domain: string },
      body: string,
    ): Promise<AIReqRequirementComment> => {
      calls += 1;
      if (failFirst && calls === 1) throw new Error("cloud down");
      return { id: null, body };
    },
  );
}

const send = (
  group: RequirementGroup,
  part: { version: number; batchId: string; part: number },
  addComment: Parameters<typeof addDocumentCommentPart>[3],
  who: AIReqIdentity = DEV,
  targetScope = scope,
) => withAIReqIdentity(who, () => addDocumentCommentPart(group, targetScope, part, addComment));

async function rejection(promise: Promise<unknown>): Promise<Error & { status?: number }> {
  try {
    await promise;
  } catch (error) {
    return error as Error & { status?: number };
  }
  throw new Error("expected rejection");
}

it("rejects invalid part numbers before binding a batch or calling the comment port", async () => {
  const group = groupWith([{ number: 1, materials: [material({ content: "正文一\n" })] }]);
  const addComment = commentSpy();
  const id = batchId("invalid-part");
  for (const part of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
    const error = await rejection(send(group, { version: 1, batchId: id, part }, addComment));
    expect(error.message).toBe("分条序号无效，请重新发送。");
  }
  expect(addComment).not.toHaveBeenCalled();
  expect(productionStore().get(`document-comment-batch:${id}`)).toBeUndefined();
  // 同批次随后可从第一条正常发送。
  await expect(
    send(group, { version: 1, batchId: id, part: 1 }, addComment),
  ).resolves.toMatchObject({
    body: expect.stringContaining("正文一"),
  });
});

it("new single-part batch is generated server-side from the confirmed snapshot and stored without body", async () => {
  const group = groupWith([
    { number: 1, materials: [material({ content: "# 需求\n第一版正文\n" })] },
  ]);
  const addComment = commentSpy();
  const id = batchId("happy");
  const result = await send(group, { version: 1, batchId: id, part: 1 }, addComment);
  expect(addComment).toHaveBeenCalledWith(scope, expect.stringContaining("# 需求"));
  expect(result.body).toBe<unknown>(addComment.mock.calls[0]?.[1]);
  expect(result.body).toContain(`【${IR} · V1 · 已确认 · 第1条／共1条 · ${id}】`);
  expect(result.body).toContain("# 需求\n第一版正文\n");
  expect(productionStore().get(`document-comment-batch:${id}`)).toEqual({
    projectId: PROJECT,
    irId: IR,
    employeeId: DEV.employeeId,
    version: 1,
    partCount: 1,
  });
});

it("new batch must start at part 1 and match the latest confirmed version (412, unbound)", async () => {
  const group = groupWith([{ number: 2, materials: [material({ content: "第二版\n" })] }]);
  const addComment = commentSpy();

  const badPart = batchId("start-at-two");
  const startError = await rejection(
    send(group, { version: 2, batchId: badPart, part: 2 }, addComment),
  );
  expect(startError.message).toBe("请从第一条开始发送。");
  expect(startError.status).toBe(412);
  expect(productionStore().get(`document-comment-batch:${badPart}`)).toBeUndefined();

  const stale = batchId("stale-version");
  const staleError = await rejection(
    send(group, { version: 1, batchId: stale, part: 1 }, addComment),
  );
  expect(staleError.message).toBe("定版版本已变化，请重新核对后再发送。");
  expect(staleError.status).toBe(412);
  expect(addComment).not.toHaveBeenCalled();

  // 修正后同一批次编号可正常绑定（失败未留下半成品批次）。
  await expect(
    send(group, { version: 2, batchId: stale, part: 1 }, addComment),
  ).resolves.toMatchObject({ body: expect.stringContaining("第二版") });
});

it("new batch without any confirmed snapshot reports version changed with 412", async () => {
  const addComment = commentSpy();
  const error = await rejection(
    send(requirementGroup(), { version: 1, batchId: batchId("none"), part: 1 }, addComment),
  );
  expect(error.message).toBe("定版版本已变化，请重新核对后再发送。");
  expect(error.status).toBe(412);
  expect(addComment).not.toHaveBeenCalled();
});

it("splits long confirmed content, sends later parts from the bound batch, and rejects out-of-range parts", async () => {
  const content = "段落正文。\n\n".repeat(3000);
  const group = groupWith([{ number: 1, materials: [material({ content })] }]);
  const addComment = commentSpy();
  const id = batchId("long");
  const first = await send(group, { version: 1, batchId: id, part: 1 }, addComment);
  const record = productionStore().get<{ partCount: number }>(`document-comment-batch:${id}`);
  const total = record?.partCount ?? 0;
  expect(total).toBeGreaterThan(1);
  expect(first.body).toContain(`第1条／共${total}条`);
  expect(first.body.length).toBeLessThanOrEqual(10_000);

  for (let part = 2; part <= total; part++) {
    const result = await send(group, { version: 1, batchId: id, part }, addComment);
    expect(result.body).toContain(`第${part}条／共${total}条`);
    expect(result.body.length).toBeLessThanOrEqual(10_000);
  }
  // 各条正文拼接（去掉首行标题）即原定版正文。
  const joined = addComment.mock.calls
    .map(([, body]) => body.slice(body.indexOf("\n\n") + 2))
    .join("");
  expect(joined).toBe(content);

  const callsBefore = addComment.mock.calls.length;
  const error = await rejection(
    send(group, { version: 1, batchId: id, part: total + 1 }, addComment),
  );
  expect(error.message).toBe("分条序号超出本次发送范围。");
  expect(addComment.mock.calls.length).toBe(callsBefore);
});

it("existing batch rejects mismatched project, ir, operator, or version without calling the port", async () => {
  const group = groupWith([{ number: 1, materials: [material({ content: "正文\n" })] }]);
  const addComment = commentSpy();
  const id = batchId("mismatch");
  await send(group, { version: 1, batchId: id, part: 1 }, addComment);
  const attempts: Promise<unknown>[] = [
    send(group, { version: 1, batchId: id, part: 1 }, addComment, DEV, {
      ...scope,
      projectId: "other",
    }),
    send(group, { version: 1, batchId: id, part: 1 }, addComment, DEV, {
      ...scope,
      irId: "IR999999",
    }),
    send(group, { version: 2, batchId: id, part: 1 }, addComment),
    send(group, { version: 1, batchId: id, part: 1 }, addComment, DEV2),
  ];
  for (const attempt of attempts) {
    const error = await rejection(attempt);
    expect(error.message).toBe("批次与当前需求、版本或操作者不符，请重新确认发送。");
  }
  expect(addComment).toHaveBeenCalledTimes(1);
});

it("resending an old batch after a newer confirmation rebuilds the old version body", async () => {
  const old = "第一版正文\n";
  const group = groupWith([
    { number: 1, materials: [material({ content: old })] },
    { number: 2, materials: [material({ content: "第二版正文\n" })] },
  ]);
  const addComment = commentSpy();
  const id = batchId("old-batch");
  // 批次在 V1 时绑定；随后 V2 已定版，补发仍须用 V1 正文与标题。
  await send(
    groupWith([{ number: 1, materials: [material({ content: old })] }]),
    {
      version: 1,
      batchId: id,
      part: 1,
    },
    addComment,
  );
  const resent = await send(group, { version: 1, batchId: id, part: 1 }, addComment);
  expect(resent.body).toContain("V1");
  expect(resent.body).toContain(old);
  expect(resent.body).not.toContain("第二版正文");
});

it("new-batch unreadable snapshots surface the material error (or unreadable) with 412 and stay unbound", async () => {
  const addComment = commentSpy();

  const withError = groupWith([
    {
      number: 1,
      materials: [
        material({
          valid: false,
          content: undefined,
          error: "材料读取故障。",
          sha256: "",
          size: 0,
        }),
      ],
    },
  ]);
  const id1 = batchId("mat-error");
  const e1 = await rejection(send(withError, { version: 1, batchId: id1, part: 1 }, addComment));
  expect(e1.message).toBe("材料读取故障。");
  expect(e1.status).toBe(412);
  expect(productionStore().get(`document-comment-batch:${id1}`)).toBeUndefined();

  const noContent = groupWith([{ number: 1, materials: [material({ content: undefined })] }]);
  const e2 = await rejection(
    send(noContent, { version: 1, batchId: batchId("no-content"), part: 1 }, addComment),
  );
  expect(e2.message).toBe(`无法读取定版材料 ${REQUIREMENTS_PATH}。`);
  expect(e2.status).toBe(412);

  for (const content of ["   \n  ", "正文\0含空字符"]) {
    const blank = groupWith([{ number: 1, materials: [material({ content })] }]);
    const error = await rejection(
      send(blank, { version: 1, batchId: batchId("blank"), part: 1 }, addComment),
    );
    expect(error.message).toBe("该定版版本的需求正文不可读，请刷新后核对。");
    expect(error.status).toBe(412);
  }
  expect(addComment).not.toHaveBeenCalled();
});

it("existing-batch resend against a now-unreadable snapshot throws the unreadable rule without 412", async () => {
  const materials = [material({ content: "可用正文\n" })];
  const group = groupWith([{ number: 1, materials }]);
  const addComment = commentSpy();
  const id = batchId("becomes-unreadable");
  await send(group, { version: 1, batchId: id, part: 1 }, addComment);

  materials[0] = material({ content: "   " });
  const blank = await rejection(send(group, { version: 1, batchId: id, part: 1 }, addComment));
  expect(blank.message).toBe("该定版版本的需求正文不可读，请刷新后核对。");
  expect(blank.status).toBeUndefined();

  materials[0] = material({
    valid: false,
    content: undefined,
    error: "快照已损坏。",
    sha256: "",
    size: 0,
  });
  const broken = await rejection(send(group, { version: 1, batchId: id, part: 1 }, addComment));
  expect(broken.message).toBe("快照已损坏。");

  // 定版快照中仅剩带 srId 的同路径材料时不算需求正文。
  materials[0] = material({ content: "SR 正文\n", srId: "SR1" });
  const srOnly = await rejection(send(group, { version: 1, batchId: id, part: 1 }, addComment));
  expect(srOnly.message).toBe("该定版版本的需求正文不可读，请刷新后核对。");
  expect(addComment).toHaveBeenCalledTimes(1);
});

it("a failed comment call keeps the batch bound so the same part can be resent", async () => {
  const group = groupWith([{ number: 1, materials: [material({ content: "待发送正文\n" })] }]);
  const addComment = commentSpy(true);
  const id = batchId("retry-after-failure");
  await expect(send(group, { version: 1, batchId: id, part: 1 }, addComment)).rejects.toThrow(
    "cloud down",
  );
  expect(productionStore().get(`document-comment-batch:${id}`)).toMatchObject({ partCount: 1 });
  await expect(
    send(group, { version: 1, batchId: id, part: 1 }, addComment),
  ).resolves.toMatchObject({
    body: expect.stringContaining("待发送正文"),
  });
  expect(addComment).toHaveBeenCalledTimes(2);
});
