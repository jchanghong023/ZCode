// @vitest-environment jsdom
import { describe, expect, it } from "bun:test";
import {
  draftTimeline,
  scanWorkflowDraft,
} from "../../../packages/ui/src/components/workflow-timeline/draft-scan.js";

describe("scanWorkflowDraft", () => {
  it("空脚本与没有标记的脚本都没有站也没有代理", () => {
    expect(scanWorkflowDraft("")).toEqual({ agents: [], phases: [] });
    expect(scanWorkflowDraft("const x = 1;\nlog('hi')")).toEqual({ agents: [], phases: [] });
  });

  it("闭合的 phase/agent 按出现序收集；三种引号都认", () => {
    const draft = scanWorkflowDraft(
      `phase("plan"); agent("alice"); phase('build'); agent(\`bob\`); phase("ship")`,
    );
    expect(draft.phases.map((p) => p.name)).toEqual(["plan", "build", "ship"]);
    expect(draft.phases.every((p) => p.typing === undefined)).toBe(true);
    expect(draft.agents).toEqual(["alice", "bob"]);
  });

  it("同名闭合阶段只留一站（再入在草稿里不重复画），代理去重保序", () => {
    const draft = scanWorkflowDraft(
      `phase("plan"); agent("a"); phase("build"); phase("plan"); agent("a"); agent("b"); agent("a")`,
    );
    expect(draft.phases.map((p) => p.name)).toEqual(["plan", "build"]);
    expect(draft.agents).toEqual(["a", "b"]);
  });

  it("未闭合的阶段标记是 typing 站：继续写字只更新这一站的名字", () => {
    const draft = scanWorkflowDraft(`phase("pl`);
    expect(draft.phases).toEqual([{ name: "pl", typing: true }]);
    const continued = scanWorkflowDraft(`phase("pl` + "\n" + `phase("plan")`);
    // 扫描器词法上第二段是新匹配，但折叠规则把它算作同一站的续写。
    expect(continued.phases).toEqual([{ name: "plan" }]);
  });

  it("未闭合阶段后跟另一个未闭合阶段仍只占一站；闭合后 typing 消失", () => {
    const draft = scanWorkflowDraft(`phase("a` + "\n" + `phase("ab`);
    expect(draft.phases).toEqual([{ name: "ab", typing: true }]);
    const closedLater = scanWorkflowDraft(`phase("a` + "\n" + `phase("ab"); phase("cd")`);
    expect(closedLater.phases).toEqual([{ name: "ab" }, { name: "cd" }]);
  });

  it("未闭合的 agent 标记被忽略；空名 agent 被忽略", () => {
    expect(scanWorkflowDraft(`agent("未完`).agents).toEqual([]);
    expect(scanWorkflowDraft(`agent(""); agent("bob")`).agents).toEqual(["bob"]);
  });

  it("没有引号的调用不认：phase() / phase(x) 跳过", () => {
    const draft = scanWorkflowDraft(`phase(); phase(name); phase("real")`);
    expect(draft.phases.map((p) => p.name)).toEqual(["real"]);
  });

  it("名字 trim；模板插值只取头部字面量", () => {
    const draft = scanWorkflowDraft('phase("  plan  "); agent(`研究员${i}`); phase(`阶段${n}`)');
    expect(draft.phases.map((p) => p.name)).toEqual(["plan", "阶段"]);
    expect(draft.agents).toEqual(["研究员"]);
  });

  it("引号不匹配时按未闭合处理（名字截到下一个引号前）", () => {
    const draft = scanWorkflowDraft(`phase("abc'); phase("def")`);
    // 第一个标记的 body 在单引号处停住、没有配对双引号 → typing 的 abc，
    // 随后 def 闭合标记沿用这站并改名。
    expect(draft.phases).toEqual([{ name: "def" }]);
  });

  it("单词边界：myphase( 不认，obj.phase( 认，phase (（中间空格）不认", () => {
    expect(scanWorkflowDraft(`myphase("x")`).phases).toEqual([]);
    expect(scanWorkflowDraft(`obj.phase("x")`).phases.map((p) => p.name)).toEqual(["x"]);
    expect(scanWorkflowDraft(`phase ("x")`).phases).toEqual([]);
  });

  it("空名闭合阶段也占一站（名字为空串），第二次同名空阶段被去重", () => {
    const draft = scanWorkflowDraft(`phase(""); phase(""); phase("a")`);
    expect(draft.phases.map((p) => p.name)).toEqual(["", "a"]);
  });

  it("代理名 trim 后去重", () => {
    const draft = scanWorkflowDraft(`agent(" a "); agent("a"); agent("  b")`);
    expect(draft.agents).toEqual(["a", "b"]);
  });

  it("流式增量：同一脚本逐段喂入，阶段列单调增长", () => {
    const chunks = [`phase("p`, `lan"); agent("x"); pha`, `se("b`, `uild")`];
    let script = "";
    const seen: string[][] = [];
    for (const chunk of chunks) {
      script += chunk;
      seen.push(scanWorkflowDraft(script).phases.map((p) => p.name));
    }
    expect(seen).toEqual([["p"], ["plan"], ["plan", "b"], ["plan", "build"]]);
  });
});

describe("draftTimeline", () => {
  it("站只带名字与下标身份：无药丸、无状态、相邻淡墨轨", () => {
    const model = draftTimeline({
      phases: [{ name: "plan" }, { name: "build", typing: true }, { name: "ship" }],
      agents: ["a", "b"],
    });
    expect(model.live).toBe(false);
    expect(model.draft).toEqual({ agents: 2 });
    expect(model.arcs).toEqual([]);
    expect(model.bands).toEqual([]);
    expect(model.runningIndex).toBeUndefined();
    expect(model.stations).toEqual([
      {
        id: "draft:0",
        naming: { id: "draft:0", name: "plan" },
        onLoop: false,
        pills: [],
        rounds: 0,
        status: undefined,
        track: 0,
        visited: false,
      },
      {
        id: "draft:1",
        naming: { id: "draft:1", name: "build" },
        onLoop: false,
        pills: [],
        rounds: 0,
        status: undefined,
        track: 0,
        visited: false,
      },
      {
        id: "draft:2",
        naming: { id: "draft:2", name: "ship" },
        onLoop: false,
        pills: [],
        rounds: 0,
        status: undefined,
        track: 0,
        visited: false,
      },
    ]);
    expect(model.rails).toEqual([
      { from: 0, ink: "faint", to: 1 },
      { from: 1, ink: "faint", to: 2 },
    ]);
  });

  it("空草稿：没有站也没有轨，代理数仍报", () => {
    const model = draftTimeline({ phases: [], agents: ["x"] });
    expect(model.stations).toEqual([]);
    expect(model.rails).toEqual([]);
    expect(model.draft).toEqual({ agents: 1 });
  });

  it("扫描结果直接喂进来：typing 站照样画（字段不进模型）", () => {
    const model = draftTimeline(scanWorkflowDraft(`phase("a"); agent("x"); agent("y"); phase("b`));
    expect(model.stations.map((s) => s.naming.name)).toEqual(["a", "b"]);
    expect(model.draft).toEqual({ agents: 2 });
  });
});
