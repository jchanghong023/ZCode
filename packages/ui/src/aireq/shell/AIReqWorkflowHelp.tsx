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
      "黄区定时把全部项目的 IR 和已定版需求正文单向交接给红区；未定版的需求只交接目录，草稿不进入交接。任一项目的开发或管理员也可在「项目交接」菜单中确认「同步全部项目到红区」。在 IR 详情中，本项目开发或管理员可把已定版文档作为评论追加到云龙对应需求，不覆盖原评论。",
    descriptionEn:
      "The yellow zone periodically hands all projects’ IRs and confirmed requirement text to the red zone; unconfirmed requirements are handed over as directory entries only, never as drafts. A developer or administrator of any project can also confirm “Sync all projects to the red zone” from the Project handoff menu. In IR details, a developer or administrator of that project can append a confirmed document as a comment to the matching CloudDragon requirement without replacing existing comments.",
  },
  {
    title: "红区讨论方案",
    titleEn: "Develop the solution in the red zone",
    description:
      "从「讨论方案」结合代码拆分 SR（从需求拆出的方案条目），在右侧查阅设计和测试方案。项目开发或测试可发起独立方案评审，意见回到讨论。",
    descriptionEn:
      "Discuss the solution, split the IR into SRs (items to cover in the solution), and read their designs and test plans on the right. Project developers and testers can request an independent solution review.",
  },
  {
    title: "在本区核对并定版",
    titleEn: "Check and confirm the version",
    description:
      "开发或测试在右侧检查定版条件。黄区核对需求正文，红区核对需求依据和各 SR 材料。确认后记录工号和时间；后续修改开启下一版，旧版保留为历史定版。项目总览的「曾定版」按需求统计至少确认过一次的版本，同一需求只算一次，即使当前是草稿。",
    descriptionEn:
      "Developers and testers check the documents on the right. The yellow zone confirms requirements and the red zone confirms their basis and SR deliverables. Confirmation records who signed and when. Later edits start a new version and the old one remains a confirmed snapshot. The overview’s “Ever confirmed” counts each IR once when any version has been confirmed, even if the latest version is still a draft.",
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
          if (returnFocusRef?.current?.isConnected) {
            event.preventDefault();
            returnFocusRef.current.focus();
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
