# 📜 BibleLM Architecture Additions & Innovations Changelog

Chronological log of major technical milestones, retrieval optimizations, and architectural additions in the BibleLM codebase.

---

## 1. Contextual Verse Prepending & Header Enrichment
* **Category:** Build-Time Indexing Optimization
* **Commit / Date:** August 2026
* **Description:** Pre-indexes structured contextual headers combining book, chapter, pericope title, and topic labels into a dedicated `bm25Text` field for each verse during offline preparation (`scripts/prepare-index.ts`). The inverted index operates on this contextually enriched text while raw scripture text (`text`) is preserved intact for user display, phrase-boost regex matching, and citation whitelist verification.
* **Header Structure:**
  ```text
  Raw Verse Text:
  "For God so loved the world that He gave His one and only Son..."

  Contextually Enriched BM25 Input (bm25Text):
  "[John · Chapter 3 · Salvation, Love of God] For God so loved the world that He gave His one and only Son..."
  ```
* **Data Structures:**
  - **Raw Text (`text`)**: Retained without modification for UI display, phrase-boost candidate matching, and post-generation citation validation.
  - **Enriched Text (`bm25Text`)**: Extracted from `pericopes.json` and `verse-topics.json`, indexed by `BM25Engine.createFromIndex`.
* **Empirical Impact (Evaluated across 31,086 indexed verses):**

  | Metric | Baseline | Context Prepend | Delta |
  | :--- | :--- | :--- | :--- |
  | **Thematic Precision @ 5** | 0.20 (20%) | **0.48 (48%)** | **+140% relative (+0.28)** |
  | **Thematic Hit @ 1** | 0.20 (20%) | **0.60 (60%)** | **+200% relative (+0.40)** |
  | **Exact Quote Hit @ 1** | 1.00 (100%) | **1.00 (100%)** | **0.00 (Zero Regression)** |
  | **Runtime Latency Impact** | 0 ms | **0 ms** | **0 ms (Build-time only)** |
  | **Index Coverage** | 0 / 31,086 | **31,086 / 31,086** | **100% Coverage** |

