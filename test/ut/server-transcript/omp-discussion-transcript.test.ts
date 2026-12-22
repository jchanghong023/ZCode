import { PROTOCOL_V4_LIMITS } from "@zcode/shared/zcode-protocol-v4";
import { expect, it } from "bun:test";
import { ompBashOutput } from "../../../packages/server/src/production/omp-tool-excerpts.js";
import { projectTranscript } from "../../../packages/server/src/production/omp-transcript.js";

it("reopens a discussion transcript with readable thinking in order and narration as reply text", () => {
  const { rows } = projectTranscript(
    [
      { role: "user", content: "核对结果。" },
      {
        role: "assistant",
        stopReason: "stop",
        content: [
          { type: "text", text: "我先检查。" },
          { type: "thinking", thinking: "比对实际输出。", duration: 125 },
          { type: "redactedThinking", thinking: "不可公开。" },
          { type: "thinking", thinking: "" },
          { type: "thinking", thinking: "已核对，结果如下。", narration: true },
          { type: "text", text: "校验通过。" },
        ],
      },
    ],
    1,
  );

  const visible = rows.filter((row) => row.kind === "assistantText" || row.kind === "reasoning");
  expect(visible).toMatchObject([
    { kind: "assistantText", text: "我先检查。", state: "complete" },
    { kind: "reasoning", text: "比对实际输出。", durationMs: 125, state: "complete" },
    { kind: "assistantText", text: "已核对，结果如下。\n校验通过。", state: "complete" },
  ]);
});

const { toolOutputFinalHeadBytes: head, toolOutputFinalTailBytes: tail } = PROTOCOL_V4_LIMITS;

it("keeps complete characters on both sides of the Bash output truncation marker", () => {
  const prefix = "表" + "a".repeat(head - 4);
  const suffix = "b".repeat(tail - 5) + "终";
  // 四字节 emoji 跨过头部切点，三字节汉字跨过尾部切点。
  const text = `${prefix}🚀 discarded 中${suffix}`;
  expect(ompBashOutput([{ type: "text", text }])?.display).toEqual({
    kind: "bash_output",
    output: `${prefix}\n…（输出已截断）…\n${suffix}`,
    truncated: true,
  });
});

it("keeps all Bash output when its UTF-8 byte length exactly fits the budget", () => {
  const text = "🙂".repeat((head + tail) / 4);
  expect(ompBashOutput(text)?.display).toEqual({
    kind: "bash_output",
    output: text,
    truncated: false,
  });
});
