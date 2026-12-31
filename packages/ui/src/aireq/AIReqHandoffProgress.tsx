import { Activity } from "lucide-react";
import { Button } from "@/components/ui/button.js";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover.js";
import { formatUserFacingError } from "@/lib/errorMessage.js";
import { useAIReq, useAIReqProposalPageActions } from "./AIReqContext.js";
import type { AIReqHandoffStatus } from "./contract.js";

// 首包失败时还没有可选项目，交接进度不能依赖共创列表或当前项目。
export function AIReqHandoffProgress({ zh }: { zh: boolean }) {
  const ai = useAIReq()!;
  const { handoff, refreshHandoff } = useAIReqProposalPageActions()!;
  const projectNames = ai.view?.projects;
  const handoffNeedsAttention =
    Boolean(handoff?.failure || handoff?.value?.basisConflicts?.length || handoff?.value?.pendingProjects?.length) ||
    handoff?.value?.status === "failed" ||
    handoff?.value?.status === "unknown";
  const handoffLabelText = zh ? "本区交接进度" : "Local handoff status";

  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-lg"
          className="relative"
          aria-label={handoffLabelText}
          title={handoffLabelText}
        >
          <Activity aria-hidden="true" />
          {handoffNeedsAttention && (
            <span
              aria-hidden="true"
              className="absolute top-1.5 right-1.5 size-1.5 rounded-full bg-destructive"
            />
          )}
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        aria-label={handoffLabelText}
        className="max-h-(--radix-popover-content-available-height) w-80 overflow-y-auto max-w-(--radix-popover-content-available-width) gap-2"
      >
        <p className="text-ui-base font-medium">{handoffLabelText}</p>
        <div
          role="status"
          aria-label={handoffLabelText}
          className={
            handoff?.failure
              ? "text-ui-caption leading-relaxed text-destructive wrap-anywhere"
              : "text-ui-caption leading-relaxed text-foreground-subtle wrap-anywhere"
          }
        >
          {handoff?.failure ? (
            <>
              {formatUserFacingError(
                handoff.failure.cause,
                zh ? "无法读取交接进度。" : "Could not read handoff status.",
              )}
              <Button
                type="button"
                variant="link"
                size="sm"
                onClick={() => void refreshHandoff()}
              >
                {zh ? "重读交接进度" : "Reload handoff status"}
              </Button>
            </>
          ) : handoff?.value ? (
            <HandoffSummary
              value={handoff.value}
              zh={zh}
              projectName={(id) =>
                projectNames?.find((project) => project.id === id)?.name ?? id
              }
            />
          ) : zh ? (
            "正在读取交接进度…"
          ) : (
            "Reading handoff status…"
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}

export function handoffLabel(zone: AIReqHandoffStatus["zone"], status: AIReqHandoffStatus["status"], zh: boolean) {
  switch (status) {
    case "idle": return zone === "red"
      ? zh ? "尚未收到交接" : "No handoff received"
      : zh ? "尚无发送记录" : "No outgoing handoff";
    case "pending": return zh ? "等待发送" : "Waiting to send";
    case "submitted": return zh ? "已提交发送" : "Submitted for sending";
    case "confirmed": return zh ? "发送已确认" : "Sending confirmed";
    case "failed": return zone === "red"
      ? zh ? "接收失败" : "Receive failed"
      : zh ? "发送失败" : "Sending failed";
    case "unknown": return zh ? "发送结果未知" : "Sending result unknown";
    case "accepted": return zh ? "已接纳，正文待落地" : "Accepted; documents pending";
    case "landed": return zh ? "已接纳，正文已落地" : "Accepted; documents delivered";
  }
}

function HandoffSummary({
  value,
  zh,
  projectName,
}: {
  value: AIReqHandoffStatus;
  zh: boolean;
  projectName(id: string): string;
}) {
  const { zone, status, sequence, updatedAt, projectCount, count, documentCount, reason, pendingProjects } = value;
  const locale = zh ? "zh-CN" : "en-US";
  const timestamp = (stamp: number) => {
    const date = new Date(stamp);
    return (
      <time dateTime={date.toISOString()} title={zh ? "北京时间" : "Beijing time"}>
        {date.toLocaleString(locale, { timeZone: "Asia/Shanghai" })}
      </time>
    );
  };
  const label = zone === "red"
    ? (zh ? "红区接收" : "Red zone receive")
    : (zh ? "黄区发送" : "Yellow zone send");
  const outcome = zone === "red" && status === "landed" && documentCount === 0
    ? (zh ? "已接纳，仅目录" : "Catalogue accepted; no documents")
    : handoffLabel(zone, status, zh);
  return (
    <>
      {label}{sequence === undefined ? "" : ` #${sequence}`} · {outcome}
      {updatedAt !== undefined && <> · {timestamp(updatedAt)}</>}
      {status !== "idle" && (
        <span>
          {projectCount === undefined ? "" : zh ? ` · ${projectCount} 个项目` : ` · ${projectCount} projects`}
          {count === undefined ? "" : zh ? ` · ${count} 条需求` : ` · ${count} requirements`}
          {zh ? ` · ${documentCount === undefined ? "文档数未知" : `${documentCount} 份文档`}` :
            ` · ${documentCount === undefined ? "document count unknown" : `${documentCount} documents`}`}
        </span>
      )}
      {reason && <div>{reason}</div>}
      {/* 失败尝试不推进接纳水位，即使编号相同也必须分开显示。 */}
      {zone === "red" && status === "failed" && (
        <p className="mt-2">
          {value.acceptedSequence === undefined
            ? zh ? "尚未接纳交接包" : "No handoff accepted yet"
            : `${zh ? "最近成功接纳" : "Last accepted"} #${value.acceptedSequence}`}
          {value.acceptedAt !== undefined && <> · {timestamp(value.acceptedAt)}</>}
        </p>
      )}
      {zone === "red" && !!pendingProjects?.length && (
        <div className="mt-2">
          <p className="font-medium text-foreground">{zh ? "待落地项目：" : "Projects awaiting delivery:"}</p>
          <ul className="space-y-1">
            {pendingProjects.map((id) => (
              <li key={id}>
                {projectName(id)}
                {value.pendingProjectReasons?.[id] && ` · ${value.pendingProjectReasons[id]}`}
              </li>
            ))}
          </ul>
        </div>
      )}
      {zone === "red" && !!value.basisConflicts?.length && (
        <div className="mt-2">
          <p className="font-medium text-foreground">{zh ? "需求依据冲突" : "Requirement conflicts"}</p>
          <ul className="space-y-1">
            {value.basisConflicts.map(({ projectId, irId, acceptedVersion, incomingVersion }) => (
              <li key={JSON.stringify([projectId, irId])}>
                {projectName(projectId)} · {irId}
                <div>
                  {zh
                    ? `红区保留 V${acceptedVersion}，收到 V${incomingVersion}${acceptedVersion === incomingVersion ? "（正文不同）" : ""}`
                    : `Kept V${acceptedVersion} in red zone, received V${incomingVersion}${acceptedVersion === incomingVersion ? " (different text)" : ""}`}
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}
    </>
  );
}
