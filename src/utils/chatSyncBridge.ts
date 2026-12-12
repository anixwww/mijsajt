import type { GlobalChatMessage } from '../types.ts';

export const CHAT_MESSAGES_SYNCED_EVENT = 'dankiv:chat-messages-synced';

let activeChatWsCount = 0;

export function registerActiveChatWs(): () => void {
  activeChatWsCount += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    activeChatWsCount = Math.max(0, activeChatWsCount - 1);
  };
}

export function isChatWsActive(): boolean {
  return activeChatWsCount > 0;
}

export function emitChatMessagesSynced(messages: GlobalChatMessage[]): void {
  if (typeof window === 'undefined' || !Array.isArray(messages) || messages.length === 0) {
    return;
  }
  window.dispatchEvent(
    new CustomEvent<{ messages: GlobalChatMessage[] }>(CHAT_MESSAGES_SYNCED_EVENT, {
      detail: { messages },
    })
  );
}