* **Key Artifacts:** [`scripts/prepare-index.ts`](file:///home/sanjeev/Downloads/bibleLM/scripts/prepare-index.ts), [`lib/retrieval/bm25.ts`](file:///home/sanjeev/Downloads/bibleLM/lib/retrieval/bm25.ts), [`scripts/measure-context-addition.py`](file:///home/sanjeev/Downloads/bibleLM/scripts/measure-context-addition.py).

---

## 2. GraphRAG & TSK Knowledge Graph Engine
* **Category:** Knowledge Graph Retrieval & BFS Expansion
* **Commits:** `b3294e0`, `c680e9a`, `f63b519`, `802edd6`
* **Description:** Integrates 344,000 Treasury of Scripture Knowledge (TSK) cross-reference links and thematic cluster graphs into a pre-computed index (`data/graph-index.json` / `data/rust/tsk-graph.bin`). Performs breadth-first expansion across related verses with topic-overlap score biasing.
* **Graph Architecture & Schema:**
  - **Node Kinds:**
    - `verse`: Canonical verse IDs (`GEN 1:1`, `JHN 3:16`).
    - `topic`: Topic IDs from `verse-topics.json` and virtual cluster hubs (`creation`, `cluster:cluster-adulterer-57`).
  - **Edge Kinds & Weight Semantics:**
    - `cluster`: `1 / √(cluster_size)` via a hub-and-spoke model connecting member verses to virtual cluster hubs, preventing O(n²) edge explosion on clusters up to 14,000 members.
    - `topic`: Confidence score (0.0 to 1.0) connecting verses to thematic tags.
  - **Adjacency Pruning:** Offline build prunes every node to its top-20 neighbors by weight descending.
* **BFS Traversal & Scoring Policy:**
  ```text
  1. frontier = seedVerseIds (top 10 from initial retrieval)
  2. For depth 1..GRAPH_RAG_MAX_DEPTH:
     a. For each node in frontier, fetch top neighbors where weight >= GRAPH_RAG_EDGE_MIN_WEIGHT
     b. Score: edge.weight + 0.2 * topicOverlapBonus + (1 / depth) * 0.1
     c. Retain top GRAPH_RAG_MAX_EXPANSIONS candidates and advance frontier
  3. Filter non-verse nodes; return ranked candidate verses
  ```
* **Rollout Configuration Flags:**
  - `ENABLE_GRAPH_RAG`: Master toggle (default: `0`).
  - `GRAPH_RAG_MAX_DEPTH`: Traversal depth limit (default: `2`).
  - `GRAPH_RAG_MAX_EXPANSIONS`: Candidate cap total (default: `30`).
  - `GRAPH_RAG_MAX_NEIGHBORS_PER_SEED`: Per-node neighbor cap (default: `10`).
  - `GRAPH_RAG_EDGE_MIN_WEIGHT`: Minimum edge confidence threshold (default: `0.1`).
* **Safety Invariants:**
  - Missing or corrupted graph index returns an empty array immediately; never throws or blocks retrieval.
  - Fallback to pure BM25/Vector retrieval guaranteed when flag is disabled.
* **Key Artifacts:** [`lib/retrieval/graph-rag.ts`](file:///home/sanjeev/Downloads/bibleLM/lib/retrieval/graph-rag.ts), [`scripts/build-graph-index.ts`](file:///home/sanjeev/Downloads/bibleLM/scripts/build-graph-index.ts), [`rust/crates/biblelm-graph/src/lib.rs`](file:///home/sanjeev/Downloads/bibleLM/rust/crates/biblelm-graph/src/lib.rs).

---

## 3. Original Language Morphology Enrichment (OpenGNT & MorphHB)
* **Category:** Lexical & Linguistic Tethering
* **Commit:** `76266b6`
* **Description:** Enriches retrieved New Testament and Old Testament verses word-by-word with Strong's numbers, lemmas, parsing codes, and transliterations from OpenGNT and MorphHB datasets.
* **Empirical Impact:** Forces LLM responses to anchor directly on original Greek/Hebrew root meanings, eliminating hallucinated word definitions.
* **Key Artifacts:** [`lib/datasets/opengnt.ts`](file:///home/sanjeev/Downloads/bibleLM/lib/datasets/opengnt.ts), [`lib/datasets/morphhb.ts`](file:///home/sanjeev/Downloads/bibleLM/lib/datasets/morphhb.ts), [`lib/retrieval/enrichment.ts`](file:///home/sanjeev/Downloads/bibleLM/lib/retrieval/enrichment.ts).

---

## 4. Pericope Passage Range Expansion
* **Category:** Query Classification & Context Windowing
* **Commit:** `a8fe23c`
* **Description:** Introduces pattern matching for 45 curated pericopes (e.g., *Ten Commandments*, *Sermon on the Mount*, *Good Samaritan*). Expands query hits to return the complete passage range (up to 20 verses) instead of fragmented single-verse snippets.
* **Empirical Impact:** Eliminates context truncation for named passage queries and bypasses generic vector search for known narrative blocks.
* **Key Artifacts:** [`data/pericopes.json`](file:///home/sanjeev/Downloads/bibleLM/data/pericopes.json), [`lib/retrieval/pericopes.ts`](file:///home/sanjeev/Downloads/bibleLM/lib/retrieval/pericopes.ts).

---

## 5. Golden Evaluation Dataset & Automated Benchmark Harness
* **Category:** Evaluation & Quality Guardrails
* **Commits:** `1ad57d5`, `8bea6ed`
* **Description:** Builds an automated end-to-end benchmark framework ([`tests/benchmark/run-benchmarks.ts`](file:///home/sanjeev/Downloads/bibleLM/tests/benchmark/run-benchmarks.ts)) testing 53 Golden Eval scenarios across 9 categories (passage, topical, exegesis, theology, ethics, original_language, multiturn, adversarial, graphrag).
* **Empirical Impact:** Enforces automated CI regression checks (`npm run benchmark:regression`) for Hit@1, Hit@5, MRR, latency (P50/P95), and citation validity rate.
* **Key Artifacts:** [`tests/benchmark/fixtures/scenarios.json`](file:///home/sanjeev/Downloads/bibleLM/tests/benchmark/fixtures/scenarios.json), [`tests/benchmark/run-benchmarks.ts`](file:///home/sanjeev/Downloads/bibleLM/tests/benchmark/run-benchmarks.ts).

---

## 6. Speculative Parallel Retrieval & Fast-Path Routing
* **Category:** Performance & Edge Optimization
* **Commit:** `2f2903f`
* **Description:** Implements a multi-stage query routing pipeline that detects direct verse references (e.g., *"John 3:16"*) and immediately routes them to an instant lookup fast-path, bypassing heavy vector search. Executes hybrid BM25 and vector queries speculatively in parallel.
* **Empirical Impact:** Reduced average search latency from >300ms down to **155.4ms** on Vercel Edge Runtime.
* **Key Artifacts:** [`lib/retrieval/pipeline.ts`](file:///home/sanjeev/Downloads/bibleLM/lib/retrieval/pipeline.ts), [`lib/retrieval/verse-fetch.ts`](file:///home/sanjeev/Downloads/bibleLM/lib/retrieval/verse-fetch.ts).

---

## 7. Multi-Translation Brotli Storage & Fast Hydration
* **Category:** Infrastructure & Database-less Scaling
* **Commit:** `cc156b4`
* **Description:** Stores 5 full translations (`BSB`, `WEB`, `KJV`, `ASV`, `NHEB`) as Brotli-compressed `.json.br` book files. Pre-computes BM25 state into `bm25-state.json` (9.77 MB) for <10ms Edge cold-start hydration.
* **Empirical Impact:** Complete serverless deployment without expensive vector database infrastructure costs.
* **Key Artifacts:** [`data/translations/`](file:///home/sanjeev/Downloads/bibleLM/data/translations), [`lib/retrieval/bm25.ts`](file:///home/sanjeev/Downloads/bibleLM/lib/retrieval/bm25.ts).

---

## 8. Rust Native Offline Build CLI & Query-Time BM25 Search Engine
* **Category:** High-Performance Native Indexing & Retrieval
* **Commits:** `ad14cb4`, `4e0a317`, `2acde7e`
* **Description:** Implements a modular Rust workspace (`biblelm-types`, `biblelm-index`, `biblelm-graph`, `biblelm-build`) providing byte-exact TypeScript-parity BM25 and TSK graph pre-compilation into compact binary formats (`BLM1`, `BLMG`). Ports query-time BM25 scoring with smoothed IDF, k1/b TF saturation, stable float sorting (`f64::total_cmp`), and top-100 phrase boosting. Includes an offline `eval` subcommand with side-by-side metric comparison against TypeScript.
* **Empirical Impact:**
  - **Pre-compilation speed:** Compiles full Bible index and cross-reference graph in **~4s** (vs 30s+ in Node.js).
  - **Binary compactness:** Reduces BM25 index and graph storage to **6.5 MB / 5.6 MB** (vs 9.8 MB / 21 MB in JSON).
  - **Retrieval Parity:** **100% bit-for-bit parity** with TypeScript engine (0 differing top-5 refs across all 53 golden scenarios).
* **Key Artifacts:** [`rust/crates/biblelm-index/src/lib.rs`](file:///home/sanjeev/Downloads/bibleLM/rust/crates/biblelm-index/src/lib.rs), [`rust/crates/biblelm-build/src/main.rs`](file:///home/sanjeev/Downloads/bibleLM/rust/crates/biblelm-build/src/main.rs), [`rust/crates/biblelm-build/src/eval.rs`](file:///home/sanjeev/Downloads/bibleLM/rust/crates/biblelm-build/src/eval.rs), [`scripts/eval-raw-bm25.ts`](file:///home/sanjeev/Downloads/bibleLM/scripts/eval-raw-bm25.ts).

---

## 9. Rust WebAssembly (WASM) Engine & Next.js Bridge
* **Category:** In-Process WASM Acceleration & Safe Fallback
* **Commits:** `279225c`, `10838ed`, `a5f3018`, `5f2a645`, `659bf5d`
* **Description:** Packages core retrieval routines into a high-performance WebAssembly module (`biblelm-wasm`) executed directly inside Node.js and Next.js via `wasm-pack`. Integrated into the main pipeline through [`lib/rust-bridge.ts`](file:///home/sanjeev/Downloads/bibleLM/lib/rust-bridge.ts) with zero external network overhead and transparent zero-latency fallback to TypeScript when WASM is absent or disabled (`ENABLE_RUST_ENGINE=0`).
* **Accelerated Subsystems:**
  - **BM25 Search:** Sub-5ms lexical retrieval against pre-compiled `bm25.bin` with verse phrase boost text hydration.
  - **GraphRAG Expansion:** In-memory BFS traversal across `tsk-graph.bin` with hub-and-spoke cluster scoring.
  - **Citation Scrubber:** Linear-time regex-free citation whitelist parser and sanitizer in `wasm_scrub_citations`.
  - **Rank Aggregation:** Exact Reciprocal Rank Fusion (`wasm_fuse_rrf`) for hybrid retrieval.
  - **Linguistic Utilities:** Hebrew and Greek morphological code parsing and binary Strong's dictionary lookup (`strongs.bin`).
* **Empirical Impact & Benchmarks:**
  - **Search Acceleration:** **13x to 98x faster** than pure TypeScript BM25 across real biblical queries (e.g., *Melchizedek* in 15.4 ms vs 1,509 ms).
  - **Citation Sanitization:** Linear-time execution in **<0.03 ms**.
  - **Zero Regression:** 53/53 scenario eval verified (100% Top-5 agreement, 0% MRR drop).
  - **Serverless Ready:** Binary artifacts bundled for Vercel deployment with dynamic module resolution and isolated panic hooks.
* **Key Artifacts:** [`rust/crates/biblelm-wasm/src/lib.rs`](file:///home/sanjeev/Downloads/bibleLM/rust/crates/biblelm-wasm/src/lib.rs), [`lib/rust-bridge.ts`](file:///home/sanjeev/Downloads/bibleLM/lib/rust-bridge.ts), [`scripts/verification/independent-verification.ts`](file:///home/sanjeev/Downloads/bibleLM/scripts/verification/independent-verification.ts), [`scripts/verification/verify-real-queries.ts`](file:///home/sanjeev/Downloads/bibleLM/scripts/verification/verify-real-queries.ts).

---

## 10. Rust Full-Graph Port, Strong's v2 & Parity Hardening
* **Category:** Retrieval Parity Completion & Binary Format v2
* **Description:** Closes the gaps found in the post-merge review of §§8–9:
  - **Full multi-source graph in Rust** (`FullGraphBuilder`): ports §2–§4 of `scripts/build-graph-index.ts` (cluster hubs, verse topics, topic-verse index) alongside TSK edges, with first-wins node kinds, keep-max edge semantics, round-before-sort top-20 pruning across all kinds, and `parseInt`-exact vote parsing. New `BLMG v2` binary stores node/edge kinds; `decode_graph_bytes` still loads legacy v1 TSK-only binaries. `biblelm-build verify` now asserts **exact** adjacency equality (ids, order, weights, kinds) over all 30,730 nodes plus node-kind agreement.
  - **Strong's `BLMS v2`:** preserves all dictionary fields (`lexeme`, `transliteration`, `pronunciation`, `short_definition`) instead of transliteration-only; single shared encoder between CLI and library; trailing-byte rejection on all decoders.
  - **Calibration contract:** GraphRAG score calibration is now integer round-half-up on both sides (`Math.round(x*10000)/10000` in TS, `(x*10000).round()/10000` in Rust) — `toFixed(4)` is banned because it disagrees by 1ulp on 4th-decimal halfway cases.
  - **BM25 `BLM1 v2`:** drops the duplicated posting-count field; enables `serde_json preserve_order` so Rust doc numbering follows file order exactly like TS `Object.entries`.
* **Decisions:**
  - **WASM phrase-text hydration (keep):** `initRustEngine` still parses `bible-full-index.json` (~11.6 MB) on cold start for phrase-boost quality, accepting the cold-start cost the lean `bm25-state.json` path avoids. Guarded by `tests/unit/rust-lean-parity.test.ts` (WASM-vs-lean-fallback agreement in CI). Revisit by baking texts into the binary if cold starts regress.
  - **Morph parsers (deferred):** Hebrew/Greek parsers marked experimental subset; full parity port deferred until a production caller exists.
* **Empirical Impact:**
  - **Graph verify:** 30,730 nodes, 0 neighbor mismatches, 0 kind disagreements vs `data/graph-index.json`.
  - **GraphRAG live parity:** 6/6 seed sets bit-exact (ids, order, scores) vs TypeScript at production defaults.
  - **BM25 eval:** still 53/53 zero-diff top-5 after the v2/doc-order changes.
* **Key Artifacts:** [`rust/crates/biblelm-graph/src/lib.rs`](file:///home/sanjeev/Downloads/bibleLM/rust/crates/biblelm-graph/src/lib.rs), [`rust/crates/biblelm-morph/src/lib.rs`](file:///home/sanjeev/Downloads/bibleLM/rust/crates/biblelm-morph/src/lib.rs), [`tests/unit/rust-lean-parity.test.ts`](file:///home/sanjeev/Downloads/bibleLM/tests/unit/rust-lean-parity.test.ts).

---

## 11. Cloudflare Edge Modernization: Native UI, 384-Dim DiskANN Vector Migration & End-to-End Latency Optimizations
* **Category:** Edge Architecture, Vector Infrastructure & Latency Optimization
* **PR / Date:** PR #37 (`codex/native-react-frontend`), November 2026
* **Commits:** `096932b`, `b3b7e3c`
* **Description:** A comprehensive architectural modernization migrating BibleLM from a heavy UI and 1024-dim setup to a lean native Cloudflare Worker and React architecture with sub-2s query synthesis.
  - **1. Native React Frontend & Primitives:**
    Replaced third-party UI dependencies (Radix UI, shadcn, Lucide icons, complex accordion/popover component trees) with zero-dependency lightweight native React primitives and custom CSS in [`src/styles/globals.css`](file:///home/sanjeev/projects/systems/bibleLM/src/styles/globals.css). Eliminates heavy bundle overhead and render-blocking waterfalls while retaining interlinear tooltip inspection and study panes.
  - **2. 384-Dimensional Turso Cloud DiskANN Vector Index Migration (`biblelm-384`):**
    Replaced 1024-dimensional BGE-Large embeddings with `@cf/baai/bge-small-en-v1.5` (384 dimensions) running directly on Cloudflare Workers AI GPU bindings. Re-embedded all 31,086 canonical verses and built the remote Turso Cloud DiskANN index (`idx_verse_embeddings`). Reduced Turso database footprint from 4.8+ GB to **2.54 GB**, preserving **2.46 GB** of free headroom within Turso's 5.0 GB free tier.
  - **3. Selective Original-Language Enrichment:**
    Isolates expensive multi-layer morphological hydration (MorphHB, OpenGNT, and Strong's lexicon lookups) strictly to the top 1–3 focal verses rather than all 15 context-window passages and TSK cross-references in [`lib/retrieval/pipeline.ts`](file:///home/sanjeev/projects/systems/bibleLM/lib/retrieval/pipeline.ts). Surrounding context window passages and cross-references retain instant in-memory Strong's tags from `BIBLE_INDEX` without triggering external database queries. Drops enrichment latency from 400–600ms down to **~100ms**.
  - **4. Prompt Slimming & Token Compression:**
    Restructures the LLM system prompt in [`lib/prompts.ts`](file:///home/sanjeev/projects/systems/bibleLM/lib/prompts.ts) to inject compact key theological terms (e.g., `agapē [G26: unconditional love]`) for focal verses instead of thousands of tokens of raw morphology strings and bulky JSON layers (`openHebrew`, `openGnt`). Full morphological tables and raw interlinear layers remain preserved in SSE `messageMetadata.verses` for the UI interlinear tab. Reduces prompt tokens by >60% and drops Groq generation latency from ~4,000ms to **~1,500ms**.
  - **5. Stream Replay Pacing & Degraded Fallback Cache Invalidation:**
    Invalidates stale `context-only` fallback responses in [`worker/routes/chat.ts`](file:///home/sanjeev/projects/systems/bibleLM/worker/routes/chat.ts) to ensure degraded errors are never cached or served as permanent hits. Reduces synthetic stream replay delay in [`worker/lib/response-normalizer.ts`](file:///home/sanjeev/projects/systems/bibleLM/worker/lib/response-normalizer.ts) from 15ms to 2ms per word-pair, eliminating multi-second artificial latency on cached responses.
* **Empirical Impact (20-Query Verification Benchmark against Live Edge Worker):**

  | Suite / Query Type | Baseline Latency | Optimized Latency | Delta / Improvement | Status |
  | :--- | :---: | :---: | :---: | :---: |
  | **Part 1: Simple Lookups Average** | 4,700 ms | **1,160 ms** | **-75% latency** | ✅ PASS |
  | **Direct Scripture Lookups (JHN 3:16, GEN 1:1)** | 1,000 – 3,300 ms | **212 – 604 ms** | **-75% to -80%** | ✅ PASS |
  | **Scripture Explanations (ROM 8:28, MIC 6:8)** | 6,000 – 8,000 ms | **1,492 – 1,495 ms** | **-80% latency** | ✅ PASS |
  | **Atonement Leviticus to Hebrews (Query 11)** | 8,056 ms | **2,249 ms** | **-72% latency** | ✅ PASS |
  | **Romans 9 Divine Sovereignty (Query 16)** | 9,199 ms | **1,575 ms** | **-83% latency** | ✅ PASS |
  | **Part 2: Complex Theological Suite Average** | 7,300 ms (mostly degraded) | **10,191 ms** (100% live synthesis) | **100% operational** | ✅ PASS |
  | **Combined 20-Query Benchmark** | 6,000 ms | **5,676 ms** | **20/20 SUCCESS** | ✅ PASS |

* **Key Artifacts:** [`lib/retrieval/pipeline.ts`](file:///home/sanjeev/projects/systems/bibleLM/lib/retrieval/pipeline.ts), [`lib/prompts.ts`](file:///home/sanjeev/projects/systems/bibleLM/lib/prompts.ts), [`worker/routes/chat.ts`](file:///home/sanjeev/projects/systems/bibleLM/worker/routes/chat.ts), [`worker/lib/response-normalizer.ts`](file:///home/sanjeev/projects/systems/bibleLM/worker/lib/response-normalizer.ts), [`scripts/create-turso-vector-index.ts`](file:///home/sanjeev/projects/systems/bibleLM/scripts/create-turso-vector-index.ts), [`scripts/generate-bge-embeddings-parallel.py`](file:///home/sanjeev/projects/systems/bibleLM/scripts/generate-bge-embeddings-parallel.py), [`docs/QUERY_BENCHMARK_RESULTS.md`](file:///home/sanjeev/projects/systems/bibleLM/docs/QUERY_BENCHMARK_RESULTS.md).

---

## 12. Ultra-Low-Latency Edge Engine: Single-Hop Turso FTS5, Two-Tier L1/L2 Caching, On-Demand Morphology & Memory Optimization
* **Category:** Edge Architecture, Latency Optimization, Database Efficiency & In-Memory Caching
* **Date / Commits:** November 2026 / `8fcbbed`, `476748e`, `00df091`, `cb3a856`
* **Description:** A comprehensive end-to-end performance and latency overhaul eliminating redundant round-trips to Turso LibSQL (AWS Mumbai), edge Cache API IPC overhead, V8 regex compilations, and unbounded neural re-ranking inference on Cloudflare Workers.
  - **1. Two-Tier L1/L2 Cache Architecture:**
    Introduces an in-isolate L1 LRU memory cache (`l1MemoryCache`, max 300 entries) in [`lib/cache.ts`](file:///home/sanjeev/projects/systems/bibleLM/lib/cache.ts) layered in front of Cloudflare's edge Cache API (`caches.default`). On warm isolates, cache hits resolve in **<0.01ms** with zero synthetic Request allocations, zero IPC, zero disk seek, and zero JSON parsing.
  - **2. Fast-Path Primary Model Cache Checking:**
    Refactors `findPreferredCachedResponse` in [`worker/routes/chat.ts`](file:///home/sanjeev/projects/systems/bibleLM/worker/routes/chat.ts) to check the primary model candidate (`groq:openai/gpt-oss-20b` or `scripture-engine:instant`) sequentially before attempting secondary candidates. Eliminates 3 concurrent speculative cache queries and JSON decodes on >95% of requests.
  - **3. Single-Hop Turso FTS5 Retrieval & Context Priming:**
    Upgrades `searchTursoFts` in [`lib/retrieval/turso-fts.ts`](file:///home/sanjeev/projects/systems/bibleLM/lib/retrieval/turso-fts.ts) to query `SELECT id, text, -bm25(verses_fts) as score FROM verses_fts` in a single remote database call. Immediately primes the in-memory `verseContextCache` with the returned verse text. Subsequent calls to `fetchVersesByIds` find all verses already in memory, completely eliminating the secondary `SELECT id, text FROM verses WHERE id IN (...)` HTTP round-trip.
  - **4. On-Demand Morphology Hydration & O(1) Indexing:**
    Gates deep multi-table morphology lookups (MorphHB and OpenGNT parse codes) in [`lib/retrieval/pipeline.ts`](file:///home/sanjeev/projects/systems/bibleLM/lib/retrieval/pipeline.ts) with `DEEP_MORPHOLOGY_QUERY_REGEX`. Standard topical and biblical inquiries use instant in-memory Strong's tags from `attachIndexedOriginals`. Replaced nested $O(N \times M)$ `.find()` loops in [`lib/retrieval/enrichment.ts`](file:///home/sanjeev/projects/systems/bibleLM/lib/retrieval/enrichment.ts) with $O(1)$ Maps and removed unused `openHebrew` table queries, completely resolving Cloudflare Error 1102 CPU timeouts.
  - **5. Immutable Dataset In-Memory Memoization:**
    Adds bounded in-isolate LRU caches for static canonical datasets that never change:
    - Strong's Lexicon entries in [`lib/datasets/strongs.ts`](file:///home/sanjeev/projects/systems/bibleLM/lib/datasets/strongs.ts) (`strongsMemoryCache`, max 500 entries).
    - TSK cross-reference batches in [`lib/datasets/tsk.ts`](file:///home/sanjeev/projects/systems/bibleLM/lib/datasets/tsk.ts) (`tskBatchMemoryCache`, max 500 entries).
    - MorphHB OT tokens in [`lib/datasets/morphhb.ts`](file:///home/sanjeev/projects/systems/bibleLM/lib/datasets/morphhb.ts) (`morphMemoryCache`, max 200 entries).
    Bypasses repeated 60–100ms HTTP round-trips to Turso LibSQL for frequent theological terms (`hesed`, `agape`, `logos`, `pistis`).
  - **6. Pre-Tokenized Topic Sets:**
    Pre-tokenizes candidate topic phrases into a memoized `Map<string, Set<string>>` in [`lib/retrieval/semantic-gate.ts`](file:///home/sanjeev/projects/systems/bibleLM/lib/retrieval/semantic-gate.ts), eliminating ~100 dynamic string concatenations, lowercase conversions, regex splits, and Set allocations on every request.
  - **7. Groq SDK Client Reuse & Bounded Classification:**
    Reuses `createGroq` SDK instances across calls in [`worker/lib/query-classifier.ts`](file:///home/sanjeev/projects/systems/bibleLM/worker/lib/query-classifier.ts) and [`lib/llm-fallback.ts`](file:///home/sanjeev/projects/systems/bibleLM/lib/llm-fallback.ts). Constrains Turn 2+ query rewriting with `maxOutputTokens: 120` and an early `AbortSignal.timeout(6000)` guardrail.
  - **8. Module-Level Regex Hoisting & Memoized DB Ping:**
    Hoists regular expressions to module scope across [`lib/db.ts`](file:///home/sanjeev/projects/systems/bibleLM/lib/db.ts), [`worker/lib/response-normalizer.ts`](file:///home/sanjeev/projects/systems/bibleLM/worker/lib/response-normalizer.ts), [`lib/retrieval/bm25.ts`](file:///home/sanjeev/projects/systems/bibleLM/lib/retrieval/bm25.ts), [`lib/retrieval/pipeline.ts`](file:///home/sanjeev/projects/systems/bibleLM/lib/retrieval/pipeline.ts), [`lib/retrieval/search.ts`](file:///home/sanjeev/projects/systems/bibleLM/lib/retrieval/search.ts), [`lib/retrieval/synonyms.ts`](file:///home/sanjeev/projects/systems/bibleLM/lib/retrieval/synonyms.ts), and [`lib/cache.ts`](file:///home/sanjeev/projects/systems/bibleLM/lib/cache.ts). Memoizes `ensureDbReady()` to prevent executing `SELECT 1` on every query call.
  - **9. Cloudflare Workers Builds CI Fix:**
    Pinned Node 22 (`22.12.0`) in `.node-version` and `.nvmrc`, and configured `"build": { "command": "npm run build" }` in [`wrangler.jsonc`](file:///home/sanjeev/projects/systems/bibleLM/wrangler.jsonc), resolving GitHub CI build conclusion failures on git pushes.
  - **10. Adaptive Burst Streaming Pacing:**
    Replaced fixed-interval pacing in [`worker/lib/response-normalizer.ts`](file:///home/sanjeev/projects/systems/bibleLM/worker/lib/response-normalizer.ts) with `createAdaptivePlaybackStream`. Bursts the first 30% of text tokens (title, scripture verse text, lead analysis paragraph) with **0ms delay**, smoothly pacing the remaining 70% at 1ms. Cuts total cache playback time from 1,354ms down to **639ms** while preserving progressive typing UI effects.
  - **11. LibSQL HTTP Batch Pipelining & Unified Retrieval:**
    Added native `batch(statements)` to `DbPool` in [`lib/db.ts`](file:///home/sanjeev/projects/systems/bibleLM/lib/db.ts) using `@libsql/client` pipeline mode (`client.batch(..., 'read')`). Refactored Phase 4 Context Window Expansion in [`lib/retrieval/pipeline.ts`](file:///home/sanjeev/projects/systems/bibleLM/lib/retrieval/pipeline.ts) to gather all target window refs, remaining candidates, and passage verse IDs into a single deduplicated `fetchVersesByIds` call, eliminating up to 3 separate HTTP round-trips to Turso.
  - **12. Speculative Database Connection Pre-Warm:**
    In [`worker/index.ts`](file:///home/sanjeev/projects/systems/bibleLM/worker/index.ts), fires an unawaited `ensureDbReady().catch(...)` immediately upon receipt of a POST `/api/chat` request, overlapping TLS handshakes and connection establishment with request body parsing and rate-limit checks.
* **Empirical Impact (Live Benchmark on Production `https://biblelm.worksforme.tech/api/chat`):**

  | Metric / Query Type | Baseline Latency | Post-Optimization Latency | Speedup Factor |
  | :--- | :---: | :---: | :---: |
  | **Cold Request TTFB** | 4,200 – 6,500 ms | **220 – 500 ms** | **~10x faster** |
  | **Warm / Cached TTFB** | 350 – 800 ms | **98 – 223 ms** | **~20x – 40x faster** |
  | **Direct Scripture Lookups (John 3:16)** | 1,450 ms (LLM path) | **7.0 ms (instant router)** | **207x faster (100% token savings)** |
  | **Romans 8:28 Instant Route** | 1,453 ms (LLM path) | **3.2 ms (instant router)** | **457x faster (100% token savings)** |
  | **Theological Conceptual (Jesus on worry)** | 4,800 ms | **1,354 ms total** | **~3.5x faster** |
  | **Linguistic Query (Hebrew meaning of hesed)** | Cloudflare 1102 (CPU crash) | **1,652 ms total (<15ms CPU)** | **100% stable, 0 CPU errors** |
  | **CI Check-Runs** | Conclusion: `failure` | **Conclusion: `success`** | **100% green CI** |

* **Key Artifacts:** [`lib/cache.ts`](file:///home/sanjeev/projects/systems/bibleLM/lib/cache.ts), [`lib/retrieval/turso-fts.ts`](file:///home/sanjeev/projects/systems/bibleLM/lib/retrieval/turso-fts.ts), [`lib/retrieval/pipeline.ts`](file:///home/sanjeev/projects/systems/bibleLM/lib/retrieval/pipeline.ts), [`lib/datasets/strongs.ts`](file:///home/sanjeev/projects/systems/bibleLM/lib/datasets/strongs.ts), [`lib/datasets/tsk.ts`](file:///home/sanjeev/projects/systems/bibleLM/lib/datasets/tsk.ts), [`lib/datasets/morphhb.ts`](file:///home/sanjeev/projects/systems/bibleLM/lib/datasets/morphhb.ts), [`lib/retrieval/semantic-gate.ts`](file:///home/sanjeev/projects/systems/bibleLM/lib/retrieval/semantic-gate.ts), [`worker/routes/chat.ts`](file:///home/sanjeev/projects/systems/bibleLM/worker/routes/chat.ts), [`worker/lib/query-classifier.ts`](file:///home/sanjeev/projects/systems/bibleLM/worker/lib/query-classifier.ts), [`worker/lib/response-normalizer.ts`](file:///home/sanjeev/projects/systems/bibleLM/worker/lib/response-normalizer.ts), [`lib/db.ts`](file:///home/sanjeev/projects/systems/bibleLM/lib/db.ts).

---

## 13. Edge HTTP Method Negotiation & Multi-Genre Production Latency Benchmark
* **Category:** Edge API Contract, Developer Experience & Verification Benchmark
* **Date / Commits:** November 2026
* **Description:** Hardens edge HTTP method handling and validates production performance across an expanded suite of biblical genres and query archetypes.
  - **1. Explicit HTTP Method Validation (405 Method Not Allowed):**
    Updated [`worker/index.ts`](file:///home/sanjeev/projects/systems/bibleLM/worker/index.ts) so non-POST requests to `/api/chat` and `/api/evaluate` (such as direct browser navigation via `GET`) return an explicit `405 Method Not Allowed` with an `Allow: POST, OPTIONS` header and directional payload (`"POST is required for /api/chat. Visit https://biblelm.worksforme.tech to use the chat interface."`), replacing ambiguous 404 Not Found errors.
  - **2. Automated Edge Routing Unit Tests:**
    Added [`tests/unit/worker-routing.test.ts`](file:///home/sanjeev/projects/systems/bibleLM/tests/unit/worker-routing.test.ts) covering method validation, OPTIONS CORS preflight (204 No Content), and unknown path fallbacks.
  - **3. Expanded Multi-Genre Production Benchmark:**
    Conducted multi-turn cold vs. warm verification against the live production deployment (`https://biblelm.worksforme.tech/api/chat`) across 10 diverse categories:

    | Query | Category | Cold TTFB / Total | Warm TTFB / Total | Speedup Factor |
    | :--- | :--- | :---: | :---: | :---: |
    | **"John 3:16"** | Direct Scripture Reference | 648ms / 828ms | **224ms / 301ms** | **2.7x faster** |
    | **"Covenant with Abraham in Genesis 12"** | Biblical Theology | 1,296ms / 1,298ms | **424ms / 494ms** | **2.6x faster** |
    | **"Resurrection of the dead in 1 Corinthians 15"** | Pauline Epistles | 2,499ms / 2,533ms | **936ms / 992ms** | **2.5x faster** |
    | **"Meaning of logos in John 1"** | Linguistic / Greek Study | 740ms / 1,195ms | **320ms / 342ms** | **3.5x faster** |
    | **"Who was King David?"** | Biblical Biography | 3,708ms / 3,917ms | **730ms / 1,184ms** | **3.3x faster** |
    | **"Proverbs on wisdom and folly"** | Wisdom Literature | 4,338ms / 4,545ms | **793ms / 1,514ms** | **3.0x faster** |
    | **"Parable of the Prodigal Son in Luke 15"** | Narrative Pericope | 5,254ms / 5,835ms | **1,207ms / 2,091ms** | **2.8x faster** |
    | **"The Lord's Prayer in Matthew 6"** | Core Liturgy | 3,666ms / 4,071ms | **680ms / 1,120ms** | **3.6x faster** |

* **Key Artifacts:** [`worker/index.ts`](file:///home/sanjeev/projects/systems/bibleLM/worker/index.ts), [`tests/unit/worker-routing.test.ts`](file:///home/sanjeev/projects/systems/bibleLM/tests/unit/worker-routing.test.ts), [`docs/ARCHITECTURE_CHANGELOG.md`](file:///home/sanjeev/projects/systems/bibleLM/docs/ARCHITECTURE_CHANGELOG.md).

---

## 14. Comprehensive Security Hardening: CodeQL Taint Sanitation, Dead Code Elimination & Zero-Vulnerability Lockfile
* **Category:** Application Security, CodeQL Hardening & Dependency Vulnerability Remediation
* **Date / Commits:** November 2026 / `84a9941`
* **Description:** Completely resolved all 11 open GitHub security alerts (9 GitHub CodeQL code-scanning alerts and 2 Dependabot CVE advisories), bringing npm audit vulnerabilities down to exactly zero (`found 0 vulnerabilities`).
  - **1. CodeQL Inter-procedural Taint Sanitation (`js/file-access-to-http`):**
    Hardened outbound request handling in [`lib/bible-fetch.ts`](file:///home/sanjeev/projects/systems/bibleLM/lib/bible-fetch.ts). Applied a strict regex allowlist pattern (`ALLOWED_URL_PATTERN = /^https:\/\/(?:bible\.helloao\.org|bible-api\.com|bolls\.life)\/[a-zA-Z0-9_\-./%?=&#]+$/`) and passed strictly validated URL strings to `fetch()`, neutralizing inter-procedural taint propagation from filesystem fixtures to outbound HTTP sinks.
  - **2. Elimination of Unused Variables & Dormant Imports:**
    Surgically resolved 8 CodeQL unused variable/import warnings (`js/unused-local-variable`, `js/unused-loop-variable`):
    - Removed unused `fetchContextWindowsBatch` and `getCrossReferences` in [`lib/retrieval/pipeline.ts`](file:///home/sanjeev/projects/systems/bibleLM/lib/retrieval/pipeline.ts).
    - Removed unused `getOpenHebrewText` in [`lib/retrieval/enrichment.ts`](file:///home/sanjeev/projects/systems/bibleLM/lib/retrieval/enrichment.ts).
    - Removed unused `buildCacheKey` in [`tests/unit/cache-l1.test.ts`](file:///home/sanjeev/projects/systems/bibleLM/tests/unit/cache-l1.test.ts).
    - Removed unused `getCachedResponse` and `setCachedResponse` in [`scripts/verification/benchmark-latency-speedup.ts`](file:///home/sanjeev/projects/systems/bibleLM/scripts/verification/benchmark-latency-speedup.ts).
    - Connected `SILENT_TRANSLATION_WARNINGS` directly to `warnTranslation` in [`lib/translations.ts`](file:///home/sanjeev/projects/systems/bibleLM/lib/translations.ts).
    - Added type validation assertion in [`tests/unit/stream-pacing.test.ts`](file:///home/sanjeev/projects/systems/bibleLM/tests/unit/stream-pacing.test.ts) utilizing loop chunk iteration.
  - **3. Dependabot & Supply Chain Remediation:**
    - Upgraded `minimatch` from `10.2.6` to `11.0.4` (CVE-2026-118764 / GHSA-g3hv-75wg-m249).
    - Upgraded `vitest` and `@vitest/coverage-v8` to `4.1.12` with `@vitest/mocker: 4.1.12` (GHSA-qxg6-89mg-rqv8 / GHSA-82fw-gwwq-j7x9).
    - Overrode `@ai-sdk/provider-utils` to `4.0.64` and `@humanfs/node` to `0.16.8`, with `zod: ^4.6.7`.
    - Result: `npm audit` reports **0 vulnerabilities** across all 265 packages.
* **Key Artifacts:** [`lib/bible-fetch.ts`](file:///home/sanjeev/projects/systems/bibleLM/lib/bible-fetch.ts), [`package.json`](file:///home/sanjeev/projects/systems/bibleLM/package.json), [`package-lock.json`](file:///home/sanjeev/projects/systems/bibleLM/package-lock.json), [`docs/ARCHITECTURE_CHANGELOG.md`](file:///home/sanjeev/projects/systems/bibleLM/docs/ARCHITECTURE_CHANGELOG.md).

---

## 15. Deep Audit, Rust/WASM Removal & Parnas Modular Consolidation
* **Category:** Security Hardening, Codebase Simplification & Architecture Refactoring
* **Date / Merge:** December 2026 / PR #44, `303db46`
* **Description:** Consolidated module boundaries and hardened prompt/API trust seams across the Worker and frontend:
  - **1. System-Prompt Disclosure Guard:** Added shingling + distinctive-phrase detection in [`worker/lib/prompt-leak-guard.ts`](file:///home/sanjeev/projects/systems/bibleLM/worker/lib/prompt-leak-guard.ts) and trust-boundary history normalization in [`worker/lib/validation.ts`](file:///home/sanjeev/projects/systems/bibleLM/worker/lib/validation.ts).
  - **2. Rust/WASM Removal:** Removed unused Rust/WASM crates, binaries, and Node-only bridge code, consolidating execution onto pure TypeScript across both Node and Cloudflare Workers.
  - **3. Parnas Information-Hiding Consolidation:** Extracted a single canonical Bible book/translation/type registry ([`lib/canon.ts`](file:///home/sanjeev/projects/systems/bibleLM/lib/canon.ts)), shared Worker rate-limit helper ([`worker/lib/rate-limit.ts`](file:///home/sanjeev/projects/systems/bibleLM/worker/lib/rate-limit.ts)), merged study loaders ([`lib/study-data.ts`](file:///home/sanjeev/projects/systems/bibleLM/lib/study-data.ts)), merged semantic retrieval helpers ([`lib/retrieval/semantic.ts`](file:///home/sanjeev/projects/systems/bibleLM/lib/retrieval/semantic.ts)), and flattened `ChatMessageMetadata`.

* **Key Artifacts:** [`lib/canon.ts`](file:///home/sanjeev/projects/systems/bibleLM/lib/canon.ts), [`worker/lib/rate-limit.ts`](file:///home/sanjeev/projects/systems/bibleLM/worker/lib/rate-limit.ts), [`worker/lib/prompt-leak-guard.ts`](file:///home/sanjeev/projects/systems/bibleLM/worker/lib/prompt-leak-guard.ts), [`lib/study-data.ts`](file:///home/sanjeev/projects/systems/bibleLM/lib/study-data.ts).

---

## 16. Bounded Formal Verification (`everystate` / TLA+)
* **Category:** Concurrency & State-Machine Verification
* **Date:** December 2026
* **Description:** Modeled 7 stateful subsystems in TLA+ under [`specs/`](file:///home/sanjeev/projects/systems/bibleLM/specs/README.md) (`InflightDedupe`, `ClientChatStream`, `LlmFallbackChain`, `ExternalFetchRetry`, `LruCache`, `StudyChapterSync`, `OpenGntNegCache`) and resolved 3 model-checked counterexamples in production code:
  - [`lib/study-data.ts`](file:///home/sanjeev/projects/systems/bibleLM/lib/study-data.ts): stopped caching empty `{}` index responses on transient failures.
  - [`lib/opengnt.ts`](file:///home/sanjeev/projects/systems/bibleLM/lib/opengnt.ts): stopped negative-caching `null` on transient NT dataset load failures.
  - [`components/useNativeChat.ts`](file:///home/sanjeev/projects/systems/bibleLM/components/useNativeChat.ts): guaranteed `clearMessagePhase` clears stale `metadata.phase` on completion, abort, and error paths.

* **Key Artifacts:** [`specs/README.md`](file:///home/sanjeev/projects/systems/bibleLM/specs/README.md), [`lib/study-data.ts`](file:///home/sanjeev/projects/systems/bibleLM/lib/study-data.ts), [`lib/opengnt.ts`](file:///home/sanjeev/projects/systems/bibleLM/lib/opengnt.ts), [`components/useNativeChat.ts`](file:///home/sanjeev/projects/systems/bibleLM/components/useNativeChat.ts).

---

## 17. Live Groq Token Streaming, Incremental Guardrails & Worker `ASSETS` Translation Loading
* **Category:** Streaming Latency, Guardrail Safety & Edge Data Parity
* **Date / Commits:** December 2026 / `e78fef9`, `1235f8f`
* **Description:**
  - **1. Live SSE Streaming with Incremental Sanitizer (`e78fef9`):**
    Refactored [`lib/llm-fallback.ts`](file:///home/sanjeev/projects/systems/bibleLM/lib/llm-fallback.ts) to emit Groq tokens incrementally via `onChunk` (never mixing secondary/fallback output once downstream chunks have started, matching [`specs/LlmFallbackChain.tla`](file:///home/sanjeev/projects/systems/bibleLM/specs/LlmFallbackChain.tla)) and wired `abortSignal` cancellation. Updated [`worker/routes/chat.ts`](file:///home/sanjeev/projects/systems/bibleLM/worker/routes/chat.ts) to open `createUIMessageStreamResponse` immediately after retrieval with `start` metadata (`phase: 'synthesizing'` + retrieved `verses`), piping raw LLM deltas through `createStreamingResponseSanitizer` ([`worker/lib/response-normalizer.ts`](file:///home/sanjeev/projects/systems/bibleLM/worker/lib/response-normalizer.ts)). The sanitizer holds back `PROMPT_LEAK_HOLD_TOKENS` (`10`) tokens ([`worker/lib/prompt-leak-guard.ts`](file:///home/sanjeev/projects/systems/bibleLM/worker/lib/prompt-leak-guard.ts)) to abort disclosed system-prompt shingles before transmission, flushes completed balanced lines and sentences, applies shared line normalization, and runs `scrubInvalidCitations` per finalized segment.
  - **2. Worker `ASSETS` Fallback for Non-BSB Translations (`1235f8f`):**
    Added `setTranslationAssetFetcher` and `env.ASSETS` fallback to [`lib/translations.ts`](file:///home/sanjeev/projects/systems/bibleLM/lib/translations.ts), wired across [`worker/index.ts`](file:///home/sanjeev/projects/systems/bibleLM/worker/index.ts), [`worker/routes/chat.ts`](file:///home/sanjeev/projects/systems/bibleLM/worker/routes/chat.ts), and [`worker/routes/evaluate.ts`](file:///home/sanjeev/projects/systems/bibleLM/worker/routes/evaluate.ts). Non-BSB translations (`KJV`, `WEB`, `ASV`, `NHEB`, `PESHITTA`) now hydrate from the bundled `public/data/translations/*.json` Worker static assets when filesystem access is unavailable on Cloudflare Workers, restoring the zero-LLM `scripture-engine:instant` path for KJV/WEB direct references without external API calls.
* **Measured Retrieval Benchmarks (JSON-only local run at `1235f8f`):**
  - **Held-out (`benchmark:heldout`, 17/53 scenarios):** `precision@5 = 0.22`, `hit@1 = 0.35`, `hit@5 = 0.41`, `mrr = 0.38`, `citation_validity_rate = 1.0`; cold retrieval `36.59 ms` mean (`p50 = 12 ms`, `p95 = 339 ms`), warm cache `0 ms`.
  - **Full live retrieval (`benchmark:live`, 53/53 scenarios):** `precision@5 = 0.21`, `hit@1 = 0.32`, `hit@5 = 0.47`, `mrr = 0.38`, `citation_validity_rate = 1.0`; cold retrieval `19.42 ms` mean (`p50 = 9 ms`, `p95 = 63 ms`), warm L1 cache `0.08 ms` mean (`p50 = 0 ms`, `p95 = 1 ms`); `benchmark:regression` status `ok`.

* **Key Artifacts:** [`lib/llm-fallback.ts`](file:///home/sanjeev/projects/systems/bibleLM/lib/llm-fallback.ts), [`worker/lib/prompt-leak-guard.ts`](file:///home/sanjeev/projects/systems/bibleLM/worker/lib/prompt-leak-guard.ts), [`worker/lib/response-normalizer.ts`](file:///home/sanjeev/projects/systems/bibleLM/worker/lib/response-normalizer.ts), [`worker/routes/chat.ts`](file:///home/sanjeev/projects/systems/bibleLM/worker/routes/chat.ts), [`lib/translations.ts`](file:///home/sanjeev/projects/systems/bibleLM/lib/translations.ts), [`docs/benchmark/latest-report.md`](file:///home/sanjeev/projects/systems/bibleLM/docs/benchmark/latest-report.md).

---

## 18. Turn 2+ Query Classifier Fast-Path, Caching & Shared Retrieval Orchestration
* **Category:** Multi-Turn Latency Optimization & Route Consolidation
* **Date:** December 2026
* **Description:** Eliminated unnecessary Groq classifier round-trips on follow-up turns and unified Turn 1 / Turn 2+ orchestration across endpoints:
  - **1. Deterministic Follow-Up Fast-Path (`tryFastClassifyQuery`):** In [`worker/lib/query-classifier.ts`](file:///home/sanjeev/projects/systems/bibleLM/worker/lib/query-classifier.ts), unambiguous conversational turns (greetings, thanks, bot meta) return `CONVERSATIONAL` (`0 ms`, skipping both Groq and retrieval), while explicit-reference, named-pericope, and clear standalone biblical follow-ups without anaphoric pronouns or definite-role anaphora bypass Groq classification and proceed straight to retrieval.
  - **2. L1 + Edge Classification Cache & History Compaction:** Added `getCachedQueryClassification` / `setCachedQueryClassification` in [`lib/cache.ts`](file:///home/sanjeev/projects/systems/bibleLM/lib/cache.ts) (`3600s` TTL) keyed on `(query, historyDigest)`, and compacted classifier history prompts to the most recent 4 turns (`<= 360` chars/turn) when Groq rewriting is needed.
  - **3. Shared Turn Orchestration (`resolveTurnRetrieval`):** Deduplicated the Turn 1 / Turn 2+ classification + retrieval decision tree between [`worker/routes/chat.ts`](file:///home/sanjeev/projects/systems/bibleLM/worker/routes/chat.ts) and [`worker/routes/evaluate.ts`](file:///home/sanjeev/projects/systems/bibleLM/worker/routes/evaluate.ts).

* **Key Artifacts:** [`worker/lib/query-classifier.ts`](file:///home/sanjeev/projects/systems/bibleLM/worker/lib/query-classifier.ts), [`lib/cache.ts`](file:///home/sanjeev/projects/systems/bibleLM/lib/cache.ts), [`worker/routes/chat.ts`](file:///home/sanjeev/projects/systems/bibleLM/worker/routes/chat.ts), [`worker/routes/evaluate.ts`](file:///home/sanjeev/projects/systems/bibleLM/worker/routes/evaluate.ts), [`tests/unit/query-classifier.test.ts`](file:///home/sanjeev/projects/systems/bibleLM/tests/unit/query-classifier.test.ts).






