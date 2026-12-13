import { useLayoutEffect, useRef, useState } from "react";
import { ControlHintTooltip } from "@/ControlHintTooltip.js";
import { Button } from "@/components/ui/button.js";
import { toast } from "@/components/ui/toast.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { formatUserFacingError } from "@/lib/errorMessage.js";
import type { ComposerToolsPort } from "@/v4/ConversationComposer.js";
import { useAIReqDataSource } from "../data-source.js";
import { prepareOriginalDiscussionDraft } from "./originalDiscussionDraft.js";

export function AIReqInsertOriginalButton({
  projectId,
  irId,
  irTitle,
  port,
}: {
  projectId: string;
  irId: string;
  irTitle: string;
  port: ComposerToolsPort;
}) {
  const source = useAIReqDataSource();
  const { locale } = useZCodeIntl();
  const zh = locale === "zh-CN";
  const label = zh ? "插入云龙原文" : "Insert original IR";
  const latestPort = useRef(port);
  const inFlight = useRef<AbortController | null>(null);
  const [pendingSource, setPendingSource] = useState<typeof source | null>(null);
  const pending = pendingSource === source;
  useLayoutEffect(() => {
    latestPort.current = port;
  }, [port]);
  useLayoutEffect(
    () => () => {
      // 切换讨论或数据源后，旧原文和图片不可应用到当前输入框。
      inFlight.current?.abort();
      inFlight.current = null;
      // 中止后旧请求的 finally 因身份不符不再清理 pendingSource；数据源对象在同
      // 一切换中通常不变，若不清除，新 IR 的按钮会误显示“正在插入…”并变淡。
      setPendingSource(null);
    },
    [projectId, irId, source],
  );

  async function insert() {
    if (inFlight.current || latestPort.current.disabled) return;
    const request = new AbortController();
    inFlight.current = request;
    setPendingSource(source);
    const unavailable = zh
      ? "输入框当前无法插入原文，请重试。"
      : "The composer is unavailable. Try again.";
    try {
      const { description } = await source.readRequirementDetails({ projectId, irId });
      if (request.signal.aborted) return;
      const { text, files, imageCount } = await prepareOriginalDiscussionDraft(
        description,
        request.signal,
        (imageSource) => source.readRequirementImage({ projectId, irId }, imageSource),
      );
      if (request.signal.aborted) return;
      const composer = latestPort.current;
      const heading = irTitle ? `${irId} · ${irTitle}` : irId;
      const content = text ? `${heading}\n\n${text}` : heading;
      if (composer.disabled || !composer.appendText(content)) throw new Error(unavailable);
      const added = composer.addFiles(files).length;
      const skipped = imageCount - added;
      if (skipped) {
        toast(
          zh
            ? `${skipped} 张云龙原图未能加入草稿。`
            : `${skipped} original IR image(s) could not be added.`,
          { variant: "warning", position: "bottom-center" },
        );
      } else if (!text && !added) {
        toast(
          zh
            ? "已插入 IR 信息。云龙原文暂无正文。"
            : "Inserted the IR details. There is no original text.",
          {
            variant: "warning",
            position: "bottom-center",
          },
        );
      }
      composer.focusInput();
    } catch (cause) {
      if (!request.signal.aborted) {
        toast(
          formatUserFacingError(
            cause,
            zh ? "云龙原文插入失败，请重试。" : "Could not insert the original IR. Try again.",
          ),
          {
            variant: "warning",
            position: "bottom-center",
          },
        );
      }
    } finally {
      if (inFlight.current === request) {
        inFlight.current = null;
        setPendingSource(null);
      }
    }
  }

  return (
    <ControlHintTooltip
      title={label}
      description={
        zh
          ? "将当前 IR 的编号、标题和云龙原文插入输入框。"
          : "Add this IR’s ID, title, original text and images to the draft."
      }
    >
      <Button
        type="button"
        variant="secondary"
        aria-label={label}
        aria-disabled={port.disabled || pending}
        className="h-7 gap-1 rounded-lg aria-disabled:opacity-60"
        onClick={() => void insert()}
      >
        {pending ? (
          zh ? (
            "正在插入…"
          ) : (
            "Inserting…"
          )
        ) : (
          <>
            <span className="hidden @max-[36rem]/composer:inline">
              {zh ? "插入原文" : "Insert original"}
            </span>
            <span className="@max-[36rem]/composer:hidden">{label}</span>
          </>
        )}
      </Button>
    </ControlHintTooltip>
  );
}
