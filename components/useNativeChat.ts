import { useCallback, useEffect, useRef, useState } from 'react';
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
  return messages.map((message) => (message.id === id ? update(message) : message));
}

function clearMessagePhase(message: ChatMessage): ChatMessage {
  if (!message.metadata?.phase) return message;
  return {
    ...message,
    metadata: { ...message.metadata, phase: undefined },
  };
}

function hasAssistantContent(message: ChatMessage): boolean {
  if (messageText(message).trim()) return true;
  return Boolean(
    message.metadata?.response?.sections.length ||
    message.metadata?.verses?.some((verse) => verse?.reference && verse?.text)
  );
}

const FRAME_SEP_RE = /\r?\n\r?\n/g;
const LINE_SPLIT_RE = /\r?\n/;

export function useNativeChat() {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [status, setStatus] = useState<ChatStatus>('ready');
  const [error, setError] = useState<Error | null>(null);
  const [rateLimitWarning, setRateLimitWarning] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const streamGenerationRef = useRef(0);
  const isActiveRef = useRef(false);
  const messagesRef = useRef<ChatMessage[]>(messages);

  useEffect(() => {
    messagesRef.current = messages;
  }, [messages]);

  useEffect(() => {
    return () => {
      streamGenerationRef.current += 1;
      isActiveRef.current = false;
      abortRef.current?.abort();
    };
  }, []);

  const stream = useCallback(async (history: ChatMessage[], translation: string, assistant: ChatMessage) => {
    const controller = new AbortController();
    const generation = ++streamGenerationRef.current;
    isActiveRef.current = true;
    abortRef.current?.abort();
    abortRef.current = controller;
    setError(null);
    setRateLimitWarning(null);
    setStatus('submitted');

    let pendingDelta = '';
    let rafId: number | null = null;
    const assistantId = { current: assistant.id };

    const flushPendingDelta = () => {
      if (rafId !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
      if (!pendingDelta || streamGenerationRef.current !== generation) return;
      const chunk = pendingDelta;
      pendingDelta = '';
      setMessages((current) => updateAssistant(current, assistantId.current, (message) => ({
        ...message,
        parts: [{ type: 'text', text: messageText(message) + chunk }],
      })));
      setStatus('streaming');
    };

    const scheduleDeltaFlush = (delta: string) => {
      pendingDelta += delta;
      if (typeof requestAnimationFrame !== 'function') {
        flushPendingDelta();
        return;
      }
      if (rafId === null) {
        rafId = requestAnimationFrame(() => {
          rafId = null;
          flushPendingDelta();
        });
      }
    };

    const consumeFrame = (frame: string): string | null => {
      const data = frame
        .split(LINE_SPLIT_RE)
        .filter((line) => line.startsWith('data:'))
        .map((line) => line.slice(5).replace(/^ /, ''))
        .join('\n');
      if (!data || data === '[DONE]') return null;

      let part: Record<string, unknown>;
      try {
        part = JSON.parse(data) as Record<string, unknown>;
      } catch {
        return null;
      }

      const type = part.type;
      const metadata = (part.messageMetadata ?? part.metadata) as ChatMessageMetadata | undefined;
      if (type === 'start') {
        flushPendingDelta();
        const previousId = assistantId.current;
        const serverId = typeof part.messageId === 'string' ? part.messageId : assistantId.current;
        assistantId.current = serverId;
        setMessages((current) => updateAssistant(current, previousId, (message) => ({
          ...message,
          id: serverId,
          metadata: { ...message.metadata, ...metadata },
        })));
        setStatus('streaming');
      } else if (type === 'text-delta' && typeof part.delta === 'string') {
        scheduleDeltaFlush(part.delta);
      } else if (type === 'finish') {
        flushPendingDelta();
        setMessages((current) => updateAssistant(current, assistantId.current, (message) => ({
          ...message,
          metadata: { ...message.metadata, ...metadata, phase: undefined },
        })));
      } else if (type === 'error') {
        flushPendingDelta();
        return typeof part.errorText === 'string' ? part.errorText : 'The response stream failed.';
      }
      return null;
    };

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
      if (streamGenerationRef.current !== generation) return;
      setRateLimitWarning(response.headers.get('x-rate-limit-warning'));
      if (!response.ok) {
        const body = await response.json().catch(() => null);
        throw new Error(extractError(body));
      }
      if (!response.body) throw new Error('The response stream was empty.');

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let streamError: string | null = null;

      while (true) {
        const { value, done } = await reader.read();
        if (streamGenerationRef.current !== generation) {
          await reader.cancel().catch(() => {});
          return;
        }
        buffer += decoder.decode(value, { stream: !done });

        FRAME_SEP_RE.lastIndex = 0;
        let lastOffset = 0;
        let sepMatch: RegExpExecArray | null;
        while ((sepMatch = FRAME_SEP_RE.exec(buffer)) !== null) {
          const frame = buffer.slice(lastOffset, sepMatch.index);
          lastOffset = sepMatch.index + sepMatch[0].length;
          streamError = consumeFrame(frame);
          if (streamError) break;
        }
        if (lastOffset > 0) {
          buffer = buffer.slice(lastOffset);
        }
        if (streamError) {
          await reader.cancel().catch(() => {});
          break;
        }
        if (done) break;
      }

      if (!streamError && buffer.trim()) {
        streamError = consumeFrame(buffer);
      }
      flushPendingDelta();
      if (streamError) throw new Error(streamError);
      if (streamGenerationRef.current === generation) {
        setMessages((current) => updateAssistant(current, assistantId.current, clearMessagePhase));
        setStatus('ready');
      }
    } catch (cause) {
      flushPendingDelta();
      if (streamGenerationRef.current !== generation) {
        return;
      }
      setMessages((current) => {
        const last = current[current.length - 1];
        if (last?.role !== 'assistant') return current;
        if (!hasAssistantContent(last)) return current.slice(0, -1);
        const cleared = clearMessagePhase(last);
        return cleared === last ? current : [...current.slice(0, -1), cleared];
      });
      if (cause instanceof Error && cause.name === 'AbortError') {
        setStatus('ready');
        return;
      }
      const nextError = cause instanceof Error ? cause : new Error('An error occurred. Please try again.');
      setError(nextError);
      setStatus('error');
    } finally {
      if (rafId !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(rafId);
      }
      if (abortRef.current === controller) {
        abortRef.current = null;
      }
      if (streamGenerationRef.current === generation) {
        isActiveRef.current = false;
      }
    }
  }, []);

  const sendMessage = useCallback(async (text: string, translation: string) => {
    const content = text.trim();
    if (!content || isActiveRef.current) return;
    const user = makeMessage('user', content);
    const assistant = makeMessage('assistant', '');
    const history = [...messagesRef.current, user];
    const nextMessages = [...history, assistant];
    messagesRef.current = nextMessages;
    setMessages(nextMessages);
    await stream(history, translation, assistant);
  }, [stream]);

  const regenerate = useCallback(async (translation: string) => {
    if (isActiveRef.current) return;
    const current = messagesRef.current;
    let lastUserIndex = -1;
    for (let index = current.length - 1; index >= 0; index -= 1) {
      if (current[index].role === 'user') { lastUserIndex = index; break; }
    }
    if (lastUserIndex < 0) return;
    const history = current.slice(0, lastUserIndex + 1);
    const assistant = makeMessage('assistant', '');
    const nextMessages = [...history, assistant];
    messagesRef.current = nextMessages;
    setMessages(nextMessages);
    await stream(history, translation, assistant);
  }, [stream]);

  const stop = useCallback(() => {
    isActiveRef.current = false;
    abortRef.current?.abort();
  }, []);

  const clear = useCallback(() => {
    streamGenerationRef.current += 1;
    isActiveRef.current = false;
    abortRef.current?.abort();
    messagesRef.current = [];
    setMessages([]);
    setError(null);
    setRateLimitWarning(null);
    setStatus('ready');
  }, []);

  return { messages, status, error, rateLimitWarning, sendMessage, regenerate, stop, clear };
}
