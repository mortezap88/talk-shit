import type { ChatMemory, ChatMessage } from '../types/talk';

export interface DeleteChatMessageResult {
  messages: ChatMessage[];
  memory: ChatMemory;
  memoryChanged: boolean;
  deleted: boolean;
}

/**
 * Removes a single message from a chat while keeping memory.compactedCount
 * synchronized if the removed message lived inside the already-compacted prefix.
 */
export function removeChatMessageWithMemory(
  messages: ChatMessage[],
  memory: ChatMemory,
  messageId: string,
  now = Date.now()
): DeleteChatMessageResult {
  const idx = messages.findIndex((m) => m.id === messageId);
  if (idx === -1) {
    return {
      messages,
      memory,
      memoryChanged: false,
      deleted: false,
    };
  }

  const nextMessages = [...messages.slice(0, idx), ...messages.slice(idx + 1)];
  const safeCompacted = Math.max(0, Math.min(memory.compactedCount, messages.length));
  if (idx < safeCompacted) {
    const nextCompactedCount = Math.max(0, safeCompacted - 1);
    return {
      messages: nextMessages,
      memory: {
        ...memory,
        compactedCount: nextCompactedCount,
        updatedAt: now,
      },
      memoryChanged: nextCompactedCount !== memory.compactedCount,
      deleted: true,
    };
  }

  return {
    messages: nextMessages,
    memory,
    memoryChanged: false,
    deleted: true,
  };
}

/**
 * Removes an attachment from a message. If the message has no remaining text
 * and no other attachments, deletes the whole message instead.
 */
export function removeChatMessageAttachmentWithMemory(
  messages: ChatMessage[],
  memory: ChatMemory,
  messageId: string,
  attachmentId: string,
  now = Date.now()
): DeleteChatMessageResult {
  const idx = messages.findIndex((m) => m.id === messageId);
  if (idx === -1) {
    return {
      messages,
      memory,
      memoryChanged: false,
      deleted: false,
    };
  }

  const target = messages[idx];
  const existingAttachments = target.attachments || [];
  const nextAttachments = existingAttachments.filter((a) => a.id !== attachmentId);
  if (nextAttachments.length === existingAttachments.length) {
    return {
      messages,
      memory,
      memoryChanged: false,
      deleted: false,
    };
  }

  if (!target.content.trim() && nextAttachments.length === 0) {
    return removeChatMessageWithMemory(messages, memory, messageId, now);
  }

  const nextMsg: ChatMessage = {
    ...target,
    attachments: nextAttachments.length > 0 ? nextAttachments : undefined,
  };
  const nextMessages = [
    ...messages.slice(0, idx),
    nextMsg,
    ...messages.slice(idx + 1),
  ];

  return {
    messages: nextMessages,
    memory,
    memoryChanged: false,
    deleted: true,
  };
}

/**
 * Positions a floating context-menu popup right next to the pointer coordinates
 * while clamping cleanly inside the visible viewport.
 */
export function clampContextMenuPosition(
  clientX: number,
  clientY: number,
  menuWidth: number,
  menuHeight: number,
  viewportWidth: number,
  viewportHeight: number,
  margin = 8,
  cursorOffset = 6
): { left: number; top: number } {
  const maxLeft = Math.max(margin, viewportWidth - menuWidth - margin);
  const maxTop = Math.max(margin, viewportHeight - menuHeight - margin);
  const rawLeft =
    clientX + cursorOffset + menuWidth + margin <= viewportWidth
      ? clientX + cursorOffset
      : clientX - menuWidth - cursorOffset;
  const rawTop =
    clientY + cursorOffset + menuHeight + margin <= viewportHeight
      ? clientY + cursorOffset
      : clientY - menuHeight - cursorOffset;

  return {
    left: Math.min(maxLeft, Math.max(margin, Math.round(rawLeft))),
    top: Math.min(maxTop, Math.max(margin, Math.round(rawTop))),
  };
}
