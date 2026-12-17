/**
 * Shared LLM helper for live evaluation scripts.
 *
 * Uses Meta's Responses API (`https://api.meta.ai/v1/responses`, model `muse-ember-1.0`)
 * when `MODEL_API_KEY` is configured, falling back to Groq (`GROQ_API_KEY`) otherwise.
 */

import { generateText } from 'ai';
import { createGroq } from '@ai-sdk/groq';
import {
  DEFAULT_META_API_URL,
  DEFAULT_META_MODEL,
  callMetaResponses,
} from '../lib/meta-responses';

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
    const { text, model } = await callMetaResponses({
      apiKey: modelKey,
      apiUrl,
      model: metaModel,
      input: options.prompt,
      temperature: options.temperature ?? 0.1,
      maxOutputTokens,
      reasoningEffort: 'low',
    });
    return { text, provider: `meta:${model}` };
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
