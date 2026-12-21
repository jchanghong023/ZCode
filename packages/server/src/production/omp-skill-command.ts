import type { SkillSummary } from "@zcode/shared";
import type { OmpEvent } from "./omp-native-events.js";

type ImageInput = { type: "image"; mimeType: string; data: string };

export interface OmpInput {
  prompt: string;
  images?: ImageInput[];
  skillName?: string;
  skillContext?: string;
  webSkillInputId?: string;
}

type OmpSkill = {
  name: string;
  description: string;
  filePath: string;
  baseDir: string;
  source: string;
  pluginRoot?: string;
};
type SkillPromptOptions = {
  streamingBehavior: "steer" | "followUp";
  queueChipText: string;
};
type SkillPromptMessage = {
  customType: "skill-prompt";
  content: string | ({ type: "text"; text: string } | ImageInput)[];
  display: true;
  details: Record<string, unknown>;
  attribution: "user";
};
type OmpQueuedMessage = { role: string; customType?: string; attribution?: string };
type OnPromptQueued = (messages: readonly OmpQueuedMessage[]) => void;

export interface OmpInputSession {
  readonly skills: readonly OmpSkill[];
  readonly isStreaming?: boolean;
  readonly skillsSettings?: { enableSkillCommands: boolean };
  prompt(text: string, options: { images?: ImageInput[]; throwOnDrop: boolean }): Promise<boolean>;
  steer(
    text: string,
    images: ImageInput[] | undefined,
    options: { onPromptQueued: OnPromptQueued; isStillCurrent: () => boolean; reportAdmission: true },
  ): Promise<boolean>;
  buildUserSkillPrompt(
    skill: OmpSkill,
    input: { args: string; prompt?: string },
  ): Promise<{
    message: string;
    details: unknown;
  }>;
  promptCustomMessage(
    message: SkillPromptMessage,
    options: {
      streamingBehavior?: SkillPromptOptions["streamingBehavior"];
      queueChipText: string;
      queueOnly?: boolean;
      isStillCurrent?: () => boolean;
      onPromptQueued?: OnPromptQueued;
    },
  ): Promise<boolean>;
}

export interface OmpSkillSdk {
  buildSkillCommandPrompt(
    context: {
      skillCommands: Map<string, OmpSkill>;
      session: Pick<OmpInputSession, "buildUserSkillPrompt">;
    },
    text: string,
    streamingBehavior: "steer" | "followUp",
    images?: ImageInput[],
    skillContext?: string,
  ): Promise<{ message: SkillPromptMessage; options: SkillPromptOptions } | undefined>;
}

function ompSkillCommands(session: OmpInputSession): readonly OmpSkill[] {
  return session.skillsSettings?.enableSkillCommands === true ? session.skills : [];
}

export function ompSkillSummaries(session: OmpInputSession): SkillSummary[] {
  return ompSkillCommands(session).map((skill) => ({
    id: skill.name,
    name: skill.name,
    description: skill.description,
    path: skill.filePath,
    body: "",
    enabled: true,
    scope: skill.pluginRoot
      ? "plugin"
      : skill.source === "project" || skill.source === "workspace"
        ? "workspace"
        : "user",
  }));
}

async function submitOmpSkillCommand(
  sdk: OmpSkillSdk,
  session: OmpInputSession,
  name: string,
  input: OmpInput,
  assertCurrent: () => void,
  isStillCurrent: () => boolean,
  onPromptQueued?: OnPromptQueued,
): Promise<void> {
  // Admission used the Web catalogue; invocation must use the actual session's skill.
  const skill = ompSkillCommands(session).find((entry) => entry.name === name);
  const built =
    skill &&
    (await sdk.buildSkillCommandPrompt(
      { skillCommands: new Map([[`skill:${name}`, skill]]), session },
      input.prompt,
      "steer",
      input.images,
      input.skillContext,
    ));
  assertCurrent();
  if (!built) {
    throw Object.assign(new Error("此 OMP 会话未启用该技能。"), { publicMessage: true });
  }
  if (input.webSkillInputId !== undefined) {
    // SDK 将 Skill 写成新的 custom_message 条目，不保留原始消息对象的身份。
    built.message.details = {
      ...built.message.details,
      webSkillInputId: input.webSkillInputId,
    };
  }
  const accepted = await session.promptCustomMessage(
    built.message,
    // A foreground send must start now or fail; only a steer may enter the native queue.
    onPromptQueued
      ? { ...built.options, queueOnly: true, isStillCurrent, onPromptQueued }
      : { queueChipText: built.options.queueChipText, isStillCurrent },
  );
  if (!accepted) {
    throw Object.assign(new Error("OMP 未交付技能命令。"), { publicMessage: true });
  }
}

