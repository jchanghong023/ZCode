import type { UserInputRow } from "@zcode/shared/zcode-protocol-v4";

/** 合批是执行边界，不能把多人消息展示成一个人的正文。 */
export function expandTopicInputMessages(row: UserInputRow): UserInputRow[] {
  const source = row.botGroupSource;
  if (!source?.messages?.length) return [row];
  const claimed = new Set(source.messages.flatMap((message) => message.attachmentIndexes));
  const shared = row.attachments?.filter((_, index) => !claimed.has(index)) ?? [];
  return source.messages.map((message, index) => ({
    ...row,
    // Bugfix：展开后 attachments 只保留本条发送者的子集，下标被重排；
    // 若继续携带原行 entityId，读取附件会用子集下标去核对原行 attachments[attachmentIndex]（非首位发送者必失败）。
    // 去掉 entityId 后退回按 ref 匹配，服务端仍能在原行里找到该附件。
    entityId: undefined,
    text: message.text,
    conversationQuotes: message.conversationQuotes ?? [],
    attachments: [
      ...(row.attachments?.filter((_, attachmentIndex) =>
        message.attachmentIndexes.includes(attachmentIndex),
      ) ?? []),
      ...(index === 0 ? shared : []),
    ],
    botGroupSource: {
      ...source,
      messages: undefined,
      topicContext: undefined,
      topicHistory: undefined,
      messageId: message.messageId,
      contentParts: message.contentParts,
      senderId: message.senderId,
      senderName: message.senderName,
    },
  }));
}
