import { Mic } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { ControlHintTooltip } from "@/ControlHintTooltip.js";
import { Button } from "@/components/ui/button.js";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog.js";
import {
  resolveRecognitionConstructor,
  VoiceDraftSession,
  type SpeechRecognitionLike,
  type SpeechRecognitionScope,
  type VoiceViewState,
} from "./voiceTranscript.js";

export interface AIReqVoiceInputButtonProps {
  disabled: boolean;
  appendText: (text: string) => boolean;
  focusInput: () => void;
}

/**
 * 团队黄区需求／红区方案的语音转文字入口。识别文字先进入可编辑预览，确认才追加到草稿；
 * 取消、权限拒绝、识别失败、会话切换与卸载都丢弃迟到结果，不发送也不生成附件。
 */
export function AIReqVoiceInputButton({
  disabled,
  appendText,
  focusInput,
}: AIReqVoiceInputButtonProps) {
  const constructorRef = useRef(
    resolveRecognitionConstructor(
      typeof window === "undefined" ? undefined : (window as Window & SpeechRecognitionScope),
    ),
  );
  const supported = constructorRef.current !== null;
  const sessionRef = useRef(new VoiceDraftSession());
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const [view, setView] = useState<VoiceViewState>(() => sessionRef.current.snapshot());
  const [open, setOpen] = useState(false);
  const sync = useCallback(() => setView(sessionRef.current.snapshot()), []);

  const stopRecognition = useCallback(() => {
    const recognition = recognitionRef.current;
    recognitionRef.current = null;
    if (!recognition) return;
    recognition.onresult = null;
    recognition.onerror = null;
    recognition.onend = null;
    try {
      recognition.abort();
    } catch {
      // 未启动时 abort 可能抛错；取消订阅已保证迟到结果不会写入草稿。
    }
  }, []);

  useEffect(() => stopRecognition, [stopRecognition]);

  const cancel = () => {
    sessionRef.current.cancel();
    sync();
    stopRecognition();
    setOpen(false);
    focusInput();
  };

  const start = () => {
    const Recognition = constructorRef.current;
    if (!Recognition || disabled) return;
    sessionRef.current.start();
    sync();
    setOpen(true);
    let recognition: SpeechRecognitionLike;
    try {
      recognition = new Recognition();
    } catch {
      sessionRef.current.error(undefined);
      sync();
      return;
    }
    recognitionRef.current = recognition;
    recognition.continuous = false;
    recognition.interimResults = true;
    recognition.lang = "zh-CN";
    recognition.onresult = (event) => {
      sessionRef.current.result(event.results);
      sync();
    };
    recognition.onerror = (event) => {
      sessionRef.current.error(event.error);
      sync();
    };
    recognition.onend = () => {
      sessionRef.current.end();
      sync();
    };
    try {
      recognition.start();
    } catch (cause) {
      sessionRef.current.error(cause instanceof Error ? cause.message : undefined);
      sync();
    }
  };

  const confirm = () => {
    const appended = sessionRef.current.confirm(appendText);
    if (!appended) {
      sync();
      return;
    }
    stopRecognition();
    setOpen(false);
    focusInput();
  };

  const trigger = (
    <Button
      type="button"
      variant="ghost"
      size="icon-sm"
      disabled={disabled || !supported}
      aria-label="语音输入"
      title={supported ? "语音输入" : "当前浏览器不支持语音识别"}
      data-testid="aireq-voice-input"
      onClick={start}
    >
      <Mic className="size-4" aria-hidden="true" />
    </Button>
  );

  return (
    <>
      {supported ? (
        trigger
      ) : (
        <ControlHintTooltip title="当前浏览器不支持语音识别">{trigger}</ControlHintTooltip>
      )}
      <Dialog
        open={open}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) cancel();
        }}
      >
        <DialogContent
          aria-label="语音识别"
          aria-describedby={undefined}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            focusInput();
          }}
        >
          <DialogTitle>核对语音文字</DialogTitle>
          {view.status === "listening" ? (
            <p className="text-ui-sm text-foreground-subtle">正在聆听，说完可点击确认…</p>
          ) : null}
          <textarea
            aria-label="识别文字"
            className="min-h-24 w-full rounded-md border border-input-border bg-input p-2 text-ui-base"
            readOnly={view.status !== "review"}
            rows={4}
            value={view.status === "review" ? view.reviewText : view.liveText}
            onChange={(event) => {
              sessionRef.current.edit(event.target.value);
              sync();
            }}
          />
          {view.error ? (
            <p role="alert" className="text-ui-sm text-destructive">
              {view.error}
            </p>
          ) : null}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={cancel}>
              取消
            </Button>
            <Button
              type="button"
              onClick={confirm}
              disabled={view.status !== "review" || !view.reviewText.trim()}
            >
              确认追加
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
