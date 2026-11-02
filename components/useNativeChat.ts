import { useCallback, useRef, useState } from 'react';
import { messageText, type ChatMessage, type ChatMessageMetadata } from './chat-types';

type ChatStatus = 'ready' | 'submitted' | 'streaming' | 'error';

function makeMessage(role: ChatMessage['role'], text: string): ChatMessage {
  return {
    id: `${role}-${crypto.randomUUID()}`,
    role,
    parts: [{ type: 'text', text }],
  };
}

function extractError(value: unknown): string {
  if (typeof value === 'object' && value !== null && 'error' in value) {
    const error = (value as { error?: unknown }).error;
    if (typeof error === 'string') return error;
    if (typeof error === 'object' && error !== null && 'message' in error) {
      return String((error as { message: unknown }).message);
    }
  }
  return 'An error occurred. Please try again.';
}

function updateAssistant(
  messages: ChatMessage[],
  id: string,
  update: (message: ChatMessage) => ChatMessage,
): ChatMessage[] {
  return messages.map((message) => message.id === id ? update(message) : message);
}

function hasAssistantContent(message: ChatMessage): boolean {
  if (messageText(message).trim()) return true;
  return Boolean(
    message.metadata?.response?.sections.length ||
    message.metadata?.metadata?.response?.sections.length ||
    message.metadata?.verses?.some((verse) => verse?.reference && verse?.text)
  );
}

export function useNativeChat() {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [status, setStatus] = useState<ChatStatus>('ready');
  const [error, setError] = useState<Error | null>(null);
  const [rateLimitWarning, setRateLimitWarning] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const messagesRef = useRef(messages);
  messagesRef.current = messages;

  const publish = useCallback((next: ChatMessage[] | ((current: ChatMessage[]) => ChatMessage[])) => {
    setMessages((current) => {
      const value = typeof next === 'function' ? next(current) : next;
      messagesRef.current = value;
      return value;
    });
  }, []);

  const consumeFrame = useCallback((frame: string, assistantId: { current: string }, fail: (message: string) => void) => {
    const data = frame
      .split(/\r?\n/)
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).replace(/^ /, ''))
      .join('\n');
    if (!data || data === '[DONE]') return;

    let part: Record<string, unknown>;
    try {
      part = JSON.parse(data) as Record<string, unknown>;
    } catch {
      return;
    }

    const type = part.type;
    const metadata = (part.messageMetadata ?? part.metadata) as ChatMessageMetadata | undefined;
    if (type === 'start') {
      const previousId = assistantId.current;
      const serverId = typeof part.messageId === 'string' ? part.messageId : assistantId.current;
      assistantId.current = serverId;
      publish((current) => updateAssistant(current, previousId, (message) => ({
        ...message,
        id: serverId,
        metadata: { ...message.metadata, ...metadata },
      })));
      setStatus('streaming');
    } else if (type === 'text-delta' && typeof part.delta === 'string') {
      publish((current) => updateAssistant(current, assistantId.current, (message) => {
        const text = messageText(message) + (part.delta as string);
        return { ...message, parts: [{ type: 'text', text }] };
      }));
      setStatus('streaming');
    } else if (type === 'finish') {
      if (metadata) {
        publish((current) => updateAssistant(current, assistantId.current, (message) => ({
          ...message,
          metadata: { ...message.metadata, ...metadata },
        })));
      }
    } else if (type === 'error') {
      fail(typeof part.errorText === 'string' ? part.errorText : 'The response stream failed.');
    }
  }, [publish]);

  const stream = useCallback(async (history: ChatMessage[], translation: string, assistant: ChatMessage) => {
    const controller = new AbortController();
    abortRef.current?.abort();
    abortRef.current = controller;
    setError(null);
    setRateLimitWarning(null);
    setStatus('submitted');

    try {
      const response = await fetch('/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          translation,
          messages: history.map((message) => ({
            role: message.role,
            parts: [{ type: 'text', text: messageText(message) }],
          })),
        }),
        signal: controller.signal,
      });
      setRateLimitWarning(response.headers.get('x-rate-limit-warning'));
      if (!response.ok) {
        const body = await response.json().catch(() => null);
        throw new Error(extractError(body));
      }
      if (!response.body) throw new Error('The response stream was empty.');

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      const assistantId = { current: assistant.id };
      let buffer = '';
      let streamError: string | null = null;
      const fail = (message: string) => { streamError = message; };

      while (true) {
        const { value, done } = await reader.read();
        buffer += decoder.decode(value, { stream: !done });
        let boundary = buffer.search(/\r?\n\r?\n/);
        while (boundary !== -1) {
          const frame = buffer.slice(0, boundary);
          const separator = buffer.slice(boundary).match(/^\r?\n\r?\n/)?.[0] || '\n\n';
          buffer = buffer.slice(boundary + separator.length);
          consumeFrame(frame, assistantId, fail);
          boundary = buffer.search(/\r?\n\r?\n/);
        }
        if (done) break;
      }
      if (buffer.trim()) consumeFrame(buffer, assistantId, fail);
      if (streamError) throw new Error(streamError);
      setStatus('ready');
    } catch (cause) {
      if (cause instanceof Error && cause.name === 'AbortError') {
        publish((current) => {
          const last = current[current.length - 1];
          return last?.role === 'assistant' && !hasAssistantContent(last)
            ? current.slice(0, -1)
            : current;
        });
        setStatus('ready');
        return;
      }
      const nextError = cause instanceof Error ? cause : new Error('An error occurred. Please try again.');
      setError(nextError);
      setStatus('error');
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
    }
  }, [consumeFrame, publish]);

  const sendMessage = useCallback(async (text: string, translation: string) => {
    const content = text.trim();
    if (!content || status === 'submitted' || status === 'streaming') return;
    const user = makeMessage('user', content);
    const assistant = makeMessage('assistant', '');
    const history = [...messagesRef.current, user];
    publish([...history, assistant]);
    await stream(history, translation, assistant);
  }, [publish, status, stream]);

  const regenerate = useCallback(async (translation: string) => {
    const current = messagesRef.current;
    let lastUserIndex = -1;
    for (let index = current.length - 1; index >= 0; index -= 1) {
      if (current[index].role === 'user') { lastUserIndex = index; break; }
    }
    if (lastUserIndex < 0 || status === 'submitted' || status === 'streaming') return;
    const history = current.slice(0, lastUserIndex + 1);
    const assistant = makeMessage('assistant', '');
    publish([...history, assistant]);
    await stream(history, translation, assistant);
  }, [publish, status, stream]);

  const stop = useCallback(() => {
    abortRef.current?.abort();
  }, []);

  const clear = useCallback(() => {
    abortRef.current?.abort();
    publish([]);
    setError(null);
    setRateLimitWarning(null);
    setStatus('ready');
  }, [publish]);

  return { messages, status, error, rateLimitWarning, sendMessage, regenerate, stop, clear };
}