export class OmpInputDispatch {
  readonly delivered = new WeakMap<object, (message: NonNullable<OmpEvent["message"]>) => void>();
  #foregroundSkill?: {
    delivered: boolean;
    onDelivered?: (message: NonNullable<OmpEvent["message"]>) => void;
  };

  constructor(
    private readonly sdk: OmpSkillSdk,
    private readonly session: OmpInputSession,
    private readonly signal: AbortSignal,
  ) {}

  async prompt(
    input: OmpInput,
    onSkillDelivered?: (message: NonNullable<OmpEvent["message"]>) => void,
  ): Promise<void> {
    if (input.skillName === undefined) {
      await this.session.prompt(input.prompt, {
        throwOnDrop: true,
        ...(input.images?.length ? { images: input.images } : {}),
      });
      return;
    }
    const foreground = { delivered: false, onDelivered: onSkillDelivered };
    this.#foregroundSkill = foreground;
    try {
      await submitOmpSkillCommand(
        this.sdk,
        this.session,
        input.skillName,
        input,
        () => this.signal.throwIfAborted(),
        () => !this.signal.aborted,
      );
      if (!foreground.delivered) throw new Error("OMP 未交付技能命令。");
    } finally {
      this.#foregroundSkill = undefined;
    }
  }

  async steer(
    input: OmpInput,
    isCurrent: () => boolean,
    onDelivered: (message: NonNullable<OmpEvent["message"]>) => void,
  ): Promise<void> {
    const onPromptQueued: OnPromptQueued = (messages) => {
      for (let index = messages.length - 1; index >= 0; index--) {
        const message = messages[index]!;
        if (message.role !== "user" && !isOmpUserSkillMessage(message)) continue;
        this.delivered.set(message, onDelivered);
        break;
      }
    };
    if (input.skillName === undefined) {
      // SDK 准备附件时可能跨过停止或回合切换；在 SDK 实际入队前再次校验，不能在清队后落入旧回合。
      const admitted = await this.session.steer(input.prompt, input.images, {
        onPromptQueued,
        isStillCurrent: () => !this.signal.aborted && isCurrent() && this.session.isStreaming === true,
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
      () => !this.signal.aborted && isCurrent() && this.session.isStreaming === true,
      onPromptQueued,
    );
  }

  observeSkillDelivery({ type, message }: OmpEvent): boolean {
    if (type !== "message_start" || !message || !isOmpUserSkillMessage(message)) return false;
    const foreground = this.#foregroundSkill;
    if (foreground && !foreground.delivered && !this.delivered.has(message)) {
      foreground.delivered = true;
      foreground.onDelivered?.(message);
    }
    return true;
  }
}

export function isOmpUserSkillMessage(message: OmpQueuedMessage): boolean {
  return (
    message.role === "custom" &&
    message.customType === "skill-prompt" &&
    message.attribution === "user"
  );
}

// 普通用户消息保留对象身份；Skill 由 SDK 重建，实时绑定和历史回读必须使用同一标识。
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

export function webSkillInputId(details: unknown): string | undefined {
  if (typeof details !== "object" || details === null || !("webSkillInputId" in details)) return;
  return typeof details.webSkillInputId === "string" ? details.webSkillInputId : undefined;
}

export function ompSkillDraft(
  details: { prompt?: string; name?: string; args?: string } | undefined,
): string | undefined {
  // Older native records have only a name and arguments; never fall back to model content.
  if (typeof details?.prompt === "string") return details.prompt;
  if (typeof details?.name !== "string" || !details.name) return;
  const args = typeof details.args === "string" && details.args;
  return args ? `/skill:${details.name} ${args}` : `/skill:${details.name}`;
}
