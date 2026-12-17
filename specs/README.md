# Formal Verification Specs (`everystate`)

Finite-state TLA+ models checking concurrency, retries, fallback ordering, and cache invariants across `bibleLM`.

## Run All Checks
```sh
for spec in specs/*.tla; do everystate -json "$spec"; done
```

## Specs & Source Mapping

| Spec | Code Modeled | Bounds | Core Promises Verified |
|---|---|---|---|
| `InflightDedupe.tla` | `worker/routes/chat.ts` (`inflightRequests`, TTL eviction, response cache guard) | `Requests = {1,2,3}`, `MaxInflight = 2` | Active leader never deleted by older `.finally`/TTL; `context-only` never cached; liveness `EventuallyAllDone` |
| `ClientChatStream.tla` | `components/useNativeChat.ts` (`streamGenerationRef`, `rAF`, SSE `start`/`delta`/`finish`/`error`) | `Streams = {1,2}` | Superseded stream never overwrites owner/status; settled streams never retain `phase = "synthesizing"` |
| `LlmFallbackChain.tla` | `lib/llm-fallback.ts` (`generateWithFallback`) | Groq primary/secondary + Workers AI | No partial chunk leaks across fallback; 401/403 skips secondary; single `onTiming`; `finalFallback` only when all fail |
| `ExternalFetchRetry.tla` | `lib/bible-fetch.ts` (`fetchExternalWithTimeoutBudget`) | `MaxRetries = 1`, `TotalBudget = 4` | Retryable bodies cancelled before retry; attempts stay within total time budget |
| `LruCache.tla` | `lib/cache.ts` (L1 LRU), `lib/rate-limit-memory.ts` | `Keys = {1,2,3}`, `MaxCap = 2`, `MaxTick = 3` | Bounded size, unique keys, overwrite refreshes MRU position |
| `StudyChapterSync.tla` | `lib/study-data.ts` (`getTranslationsIndex`), `components/study/StudyPane.tsx` | `Chapters = {1,2}` | UI never renders stale chapter; transient index failures do not poison session state |
| `OpenGntNegCache.tla` | `lib/opengnt.ts` (`loadLayer`) | `Tasks = {1,2}` | Transient read/decompression errors do not write permanent `null` cache entries |
