/**
 * Lexical search, hybrid search, TSK cross-reference expansion, and
 * all retrieval debug/diagnostics infrastructure.
 */

import fs from 'fs';
import path from 'path';
import { BM25Engine } from './bm25';
import { ENABLE_RETRIEVAL_DEBUG, ENABLE_SEMANTIC_RERANKER, ENABLE_TSK_EXPANSION_GATING } from '../feature-flags';
import type { VerseContext } from '../bible-fetch';
import type { NegationHint } from '../query-utils';
import {
  RETRIEVAL_CONFIG,
  type VerseResult,
  type RankedVerse,
  type RetrievalDebugState,
  type RetrievalCandidateDiagnostics,
  type RetrievalStageTrace,
  type RetrievalConfidenceDiagnostics,
  type TskExpansionDecision,
  TSK_CONFIG,
} from './types';
import { expandTheologicalQuery } from './synonyms';
import { searchSemanticCandidates } from './semantic';
import type { WorkersAiBinding } from './reranker';
import { tokenizeFallbackQuery } from './verse-utils';
import { searchTursoFts } from './turso-fts';

async function searchLexical(query: string, topK: number): Promise<VerseResult[]> {
  try {
    const ftsHits = await searchTursoFts(query, topK);
    if (ftsHits && ftsHits.length > 0) {
      return ftsHits;
    }
  } catch (err) {
    console.warn('[retrieval] Turso FTS search failed, falling back to local BM25:', err);
  }
  const engine = await getBM25Engine();
  return engine.search(query, topK).map((h) => ({ verseId: h.doc.id, score: h.score }));
}

let bm25Engine: BM25Engine | null = null;
let bm25EnginePromise: Promise<BM25Engine> | null = null;

export async function getBM25Engine(): Promise<BM25Engine> {
  if (bm25Engine) return bm25Engine;
  if (!bm25EnginePromise) {
    bm25EnginePromise = (async () => {
      let engine: BM25Engine;
      try {
        // PERF FIX: Only load bm25-state.json (term frequencies, doc lengths).
        // We deliberately do NOT import bible-full-index.json here — that file is
        // ~50MB of verse text and forces V8 to synchronously parse megabytes of
        // JSON into the heap on every cold start, adding 300-800ms of latency.
        //
        // The BM25 engine needs doc text only for the phrase-boost regex pass,
        // which now runs against a Top-100 window (see bm25.ts). We reconstruct
        // a minimal doc map from the state's docLengths keys so the engine is
        // structurally valid. Actual verse text for final results is resolved
        // via fetchVersesByIds() in verse-fetch.ts (which uses a static bundled
        // import — handled once by the Next.js bundler, not on every cold start).
        const statePath = path.join(process.cwd(), 'data', 'bm25-state.json');
        let state: any = null;
        if (fs.existsSync(statePath)) {
          state = JSON.parse(await fs.promises.readFile(statePath, 'utf8'));
        }
        if (!state) {
          throw new Error('bm25-state.json not available');
        }

        engine = BM25Engine.createFromState(state, undefined, {
          k1: RETRIEVAL_CONFIG.bm25.k1,
          b: RETRIEVAL_CONFIG.bm25.b,
          phraseBoost: RETRIEVAL_CONFIG.bm25.phraseBoost,
        });
        console.log('[retrieval] BM25 engine hydrated from pre-computed state (lean cold-start path).');
      } catch (e) {
        console.warn('[retrieval] No BM25 state found, falling back to full in-memory index...');
        // Full-index fallback: only executed when bm25-state.json is missing in Node/local dev.
        const fullIndexPath = path.join(process.cwd(), 'data', 'bible-full-index.json');
        const raw = await fs.promises.readFile(fullIndexPath, 'utf8');
        const bibleIndexData = JSON.parse(raw);
        const BIBLE_INDEX = bibleIndexData as Record<string, { text: string }>;
        engine = await BM25Engine.createFromIndex(BIBLE_INDEX, {
          k1: RETRIEVAL_CONFIG.bm25.k1,
          b: RETRIEVAL_CONFIG.bm25.b,
          phraseBoost: RETRIEVAL_CONFIG.bm25.phraseBoost,
        });
      }

      bm25Engine = engine;
      return engine;
    })();
  }
  return bm25EnginePromise;
}




// ---------------------------------------------------------------------------
// Retrieval debug state
// ---------------------------------------------------------------------------

