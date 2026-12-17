/**
 * Shared LLM helper for live evaluation scripts.
 *
 * Uses Meta's Responses API (`https://api.meta.ai/v1/responses`, model `muse-ember-1.0`)
 * when `MODEL_API_KEY` is configured, falling back to Groq (`GROQ_API_KEY`) otherwise.
 */

import { generateText } from 'ai';
import { createGroq } from '@ai-sdk/groq';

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

type MetaResponsesPayload = {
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

export function getEvalProviderLabel(): string {
  const modelKey = process.env.MODEL_API_KEY?.trim();
  if (modelKey) {
    const model = process.env.EVAL_MODEL || DEFAULT_META_MODEL;
    return `Meta Responses API (${model})`;
  }
  const groqModel = process.env.GROQ_PRIMARY_MODEL || 'openai/gpt-oss-20b';
  return `Groq (${groqModel})`;
}

export async function generateEvalCompletion(options: {
  prompt: string;
  temperature?: number;
  maxTokens?: number;
}): Promise<{ text: string; provider: string }> {
  const modelKey = process.env.MODEL_API_KEY?.trim();
  const apiUrl = process.env.EVAL_API_URL || DEFAULT_META_API_URL;
  const metaModel = process.env.EVAL_MODEL || DEFAULT_META_MODEL;

  if (modelKey) {
    // Reasoning models (muse-ember-1.0) consume part of max_output_tokens on reasoning.
    const maxOutputTokens = Math.max((options.maxTokens ?? 1024) * 3, 4096);
    const res = await fetch(apiUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${modelKey}`,
      },
      body: JSON.stringify({
        model: metaModel,
        input: options.prompt,
        stream: false,
        reasoning: { effort: 'low' },
        temperature: options.temperature ?? 0.1,
        max_output_tokens: maxOutputTokens,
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
    return { text, provider: `meta:${metaModel}` };
  }

  const groqKey = process.env.GROQ_API_KEY?.trim();
  if (!groqKey) {
    throw new Error('Neither MODEL_API_KEY nor GROQ_API_KEY is configured in environment');
  }

  const groq = createGroq({ apiKey: groqKey });
  const groqModel = process.env.GROQ_PRIMARY_MODEL || 'openai/gpt-oss-20b';
  const result = await generateText({
    model: groq(groqModel),
    prompt: options.prompt,
    temperature: options.temperature ?? 0.1,
    ...(options.maxTokens ? { maxOutputTokens: options.maxTokens } : {}),
  });
  return { text: result.text, provider: `groq:${groqModel}` };
}
