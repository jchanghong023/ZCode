import type { OmpEvent } from "./omp-native-events.js";
import { turnFailure } from "./omp-runtime-observations.js";
import type { OmpSessionManager } from "./omp-sdk.js";
import {
  isOmpUserSkillMessage,
  submitOmpSkillCommand,
  type OmpInput,
  type OmpInputSession,
  type OmpSkillSdk,
  type OnPromptQueued,
} from "./omp-skill-command.js";
import type { OmpTurn } from "./omp-turn.js";

type Message = NonNullable<OmpEvent["message"]>;
type Stored = NonNullable<OmpTurn["onUserMessageStored"]>;
type Delivery = { onDelivered?: (message: Message) => void; onStored?: Stored };

export function webSkillInputId(details: unknown): string | undefined {
  if (typeof details !== "object" || details === null || !("webSkillInputId" in details)) return;
  return typeof details.webSkillInputId === "string" ? details.webSkillInputId : undefined;
}

// SDK 保留普通消息对象，但会重建 Skill；只有 Web 标识能跨越 custom_message 写入。
export function journalInputIdentity<T extends { role?: string }>(entry: {
  type: string;
  message?: T;
  customType?: string;
  attribution?: string;
  details?: unknown;
}): T | string | undefined {
  if (entry.type === "message" && entry.message?.role === "user") return entry.message;
  if (
    entry.type === "custom_message" &&
    entry.customType === "skill-prompt" &&
    entry.attribution === "user"
  )
    return webSkillInputId(entry.details);
}

/** 每个前台回合独立持有：SDK 入队 → message_start 交付 → 同一日志 flush 后绑定。 */
export class OmpInputDispatch {
  #foreground?: Delivery & { skill: boolean; skillId?: string };
  #queued?: Map<object | string, Delivery | undefined>;
  #stored?: Map<object | string, Stored>;

  constructor(
    private readonly sdk: OmpSkillSdk,
    private readonly session: OmpInputSession,
    private readonly signal: AbortSignal,
  ) {}

  async prompt(
    input: OmpInput,
    onDelivered?: (message: Message) => void,
    onStored?: Stored,
  ): Promise<void> {
    this.#foreground = {
      skill: input.skillName !== undefined,
      skillId: input.webSkillInputId,
      onDelivered,
      onStored,
    };
    try {
      if (input.skillName === undefined) {
        await this.session.prompt(input.prompt, {
          throwOnDrop: true,
          ...(input.images?.length ? { images: input.images } : {}),
        });
        // SDK 准备阶段可能被停止，prompt 返回不代表用户消息已经进入模型回合。
        if (this.#foreground && onDelivered) throw new Error("OMP 未交付用户消息。");
        return;
      }
      await submitOmpSkillCommand(
        this.sdk,
        this.session,
        input.skillName,
        input,
        () => this.signal.throwIfAborted(),
        () => !this.signal.aborted,
      );
      if (this.#foreground) throw new Error("OMP 未交付技能命令。");
    } finally {
      this.#foreground = undefined;
    }
  }

  async steer(
    input: OmpInput,
    isCurrent: () => boolean,
    onDelivered: (message: Message) => void,
    onStored?: Stored,
  ): Promise<void> {
    const onPromptQueued: OnPromptQueued = (messages) => {
      for (let index = messages.length - 1; index >= 0; index--) {
        const message = messages[index]!;
        if (message.role !== "user" && !isOmpUserSkillMessage(message)) continue;
        const identity = message.role === "user" ? message : input.webSkillInputId ?? message;
        (this.#queued ??= new Map()).set(identity, { onDelivered, onStored });
        break;
      }
    };
    const isStillCurrent = () => !this.signal.aborted && isCurrent() && this.session.isStreaming === true;
    if (input.skillName === undefined) {
      // SDK 准备附件时可能跨过停止或回合切换；在 SDK 实际入队前再次校验，不能在清队后落入旧回合。
      const admitted = await this.session.steer(input.prompt, input.images, {
        onPromptQueued,
        isStillCurrent,
        reportAdmission: true,
      });
      if (!admitted) throw new Error("OMP input was dropped before steering admission.");
      return;
    }
    await submitOmpSkillCommand(
      this.sdk,
      this.session,
      input.skillName,
      input,
      () => {
        this.signal.throwIfAborted();
        if (!isCurrent() || !this.session.isStreaming)
          throw new Error("OMP 会话已结束可引导状态。");
      },
      isStillCurrent,
      onPromptQueued,
    );
  }

  observe({ type, message }: OmpEvent): void {
    if (type !== "message_start" || !message) return;
    const skill = isOmpUserSkillMessage(message);
    if (!skill && message.role !== "user") return;
    const skillId = skill ? webSkillInputId(message.details) : undefined;
    const identity = skillId ?? message;
    const queued = this.#queued;
    let delivery = queued?.get(identity);
    if (delivery && queued) {
      // 前台输入尚未交付时，重复的引导事件也不能占用它的绑定。
      if (this.#foreground) queued.set(identity, undefined);
      else queued.delete(identity);
    } else {
      if (queued?.has(identity)) return;
      const foreground = this.#foreground;
      if (!foreground || foreground.skill !== skill || foreground.skillId !== skillId) return;
      this.#foreground = undefined;
      delivery = foreground;
    }
    // 停止只阻止新入队；已交付的输入先由原生会话接收，再登记它的附件绑定。
    delivery.onDelivered?.(message);
    if (delivery.onStored && (!skill || skillId))
      (this.#stored ??= new Map()).set(identity, delivery.onStored);
  }

  bindStored(
    turn: OmpTurn,
    operation: string,
    manager: OmpSessionManager,
    file: string | undefined,
    nativeId: string | undefined,
  ): Promise<void> | undefined {
    if (
      !this.#stored ||
      !file ||
      !nativeId ||
      manager.getSessionFile() !== file ||
      manager.getHeader()?.id !== nativeId
    )
      return;
    const inputs = this.#stored;
    this.#stored = undefined;
    return bindOmpStoredInputs(turn, operation, manager, nativeId, inputs);
  }
}

export async function bindOmpStoredInputs(
  turn: OmpTurn,
  operation: string,
  manager: OmpSessionManager,
  nativeId: string,
  inputs: Map<object | string, Stored>,
): Promise<void> {
  try {
    await manager.flush();
    for (const entry of manager.getBranchView()) {
      const identity = journalInputIdentity(entry);
      const bind = identity && inputs.get(identity);
      if (!identity || !bind) continue;
      bind(nativeId, entry.id);
      inputs.delete(identity);
      if (!inputs.size) break;
    }
  } catch (error) {
    // 无法确认条目时不恢复原始 Web 输入，也不阻塞原会话结束。
    turnFailure(turn, operation, "bind-persisted-input", error);
  }
}