export function createRetrievalDebugState(): RetrievalDebugState {
  return {
    candidateTraces: new Map(),
    decisionTraceByReference: new Map(),
    stageTraces: [],
    hybridTopKRefs: [],
    topicGuardStageLogged: false,
    curationStageLogged: false,
  };
}

export function addRetrievalStageTrace(
  debugState: RetrievalDebugState | undefined,
  trace: RetrievalStageTrace
): void {
  if (!debugState) return;
  debugState.stageTraces.push(trace);
}

export function addDecisionTrace(
  debugState: RetrievalDebugState | undefined,
  reference: string,
  trace: string
): void {
  if (!debugState) return;
  const traces = debugState.decisionTraceByReference.get(reference) || [];
  traces.push(trace);
  debugState.decisionTraceByReference.set(reference, traces);
}

export function getCandidateDecisionTrace(debugState: RetrievalDebugState, reference: string): string[] {
  const traces = [...(debugState.decisionTraceByReference.get(reference) || [])];
  if (!traces.some((t) => t.startsWith('topic_guard:'))) {
    traces.push(debugState.topicGuardStageLogged ? 'topic_guard:unchanged' : 'topic_guard:not_invoked');
  }
  if (!traces.some((t) => t.startsWith('curation:'))) {
    traces.push(debugState.curationStageLogged ? 'curation:unchanged' : 'curation:not_invoked');
  }
  return traces;
}

export function getFinalSelectionTrace(debugState: RetrievalDebugState, reference: string): string[] {
  const traces = getCandidateDecisionTrace(debugState, reference);
  const candidate = debugState.candidateTraces.get(reference);
  if (candidate?.final_rank) {
    traces.unshift(`hybrid_final_rank:${candidate.final_rank}`);
  } else if (debugState.hybridTopKRefs.length > 0) {
    traces.unshift('selected_outside_hybrid_ranked_candidates');
  } else {
    traces.unshift('selected_without_hybrid_candidates');
  }
  return traces;
}

// ---------------------------------------------------------------------------
// Confidence diagnostics
// ---------------------------------------------------------------------------

function roundRetrievalDiagnostic(value: number): number {
  return Number(value.toFixed(6));
}

function fuseWithRrf(lexical: RankedVerse[], semantic: RankedVerse[], rrfK: number): RankedVerse[] {
  const lexicalById = new Map(lexical.map((hit) => [hit.verseId.trim().toUpperCase(), hit]));
  const semanticById = new Map(semantic.map((hit) => [hit.verseId.trim().toUpperCase(), hit]));
  const lexicalRanks = new Map(lexical.map((hit, index) => [hit.verseId.trim().toUpperCase(), index + 1]));
  const semanticRanks = new Map(semantic.map((hit, index) => [hit.verseId.trim().toUpperCase(), index + 1]));
  const verseIds = new Set([...lexicalById.keys(), ...semanticById.keys()]);

  return Array.from(verseIds, (verseId) => {
    const lexicalHit = lexicalById.get(verseId);
    const semanticHit = semanticById.get(verseId);
    const lexicalRank = lexicalRanks.get(verseId) ?? 0;
    const semanticRank = semanticRanks.get(verseId) ?? 0;
    return {
      ...(lexicalHit ?? semanticHit!),
      rankLexical: lexicalHit?.rankLexical ?? Number.MAX_SAFE_INTEGER,
      score:
        (lexicalRank ? 1 / (rrfK + lexicalRank) : 0) +
        (semanticRank ? 1 / (rrfK + semanticRank) : 0),
    };
  }).sort((a, b) => b.score - a.score || a.verseId.localeCompare(b.verseId));
}

function computeRetrievalEntropy(scored: RankedVerse[]): number {
  if (scored.length <= 1) return 0;
  const totalScore = scored.reduce((sum, hit) => sum + hit.score, 0);
  if (totalScore <= 0) return 0;

  let entropy = 0;
  for (const hit of scored) {
    const probability = hit.score / totalScore;
    if (probability <= 0) continue;
    entropy -= probability * Math.log2(probability);
  }
  const maxEntropy = Math.log2(scored.length);
  return maxEntropy <= 0 ? 0 : entropy / maxEntropy;
}

function buildRetrievalConfidenceDiagnostics(scored: RankedVerse[]): RetrievalConfidenceDiagnostics {
  const topScores = scored.slice(0, 5).map((hit) => hit.score);
  const top1Score = topScores[0] ?? 0;
  const top5Floor = topScores[topScores.length - 1] ?? top1Score;
  return {
    top1_score: roundRetrievalDiagnostic(top1Score),
    top5_score_range: roundRetrievalDiagnostic(top1Score - top5Floor),
    retrieval_entropy: roundRetrievalDiagnostic(computeRetrievalEntropy(scored)),
    candidate_count: scored.length,
  };
}

