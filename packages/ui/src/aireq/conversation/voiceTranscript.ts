/** 浏览器 Web Speech API 的最小结构；识别结果按快照替换，不做增量累加。 */
export interface RecognitionAlternativeLike {
  readonly transcript: string;
}

export interface RecognitionResultLike {
  readonly length: number;
  readonly 0: RecognitionAlternativeLike | undefined;
}

export interface RecognitionResultListLike {
  readonly length: number;
  readonly [index: number]: RecognitionResultLike | undefined;
}

export interface SpeechRecognitionEventLike {
  readonly results: RecognitionResultListLike;
}

export interface SpeechRecognitionErrorLike {
  readonly error: string;
}

export interface SpeechRecognitionLike {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  start(): void;
  stop(): void;
  abort(): void;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: SpeechRecognitionErrorLike) => void) | null;
  onend: (() => void) | null;
}

export type RecognitionCtor = new () => SpeechRecognitionLike;

/**
 * 真实浏览器只在部分实现中挂载语音识别构造器，TS DOM 类型不声明这两个非标准属性。
 * 按实际可选接口描述，让调用方把 window 收窄到这里，缺失时明确不可用。
 */
export interface SpeechRecognitionScope {
  SpeechRecognition?: RecognitionCtor;
  webkitSpeechRecognition?: RecognitionCtor;
}

/** 只接受浏览器真实提供的构造器，缺失时明确不可用，不做任何替代实现。 */
export function resolveRecognitionConstructor(
  scope: SpeechRecognitionScope | undefined,
): RecognitionCtor | null {
  if (!scope) return null;
  return scope.SpeechRecognition ?? scope.webkitSpeechRecognition ?? null;
}

/** text 是本次识别的完整快照，替换上一条，不追加。 */
export function transcriptFromResults(results: RecognitionResultListLike | undefined): string {
  if (!results) return "";
  let text = "";
  for (let index = 0; index < results.length; index += 1) {
    const alternative = results[index]?.[0];
    if (alternative && typeof alternative.transcript === "string") text += alternative.transcript;
  }
  return text;
}

/** 只按浏览器给出的分类提示，权限拒绝与识别失败都明确说明，不显示虚假的成功结果。 */
export function voiceErrorMessage(code: string | undefined): string {
  switch (code) {
    case "not-allowed":
    case "service-not-allowed":
      return "麦克风权限被拒绝，请在浏览器中允许后重试。";
    case "audio-capture":
      return "没有可用的麦克风，无法语音输入。";
    case "network":
      return "语音识别网络失败，请重试。";
    case "no-speech":
      return "没有识别到语音，请重试。";
    default:
      return "语音识别失败，请重试。";
  }
}

export interface VoiceViewState {
  status: "idle" | "listening" | "review" | "error";
  liveText: string;
  reviewText: string;
  error: string | null;
}

const idleView: VoiceViewState = {
  status: "idle",
  liveText: "",
  reviewText: "",
  error: null,
};

/**
 * 语音草稿的纯状态机。成功、取消、迟到、失败与切换都在这里定性，界面只负责展示快照；
 * 真实识别服务在离线 E2E 中不可用，这些分支由 UT 覆盖并如实报告。
 */
export class VoiceDraftSession {
  private active = false;
  private appended = false;
  private view: VoiceViewState = { ...idleView };

  start(): void {
    this.active = true;
    this.appended = false;
    this.view = { ...idleView, status: "listening" };
  }

  result(results: RecognitionResultListLike | undefined): void {
    if (!this.active) return;
    const text = transcriptFromResults(results);
    this.view = { ...this.view, status: "listening", liveText: text };
  }

  error(code: string | undefined): void {
    if (!this.active) return;
    this.active = false;
    this.view = { ...idleView, status: "error", error: voiceErrorMessage(code) };
  }

  end(): void {
    if (!this.active) return;
    const value = this.view.liveText.trim();
    this.view = value
      ? { ...idleView, status: "review", liveText: this.view.liveText, reviewText: value }
      : { ...idleView };
  }

  edit(text: string): void {
    if (this.view.status !== "review") return;
    this.view = { ...this.view, reviewText: text };
  }

  /** 取消、拒绝、失败、卸载或换目标统一收口；之后到达的结果一律丢弃。 */
  cancel(): void {
    this.active = false;
    this.view = { ...idleView };
  }

  /** 确认只向当前草稿追加一次；失败保留可重试的核对文本。 */
  confirm(append: (text: string) => boolean): boolean {
    if (this.appended || this.view.status !== "review") return false;
    const value = this.view.reviewText.trim();
    if (!value) return false;
    this.appended = true;
    if (!append(value)) {
      this.appended = false;
      this.view = { ...this.view, error: "无法添加到当前草稿，请检查输入状态。" };
      return false;
    }
    this.cancel();
    return true;
  }

  snapshot(): VoiceViewState {
    return this.view;
  }
}
