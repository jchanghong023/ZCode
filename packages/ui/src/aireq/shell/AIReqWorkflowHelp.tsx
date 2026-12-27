import type { RefObject } from "react";
import { Button } from "@/components/ui/button.js";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";

const steps = [
  {
    title: "黄区澄清需求",
    titleEn: "Clarify requirements in the yellow zone",
    description:
      "从「项目总览」打开项目或版本，选择 IR（云龙中的原始需求）进入「讨论需求」。用一次实际操作说明输入和预期结果，在右侧对照云龙原文与业务需求。可从顶栏「最近讨论」继续之前的讨论。",
    descriptionEn:
      "Open a project or release in Project overview, then discuss an IR (an original requirement in CloudDragon). Describe an input and expected result and compare the draft with the original on the right. Use Recent discussions in the top bar to resume a conversation.",
  },
  {
    title: "将需求交接到红区",
    titleEn: "Hand requirements to the red zone",
    description:
      "黄区将全部项目的 IR 目录单向交接给红区。从未定版的需求只交接目录；已有定版的需求只交接最近一次已定版正文，草稿不进入交接。定版后立即发起交接；黄区每五分钟检查一次，内容变化或上次发送未确认时才再次自动交接。任一项目的开发成员或管理员可在「项目交接」手动同步。核对故障时请记下交接编号：黄区的「发送已确认」不代表红区已接收；结果未知时先重连查看本区进度。红区列表显示本区接纳结果和待落地项目。另在黄区 IR 详情中，本项目开发或管理员可手动将该条 IR 的已定版文档作为评论追加到云龙对应需求，不覆盖原评论。",
    descriptionEn:
      "The yellow zone hands off the IR catalog for all projects to the red zone. An IR that has never been confirmed is sent as a catalog entry only. Otherwise, the handoff includes only the latest confirmed document, never a draft. Confirmation starts a handoff immediately. The yellow zone checks every five minutes and sends again only if the content changed or the previous send was not confirmed. A developer on any project or an administrator can send manually from Project handoff. Note the handoff number when investigating: confirmed sending does not mean the red zone has received it. If the result is unknown, reconnect and check the local status. The red zone shows what it accepted and which projects are still awaiting delivery. Separately, in the yellow-zone IR details, a developer on that project or an administrator can manually append the IR’s confirmed document as a CloudDragon comment without replacing existing comments.",
  },
  {
    title: "红区讨论方案",
    titleEn: "Develop the solution in the red zone",
    description:
      "正式需求正文落地后，从「讨论方案」结合代码拆分 SR（从需求拆出的方案条目），在右侧查阅设计和测试方案。缺少正式正文或新版待落地时，可查阅已有文档和讨论，不能继续编写。项目开发或测试可发起独立方案评审，意见回到讨论。",
    descriptionEn:
      "Once confirmed requirements have arrived, discuss the solution, split the IR into SRs, and read their designs and test plans on the right. While confirmed text is missing or awaiting delivery, existing documents and discussions are read-only. Project developers and testers can request an independent solution review.",
  },
  {
    title: "在本区核对并定版",
    titleEn: "Check and confirm the version",
    description:
      "本项目开发、测试或管理员在右侧点击「检查定版条件」：黄区核对需求正文，红区核对需求依据和各 SR 材料。红区收到新版时不会改写方案；开发须明确核对最新需求依据，阅读不等于核对。检查后如果依据又变了，先核对新依据，再重新检查。定版记录工号、时间和当时采用的需求依据；旧版仍可查阅。项目总览的「曾定版」统计至少确认过一次的需求，同一需求只算一次，即使当前是草稿。",
    descriptionEn:
      "Project developers, testers, and administrators use “Check version for confirmation” in the right pane. The yellow zone checks the requirements document; the red zone checks the requirements basis and the materials for each SR. New requirements do not rewrite the solution. A developer must explicitly acknowledge the new basis; reading it is not acknowledgement. If the basis changes after a check, acknowledge the new basis and run the check again. Confirmation records who signed, when, and which requirements were used; the historical version remains readable. The overview’s “Ever confirmed” counts each IR once when any version has been confirmed, even if the latest version is still a draft.",
  },
];

export function AIReqWorkflowHelp({
  open,
  onOpenChange,
  returnFocusRef,
}: {
  open: boolean;
  onOpenChange(open: boolean): void;
  returnFocusRef?: RefObject<HTMLButtonElement | null>;
}) {
  const { locale } = useZCodeIntl();
  const zh = locale === "zh-CN";
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        onCloseAutoFocus={(event) => {
          // 顶栏和设置页共用帮助弹窗，关闭时焦点回到本次打开它的按钮。
          const target = returnFocusRef?.current;
          if (target?.isConnected) {
            event.preventDefault();
            if (!target.closest("[hidden], [inert]")) target.focus();
          }
        }}
        className="max-h-[85dvh] max-w-2xl grid-rows-[auto_minmax(0,1fr)_auto] gap-0 overflow-hidden p-0"
        data-testid="aireq-workflow-help"
      >
        <DialogHeader className="px-6 pt-6 pb-4 pr-14">
          <DialogTitle>{zh ? "业务流程帮助" : "Workflow help"}</DialogTitle>
          <DialogDescription>
            {zh
              ? "在需求共创讨论需求、完善方案和查阅文档。"
              : "Discuss requirements, develop solutions, and read documents in Co-creation."}
          </DialogDescription>
        </DialogHeader>
        <div
          className="min-h-0 overflow-y-auto px-6 pb-5 focus-visible:ring-2 focus-visible:ring-input-border-focused focus-visible:ring-inset"
          tabIndex={0}
          aria-label={zh ? "完整业务流程" : "Complete workflow"}
        >
          <ol className="space-y-3">
            {steps.map((step) => (
              <li key={step.title} className="space-y-1">
                <h3 className="text-ui-base font-medium">{zh ? step.title : step.titleEn}</h3>
                <p className="text-ui-base leading-6 text-foreground">
                  {zh ? step.description : step.descriptionEn}
                </p>
              </li>
            ))}
          </ol>
        </div>
        <DialogFooter className="border-t border-border px-6 py-3">
          <DialogClose asChild>
            <Button>{zh ? "我知道了" : "Got it"}</Button>
          </DialogClose>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