function logRetrievalConfidenceDiagnostics(
  scored: RankedVerse[],
  options?: { domain?: string; translation?: string }
): void {
  console.info(JSON.stringify({
    event: 'retrieval_confidence',
    translation: options?.translation || 'BSB',
    domain: options?.domain || 'general',
    metrics: buildRetrievalConfidenceDiagnostics(scored),
  }));
}

export function logRetrievalDiagnostics(
  debugState: RetrievalDebugState,
  options: { translation: string; domain: string; topK: number; finalVerses: VerseContext[] }
): void {
  if (!debugState.topicGuardStageLogged) {
    addRetrievalStageTrace(debugState, { stage: 'topic_guard', action: 'not_invoked', source: 'hybrid' });
  }
  if (!debugState.curationStageLogged) {
    addRetrievalStageTrace(debugState, { stage: 'curation', action: 'not_invoked', source: 'hybrid' });
  }

  const candidates = Array.from(debugState.candidateTraces.values())
    .sort((l, r) => (l.final_rank ?? Number.MAX_SAFE_INTEGER) - (r.final_rank ?? Number.MAX_SAFE_INTEGER))
    .map((candidate) => ({
      ...candidate,
      decision_trace: getCandidateDecisionTrace(debugState, candidate.reference),
    }));

  const finalSelection = options.finalVerses.map((verse, index) => ({
    reference: verse.reference,
    output_rank: index + 1,
    decision_trace: getFinalSelectionTrace(debugState, verse.reference),
  }));

  console.info(JSON.stringify({
    event: 'retrieval_diagnostics',
    translation: options.translation,
    domain: options.domain,
    topK: options.topK,
    candidates,
    stage_traces: debugState.stageTraces,
    final_selection: finalSelection,
  }));
}

// ---------------------------------------------------------------------------
// clampTopK
// ---------------------------------------------------------------------------

export function clampTopK(topK?: number): number {
  const desired = Number.isFinite(topK) ? Math.floor(topK as number) : RETRIEVAL_CONFIG.finalCandidateWindow.default;
  return Math.min(
    Math.max(desired, RETRIEVAL_CONFIG.finalCandidateWindow.min),
    RETRIEVAL_CONFIG.finalCandidateWindow.max
  );
}

const WHITESPACE_SPLIT_RE = /\s+/;

// ---------------------------------------------------------------------------
// Hybrid search combines BM25 with optional Turso vector candidates.
// ---------------------------------------------------------------------------

