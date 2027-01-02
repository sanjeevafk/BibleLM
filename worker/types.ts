import type { Ai } from '@cloudflare/workers-types';

export type RateLimitBinding = {
  limit(options: { key: string }): Promise<{ success: boolean }>;
};

export type WorkerEnv = {
  ASSETS?: { fetch: (request: Request) => Promise<Response> };
  AI?: Ai;
  NODE_ENV?: string;
  GROQ_API_KEY?: string;
  MODEL_API_KEY?: string;
  PREFER_META_LLM?: string;
  GROQ_PRIMARY_MODEL?: string;
  GROQ_SECONDARY_MODEL?: string;
  TURSO_DATABASE_URL?: string;
  TURSO_AUTH_TOKEN?: string;
  DATABASE_URL?: string;
  POSTGRES_URL?: string;
  EVAL_SECRET?: string;
  RESPONSE_CACHE_TTL?: string;
  RETRIEVAL_CACHE_TTL?: string;
  EMBEDDING_CACHE_TTL?: string;
  CHAT_RATE_LIMIT?: RateLimitBinding;
  UNKNOWN_CHAT_RATE_LIMIT?: RateLimitBinding;
  EVALUATE_RATE_LIMIT?: RateLimitBinding;
  KEEP_ALIVE_RATE_LIMIT?: RateLimitBinding;
};
