import type { VerseContext } from '@/lib/bible-fetch';
import type { StructuredChatResponse } from '@/lib/verse-response';

export type ChatRole = 'user' | 'assistant';

export type ChatMessageMetadata = {
  modelUsed?: string;
  fallbackUsed?: boolean;
  finalFallback?: boolean;
  phase?: string;
  verses?: VerseContext[];
  metadata?: { translation?: string; response?: StructuredChatResponse };
  response?: StructuredChatResponse;
};

export type ChatMessage = {
  id: string;
  role: ChatRole;
  parts: Array<{ type: 'text'; text: string }>;
  metadata?: ChatMessageMetadata;
};

export function messageText(message: ChatMessage): string {
  return message.parts.map((part) => part.type === 'text' ? part.text : '').join('');
}
