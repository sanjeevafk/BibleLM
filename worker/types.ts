import type { Ai } from '@cloudflare/workers-types';

export type RateLimitBinding = {
  limit(options: { key: string }): Promise<{ success: boolean }>;
};

export type WorkerEnv = {
  ASSETS?: { fetch: (request: Request) => Promise<Response> };
  AI?: Ai;
  GROQ_API_KEY?: string;
  GROQ_PRIMARY_MODEL?: string;
  GROQ_SECONDARY_MODEL?: string;
  DATABASE_URL?: string;
  POSTGRES_URL?: string;
  EVAL_SECRET?: string;
  CHAT_RATE_LIMIT?: RateLimitBinding;
  UNKNOWN_CHAT_RATE_LIMIT?: RateLimitBinding;
  EVALUATE_RATE_LIMIT?: RateLimitBinding;
  KEEP_ALIVE_RATE_LIMIT?: RateLimitBinding;
  [key: string]: unknown;
};
