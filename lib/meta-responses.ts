/**
 * Lightweight client for Meta's OpenAI-compatible Responses API
 * (`https://api.meta.ai/v1/responses`), usable in both Cloudflare Workers and Node.
 */

export const DEFAULT_META_API_URL = 'https://api.meta.ai/v1/responses';
export const DEFAULT_META_MODEL = 'muse-ember-1.0';

type MetaResponsePart = {
  type?: string;
  text?: string;
};

type MetaResponseItem = {
  type?: string;
  role?: string;
  content?: MetaResponsePart[];
};

export type MetaResponsesPayload = {
  output_text?: string;
  output?: MetaResponseItem[];
  status?: string;
  error?: { message?: string } | null;
};

export function extractMetaOutputText(payload: MetaResponsesPayload): string {
  if (typeof payload.output_text === 'string' && payload.output_text.trim()) {
    return payload.output_text.trim();
  }
  const chunks: string[] = [];
  for (const item of payload.output ?? []) {
    if (item.type !== 'message') continue;
    for (const part of item.content ?? []) {
      if (part.type === 'output_text' && typeof part.text === 'string') {
        chunks.push(part.text);
      }
    }
  }
  return chunks.join('').trim();
}

export type MetaCompletionOptions = {
  apiKey: string;
  input: string;
  instructions?: string;
  model?: string;
  apiUrl?: string;
  temperature?: number;
  maxOutputTokens?: number;
  reasoningEffort?: 'low' | 'medium' | 'high';
  abortSignal?: AbortSignal;
};

export async function callMetaResponses(options: MetaCompletionOptions): Promise<{
  text: string;
  model: string;
}> {
  const model = options.model || DEFAULT_META_MODEL;
  const apiUrl = options.apiUrl || DEFAULT_META_API_URL;
  const res = await fetch(apiUrl, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${options.apiKey}`,
    },
    signal: options.abortSignal,
    body: JSON.stringify({
      model,
      input: options.input,
      ...(options.instructions ? { instructions: options.instructions } : {}),
      stream: false,
      reasoning: { effort: options.reasoningEffort ?? 'low' },
      temperature: options.temperature ?? 0.1,
      max_output_tokens: options.maxOutputTokens ?? 2048,
    }),
  });

  const raw = await res.text();
  if (!res.ok) {
    throw new Error(`Meta API ${res.status}: ${raw.slice(0, 240)}`);
  }

  const parsed = JSON.parse(raw) as MetaResponsesPayload;
  if (parsed.error?.message) {
    throw new Error(`Meta API error: ${parsed.error.message}`);
  }
  const text = extractMetaOutputText(parsed);
  if (!text) {
    throw new Error(`Meta API returned empty output (status=${parsed.status ?? 'unknown'})`);
  }
  return { text, model };
}