export async function hybridSearch(
  query: string,
  options?: {
    topK?: number;
    translation?: string;
    negationHints?: NegationHint[];
    topicalExpansionMode?: boolean;
    aiBinding?: WorkersAiBinding | null;
  },
  debugState?: RetrievalDebugState
): Promise<VerseResult[]> {
  const topK = clampTopK(options?.topK);
  const translation = options?.translation || 'BSB';

  // Phase 2: Theological Query Expansion
  const expandedQuery = expandTheologicalQuery(query, {
    negationHints: options?.negationHints,
    maxSynonymsPerTerm: options?.topicalExpansionMode ? 2 : undefined,
  });
  const queryWordCount = query.trim().split(WHITESPACE_SPLIT_RE).filter(Boolean).length;
  const WORD_COUNT_GATE = 4;
  const semanticEligible =
    ENABLE_SEMANTIC_RERANKER &&
    queryWordCount >= WORD_COUNT_GATE &&
    typeof options?.aiBinding?.run === 'function';

  const bm25Hits = await searchLexical(expandedQuery, RETRIEVAL_CONFIG.bm25.candidateLimit);

  if (bm25Hits.length === 0 && !semanticEligible) {
    if (debugState) {
      addRetrievalStageTrace(debugState, { stage: 'bm25_search', action: 'no_match', query });
      debugState.hybridTopKRefs = [];
    }
    return [];
  }

  // Min-Max Normalization for BM25 scores
  const maxScore = bm25Hits[0]?.score ?? 0;
  const minScore = bm25Hits[bm25Hits.length - 1]?.score ?? maxScore;
  const scoreDiff = maxScore - minScore;

  const scored: RankedVerse[] = bm25Hits.map((hit, index) => ({
    verseId: hit.verseId,
    score: scoreDiff > 0 ? ((hit.score ?? 0) - minScore) / scoreDiff : (bm25Hits.length >= 3 ? 1 : 0.5),
    rankLexical: index + 1,
  }));

  // Use vector candidates only when the feature is enabled and BM25 is uncertain.
  const RELATIVE_GAP_THRESHOLD = 0.15;

  const normTop1 = scored[0]?.score ?? 0;                   // Already min-max normalised → [0, 1]
  const normTop5 = scored[Math.min(4, scored.length - 1)]?.score ?? normTop1;
  const relativeGap = bm25Hits.length < 3 ? 0 : (normTop1 - normTop5);

  let finalRanked = scored;
  let semanticTriggered = false;

  if (semanticEligible && (scored.length === 0 || relativeGap < RELATIVE_GAP_THRESHOLD)) {
    semanticTriggered = true;
    const semanticRanked = await searchSemanticCandidates(
      query,
      Math.max(topK, RETRIEVAL_CONFIG.bm25.candidateLimit),
      options?.aiBinding
    );
    if (semanticRanked.length > 0) {
      finalRanked = fuseWithRrf(scored, semanticRanked, RETRIEVAL_CONFIG.rrf.k);
    }
  }



  if (finalRanked.length === 0) {
    if (debugState) {
      addRetrievalStageTrace(debugState, { stage: 'hybrid_search', action: 'no_match', query });
      debugState.hybridTopKRefs = [];
    }
    return [];
  }

  if (debugState) {
    addRetrievalStageTrace(debugState, {
      stage: 'bm25_search', action: scored.length > 0 ? 'applied' : 'no_match', query,
      candidate_count: scored.length, limit: RETRIEVAL_CONFIG.bm25.candidateLimit,
      semantic_triggered: semanticTriggered,
    });

    finalRanked.forEach((hit, index) => {

      debugState.candidateTraces.set(hit.verseId, {
        reference: hit.verseId,
        lexical_rank: hit.rankLexical < Number.MAX_SAFE_INTEGER ? hit.rankLexical : null,
        final_score: roundRetrievalDiagnostic(hit.score),
        final_rank: index < topK ? index + 1 : null,
      });
    });
  }

  if (ENABLE_RETRIEVAL_DEBUG) {
    logRetrievalConfidenceDiagnostics(scored, { translation });
  }

  const finalHits = finalRanked.slice(0, topK);

  if (debugState) {
    debugState.hybridTopKRefs = finalHits.map((hit) => hit.verseId);
  }

  return finalHits.map((hit) => ({
    verseId: hit.verseId,
    score: hit.score,
    ...(typeof hit.semanticSimilarity === 'number' ? { semanticSimilarity: hit.semanticSimilarity } : {}),
  }));
}


function computeTskTopicalCoverage(query: string, verses: VerseContext[]): number {
  const tokens = tokenizeFallbackQuery(query);
  if (tokens.length === 0) return 1;
  const coveredTokens = tokens.filter((token) =>
    verses.some((verse) => verse.text.toLowerCase().includes(token))
  );
  return coveredTokens.length / tokens.length;
}

export function buildTskExpansionDecision(query: string, coreVerses: VerseContext[]): TskExpansionDecision {
  const coreVerseCount = coreVerses.length;
  const topicalCoverage = Number(computeTskTopicalCoverage(query, coreVerses).toFixed(6));
  const countConfidence = TSK_CONFIG.MIN_CORE_VERSE_COUNT > 0
    ? Math.min(coreVerseCount / TSK_CONFIG.MIN_CORE_VERSE_COUNT, 1)
    : 1;
  const retrievalConfidence = Number(((countConfidence + topicalCoverage) / 2).toFixed(6));
  const metrics = { core_verse_count: coreVerseCount, topical_coverage: topicalCoverage, retrieval_confidence: retrievalConfidence };

  if (!ENABLE_TSK_EXPANSION_GATING) return { shouldExpand: true, reason: 'gating_disabled', metrics };
  if (coreVerseCount < TSK_CONFIG.MIN_CORE_VERSE_COUNT) return { shouldExpand: true, reason: 'insufficient_core_verses', metrics };
  if (topicalCoverage < TSK_CONFIG.MIN_TOPICAL_COVERAGE) return { shouldExpand: true, reason: 'insufficient_topical_coverage', metrics };
  if (retrievalConfidence < TSK_CONFIG.MIN_RETRIEVAL_CONFIDENCE) return { shouldExpand: true, reason: 'low_retrieval_confidence', metrics };
  return { shouldExpand: false, reason: 'strong_primary_evidence', metrics };
}
