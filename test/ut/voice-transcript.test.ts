import { describe, expect, it, vi } from "vitest";
import {
  resolveRecognitionConstructor,
  transcriptFromResults,
  VoiceDraftSession,
  voiceErrorMessage,
  type RecognitionCtor,
  type RecognitionResultListLike,
} from "../../packages/ui/src/aireq/conversation/voiceTranscript.js";

function results(...transcripts: string[]): RecognitionResultListLike {
  const list: Record<number, { length: number; 0: { transcript: string } }> = {};
  transcripts.forEach((transcript, index) => {
    list[index] = { length: 1, 0: { transcript } };
  });
  return Object.assign(list, { length: transcripts.length });
}

describe("voice transcript snapshot", () => {
  it("builds one replaceable snapshot from recognition results", () => {
    expect(transcriptFromResults(results("你好", "世界"))).toBe("你好世界");
    expect(transcriptFromResults(undefined)).toBe("");
    expect(transcriptFromResults(results("", "确认", ""))).toBe("确认");
    expect(transcriptFromResults({ length: 1, 0: undefined })).toBe("");
  });
});

describe("voice capability", () => {
  it("uses only the browser provided constructor and honors the webkit fallback", () => {
    const standard = vi.fn() as unknown as RecognitionCtor;
    const webkit = vi.fn() as unknown as RecognitionCtor;
    expect(resolveRecognitionConstructor(undefined)).toBeNull();
    expect(resolveRecognitionConstructor({})).toBeNull();
    expect(resolveRecognitionConstructor({ webkitSpeechRecognition: webkit })).toBe(webkit);
    expect(
      resolveRecognitionConstructor({ SpeechRecognition: standard, webkitSpeechRecognition: webkit }),
    ).toBe(standard);
  });

  it("names permission denial and failures without claiming success", () => {
    expect(voiceErrorMessage("not-allowed")).toContain("权限被拒绝");
    expect(voiceErrorMessage("service-not-allowed")).toContain("权限被拒绝");
    expect(voiceErrorMessage("audio-capture")).toContain("没有可用的麦克风");
    expect(voiceErrorMessage("network")).toContain("网络失败");
    expect(voiceErrorMessage("no-speech")).toContain("没有识别到语音");
    expect(voiceErrorMessage("unknown-code")).toContain("识别失败");
    expect(voiceErrorMessage(undefined)).toContain("识别失败");
  });
});

describe("voice draft session", () => {
  it("reviews editable text, appends once and never sends by itself", () => {
    const session = new VoiceDraftSession();
    const append = vi.fn().mockReturnValue(true);
    session.start();
    session.result(results("草稿文字"));
    session.end();
    expect(session.snapshot().status).toBe("review");
    expect(session.snapshot().reviewText).toBe("草稿文字");
    session.edit("草稿文字（已核对）");
    expect(session.confirm(append)).toBe(true);
    expect(append).toHaveBeenCalledExactlyOnceWith("草稿文字（已核对）");
    expect(session.confirm(append)).toBe(false);
    expect(session.snapshot().status).toBe("idle");
  });

  it("discards results that arrive after cancel or a target switch", () => {
    const session = new VoiceDraftSession();
    const append = vi.fn().mockReturnValue(true);
    session.start();
    session.result(results("切换前"));
    session.cancel(); // 卸载／切换目标／用户取消统一收口
    session.result(results("迟到文字"));
    session.end();
    expect(session.snapshot()).toEqual({
      status: "idle",
      liveText: "",
      reviewText: "",
      error: null,
    });
    expect(session.confirm(append)).toBe(false);
    expect(append).not.toHaveBeenCalled();
  });

  it("turns permission denial and recognition failure into errors, not drafts", () => {
    const session = new VoiceDraftSession();
    const append = vi.fn().mockReturnValue(true);
    session.start();
    session.result(results("部分结果"));
    session.error("not-allowed");
    expect(session.snapshot().status).toBe("error");
    expect(session.snapshot().error).toContain("权限被拒绝");
    expect(session.confirm(append)).toBe(false);

    session.start();
    session.error("network");
    expect(session.snapshot().error).toContain("网络失败");
    expect(append).not.toHaveBeenCalled();
  });

  it("keeps review text when the draft refuses the append", () => {
    const session = new VoiceDraftSession();
    session.start();
    session.result(results("待追加"));
    session.end();
    expect(session.confirm(() => false)).toBe(false);
    expect(session.snapshot().status).toBe("review");
    expect(session.snapshot().error).toContain("无法添加");
    expect(session.confirm(() => true)).toBe(true);
  });
});
