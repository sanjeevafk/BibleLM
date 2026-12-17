/**
 * Main retrieval orchestrator.
 * Coordinates: cache → query classification → direct refs → hybrid search
 * → API fallback → topic guards → enrichment → cache write.
 */

import { getCachedRetrievalContext, setCachedRetrievalContext } from '../cache';
import { classifyAndExpand, decomposeQuery } from '../query-utils';
import { getCrossReferencesBatch } from '../datasets/tsk';
import {
  ENABLE_DETERMINISTIC_RERANKER,
  ENABLE_GRAPH_RAG,
  ENABLE_NEURAL_RERANK,
  ENABLE_PASSAGE_RETRIEVAL,
  ENABLE_RETRIEVAL_DEBUG,
  ENABLE_TSK_CLUSTER_BOOST,
  ENABLE_TOPIC_RETRIEVAL_BOOST,
} from '../feature-flags';
import { ensureDbReady, getDbPool } from '../db';
import type { VerseContext } from '../bible-fetch';
import {
  CONTEXT_CACHE_VERSION,
  RETRIEVAL_ENRICHMENT_LIMITS,
  RETRIEVAL_SCORE_WEIGHTS,
} from './types';
import type { RankedVerse, RetrievalInstrumentation, VerseResult } from './types';
import { shouldRerank, rerankCandidates, RERANK_MAX_CANDIDATES } from './reranker';
import type { WorkersAiBinding } from './reranker';
import { cloneVerses, normalizeVerses, dedupeByVerseId, escapeLikePattern, parseReferenceKey } from './verse-utils';
import { applyTopicGuards, applyCuratedTopicalLists } from './topic-guards';
import { rustGraphExpand as graphRagExpand } from '../rust-bridge';
import {
  hybridSearch,
  clampTopK,
  createRetrievalDebugState,
  addRetrievalStageTrace,
  addDecisionTrace,
  logRetrievalDiagnostics,
} from './search';
import {
  fetchPassageWindowCandidates,
  mergeOverlappingPassages,
  fetchVersesByIds,
  attachIndexedOriginals,
  applyTranslationOverride,
  retrieveContextViaApis,
  extractDirectReferences,
} from './verse-fetch';
import { enrichOriginalLanguages } from './enrichment';
import { matchPericopes, expandPericopeVerseIds } from './pericopes';
import { TSK_CONFIG } from './types';
import { detectMatchedTopics, isLowRetrievalConfidence } from './semantic-gate';

const DEEP_MORPHOLOGY_QUERY_REGEX =
  /\b(hebrew|greek|aramaic|strong'?s?|morpholog|lemma|root\s*word|etymolog|original\s*(language|text|word)|interlinear|lexic|word\s*study|literal\s*meaning|translation\s*nuance)\b/i;

function buildContextCacheVersion(): string {
  const flagBits = [
    ENABLE_DETERMINISTIC_RERANKER ? '1' : '0',
    ENABLE_GRAPH_RAG ? '1' : '0',
    ENABLE_NEURAL_RERANK ? '1' : '0',
    ENABLE_PASSAGE_RETRIEVAL ? '1' : '0',
    ENABLE_TSK_CLUSTER_BOOST ? '1' : '0',
    ENABLE_TOPIC_RETRIEVAL_BOOST ? '1' : '0',
  ].join('');
  return `${CONTEXT_CACHE_VERSION}:${flagBits}`;
}

type VerseMetadataRecord = {
  verseId?: string;
  confidence?: number;
};
type TopicDatasetItem = {
  id: string;
  label: string;
  synonyms: string[];
};
type VerseTopicAssignment = { id: string; confidence: number };
type VerseTopicRecord = { verseId: string; topics: VerseTopicAssignment[] };

let verseMetadataByIdPromise: Promise<Map<string, number>> | null = null;
let topicDatasetPromise: Promise<TopicDatasetItem[] | null> | null = null;
let verseTopicDatasetPromise: Promise<Map<string, Map<string, number>> | null> | null = null;

const MAX_CLUSTER_CANDIDATES = 8;
const MAX_CLUSTER_MEMBERS_CONSIDERED = 12;
const MAX_CLUSTER_BOOST_APPLIED = 5;
const CLUSTER_LIKE_TOKEN_LIMIT = 4;

async function getVerseMetadataConfidenceMap(): Promise<Map<string, number>> {
  if (!verseMetadataByIdPromise) {
    verseMetadataByIdPromise = (async () => {
      try {
        const raw = (await import('../../data/verse-metadata.json')).default as VerseMetadataRecord[] | Record<string, VerseMetadataRecord>;
        const map = new Map<string, number>();
        const records = Array.isArray(raw) ? raw : Object.values(raw);
        for (const value of records) {
          const verseId = value?.verseId?.trim().toUpperCase();
          if (!verseId) continue;
          const confidence = typeof value.confidence === 'number' ? value.confidence : 0.5;
          map.set(verseId, Math.max(0, Math.min(1, confidence)));
        }
        return map;
      } catch (error) {
        verseMetadataByIdPromise = null;
        console.warn('Failed to load verse metadata confidence map; continuing without metadata signal', error);
        return new Map<string, number>();
      }
    })();
  }
  return verseMetadataByIdPromise;
}

async function getTopicDataset(): Promise<TopicDatasetItem[] | null> {
  if (!topicDatasetPromise) {
    topicDatasetPromise = (async () => {
      try {
        const raw = (await import('../../data/topics.json')).default as { items?: TopicDatasetItem[] };
        const items = Array.isArray(raw?.items) ? raw.items : [];
        return items.map((item) => ({
          id: String(item.id || '').trim().toLowerCase(),
          label: String(item.label || '').trim(),
          synonyms: Array.isArray(item.synonyms) ? item.synonyms.map((s) => String(s).trim()) : [],
        })).filter((item) => item.id.length > 0);
      } catch (error) {
        topicDatasetPromise = null;
        console.warn('[retrieval] topics.json missing/invalid; topic boost disabled.', error);
        return null;
      }
    })();
  }
  return topicDatasetPromise;
}

async function getVerseTopicDataset(): Promise<Map<string, Map<string, number>> | null> {
  if (!verseTopicDatasetPromise) {
    verseTopicDatasetPromise = (async () => {
      try {
        const raw = (await import('../../data/verse-topics.json')).default as { items?: VerseTopicRecord[] };
        const items = Array.isArray(raw?.items) ? raw.items : [];
        const index = new Map<string, Map<string, number>>();
        for (let i = 0; i < items.length; i++) {
          const item = items[i];
          if (!item.verseId || !item.topics) continue;
          const rec = new Map<string, number>();
          for (let j = 0; j < item.topics.length; j++) {
            const t = item.topics[j];
            if (t.id && typeof t.confidence === 'number') {
              rec.set(t.id.toLowerCase(), t.confidence);
            }
          }
          index.set(item.verseId.toUpperCase(), rec);
        }
        return index;
      } catch (error) {
        verseTopicDatasetPromise = null;
        console.warn('[retrieval] verse-topics.json missing/invalid; topic boost disabled.', error);
        return null;
      }
    })();
  }
  return verseTopicDatasetPromise;
}

// tokenize is also used in getClusterBoostScores below.
const TOKENIZE_SPLIT_RE = /[^a-z0-9]+/;

function tokenize(text: string): string[] {
  return text.toLowerCase().split(TOKENIZE_SPLIT_RE).filter((t) => t.length >= 3);
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

type TskClusterRow = {
  members: string[];
  vote_total: number;
};

async function getClusterBoostScores(normalizedQuery: string): Promise<Map<string, number>> {
  if (!ENABLE_TSK_CLUSTER_BOOST) return new Map<string, number>();

  const tokens = Array.from(new Set(tokenize(normalizedQuery))).slice(0, CLUSTER_LIKE_TOKEN_LIMIT);
  if (tokens.length === 0) return new Map<string, number>();

  try {
    await ensureDbReady();
    const pool = getDbPool();
    if (!pool) return new Map<string, number>();

    // pg uses $1,$2 placeholders (not `?`). Escape LIKE wildcards so user
    // tokens containing %/_ match literally.
    const likeClauses = tokens.map((_, idx) => `label LIKE $${idx + 1} ESCAPE '\\'`).join(' OR ');
    const sql = `
      SELECT members, vote_total
      FROM tsk_clusters
      WHERE ${likeClauses}
      ORDER BY vote_total DESC
      LIMIT $${tokens.length + 1}
    `;
    const params = [...tokens.map((token) => `%${escapeLikePattern(token)}%`), MAX_CLUSTER_CANDIDATES];
    const result = await pool.query<{ members: string | null; vote_total: number | null }>(sql, params);
    const rows = result.rows;

    const verseScores = new Map<string, number>();
    for (const row of rows) {
      if (verseScores.size >= MAX_CLUSTER_BOOST_APPLIED) break;
      const rawMembers = typeof row.members === 'string' ? row.members : '';
      let parsed: unknown;
      try {
        parsed = JSON.parse(rawMembers);
      } catch {
        parsed = [];
      }
      const cluster: TskClusterRow = {
        members: Array.isArray(parsed) ? parsed.map((item) => String(item).trim().toUpperCase()).filter(Boolean) : [],
        vote_total: typeof row.vote_total === 'number' ? row.vote_total : 0,
      };
      if (cluster.members.length === 0 || cluster.vote_total <= 0) continue;
      const clusterSignal = clamp01(cluster.vote_total / 250);
      for (const verseId of cluster.members.slice(0, MAX_CLUSTER_MEMBERS_CONSIDERED)) {
        if (verseScores.size >= MAX_CLUSTER_BOOST_APPLIED && !verseScores.has(verseId)) break;
        const existing = verseScores.get(verseId) ?? 0;
        if (clusterSignal > existing) verseScores.set(verseId, clusterSignal);
      }
    }
    return verseScores;
  } catch (error) {
    console.warn('[retrieval] cluster boost unavailable; continuing without cluster signal.', error);
    return new Map<string, number>();
  }
}

function buildPassageSignalScores(
  mergedPassages: Awaited<ReturnType<typeof fetchPassageWindowCandidates>>
): Map<string, number> {
  const passageScores = new Map<string, number>();
  for (const candidate of mergedPassages.slice(0, RETRIEVAL_ENRICHMENT_LIMITS.maxPassageCandidates)) {
    const score = clamp01(candidate.score);
    for (const verseId of candidate.verseIds) {
      const normalized = verseId.trim().toUpperCase();
      if (!normalized) continue;
      const prev = passageScores.get(normalized) ?? 0;
      if (score > prev) passageScores.set(normalized, score);
    }
  }
  return passageScores;
}

// detectMatchedTopics is now in ./semantic-gate.ts.
// Delegating to it via a thin wrapper that fetches the topic dataset first.
async function detectMatchedTopicsWithDataset(
  normalizedQuery: string,
  aiBinding?: WorkersAiBinding | null
): Promise<Set<string>> {
  const topics = await getTopicDataset();
  if (!topics) return new Set();
  return detectMatchedTopics(normalizedQuery, topics, aiBinding);
}

// Exported for offline quality audits (lets harnesses replay the fused
// ranking without running the full fetch/enrich pipeline).
export async function applyDeterministicReranker(
  candidates: Array<{ verseId: string; score?: number; semanticSimilarity?: number }>,
  directRefIds: string[],
  topK: number,
  debugState: ReturnType<typeof createRetrievalDebugState> | undefined,
  matchedTopics?: Set<string>,
  clusterScores?: Map<string, number>,
  passageScores?: Map<string, number>
): Promise<Array<{ verseId: string; finalScore: number; semanticSimilarity?: number }>> {
  if (candidates.length === 0) return [];

  const directRefs = new Set(directRefIds.map((id) => id.trim().toUpperCase()));
  const primaryRefs = candidates.slice(0, topK).map((c) => c.verseId.trim().toUpperCase());
  const primaryRefSet = new Set(primaryRefs);
  const crossReferenceSet = new Set<string>();

  const [metadataConfidence, verseTopicDataset, crossReferenceMap] = await Promise.all([
    getVerseMetadataConfidenceMap(),
    matchedTopics && matchedTopics.size > 0 ? getVerseTopicDataset() : Promise.resolve(null),
    getCrossReferencesBatch(primaryRefs),
  ]);

  for (const refs of crossReferenceMap.values()) {
    for (const ref of refs) {
      const normalized = ref.reference.trim().toUpperCase();
      if (!normalized || primaryRefSet.has(normalized)) continue;
      crossReferenceSet.add(normalized);
    }
  }

  const fallbackBaseScore = (idx: number) => (candidates.length - idx) / candidates.length;

  const reranked = candidates
    .map((candidate, index) => {
      const verseId = candidate.verseId.trim().toUpperCase();
            const fusedScore = typeof candidate.score === 'number' ? candidate.score : fallbackBaseScore(index);
            const directReferenceSignal = directRefs.has(verseId) ? 1 : 0;
      const metadataSignal = clamp01(metadataConfidence.get(verseId) ?? 0.5);
      const crossReferenceSignal = crossReferenceSet.has(verseId) ? 1 : 0;
      const clusterSignal = clamp01(clusterScores?.get(verseId) ?? 0);
      const passageSignal = ENABLE_PASSAGE_RETRIEVAL ? clamp01(passageScores?.get(verseId) ?? 0) : 0;
      let topicSignal = 0;
      if (matchedTopics && matchedTopics.size > 0 && verseTopicDataset) {
        const assigned = verseTopicDataset.get(verseId);
        if (assigned) {
          for (const topicId of matchedTopics) {
            topicSignal = Math.max(topicSignal, clamp01(assigned.get(topicId) ?? 0));
          }
        }
      }
      // Canonical scoring formula for enriched retrieval signals:
      // final_score = fused_score
      //   + 0.15 * direct_reference_signal
      //   + 0.10 * metadata_confidence
      //   + 0.10 * topic_signal          (ENABLE_TOPIC_RETRIEVAL_BOOST)
      //   + 0.08 * passage_signal        (ENABLE_PASSAGE_RETRIEVAL)
      //   + 0.06 * cluster_signal        (ENABLE_TSK_CLUSTER_BOOST)
      //   + 0.05 * cross_reference_signal
      const finalScore =
        fusedScore +
        (RETRIEVAL_SCORE_WEIGHTS.directReference * directReferenceSignal) +
        (RETRIEVAL_SCORE_WEIGHTS.metadata * metadataSignal) +
        (RETRIEVAL_SCORE_WEIGHTS.topic * topicSignal) +
        (RETRIEVAL_SCORE_WEIGHTS.passage * passageSignal) +
        (RETRIEVAL_SCORE_WEIGHTS.cluster * clusterSignal) +
        (RETRIEVAL_SCORE_WEIGHTS.crossReference * crossReferenceSignal);

      if (debugState) {
        addDecisionTrace(
          debugState,
          verseId,
          `deterministic_reranker:fused=${fusedScore.toFixed(4)},direct=${directReferenceSignal.toFixed(1)},metadata=${metadataSignal.toFixed(4)},topic=${topicSignal.toFixed(4)},passage=${passageSignal.toFixed(4)},cluster=${clusterSignal.toFixed(4)},cross_ref=${crossReferenceSignal.toFixed(1)},final=${finalScore.toFixed(4)}`
        );
      }

      return {
        verseId,
        finalScore,
        ...(typeof candidate.semanticSimilarity === 'number'
          ? { semanticSimilarity: candidate.semanticSimilarity }
          : {}),
      };
    })
    .sort((a, b) => b.finalScore - a.finalScore);

  return reranked;
}
// ---------------------------------------------------------------------------
// TSK cross-reference expansion logic
// ---------------------------------------------------------------------------

async function getTskCrossReferences(
  primaryVerses: VerseContext[],
  translation: string
): Promise<VerseContext[]> {
  if (primaryVerses.length === 0) return [];

  const primaryRefs = new Set(
    primaryVerses.map((verse) => verse.reference.trim().toUpperCase()).filter(Boolean)
  );
  const targetVotes = new Map<string, number>();

  const crossReferenceMap = await getCrossReferencesBatch(Array.from(primaryRefs));

  for (const refs of crossReferenceMap.values()) {
    for (const ref of refs) {
      const votes = ref.votes ?? 0;
      const normalizedRef = ref.reference.trim().toUpperCase();
      if (votes <= 10 || primaryRefs.has(normalizedRef)) continue;
      const current = targetVotes.get(normalizedRef) ?? Number.NEGATIVE_INFINITY;
      if (votes > current) targetVotes.set(normalizedRef, votes);
    }
  }

  const targetRefs = Array.from(targetVotes.entries())
    .sort((l, r) => r[1] - l[1])
    .slice(0, 3)
    .map(([reference]) => reference);

  if (targetRefs.length === 0) return [];

  const crossRefVerses = await fetchVersesByIds(targetRefs, translation);
  return crossRefVerses.map((v: VerseContext) => ({ ...v, isCrossReference: true }));
}

function recordRetrievalMetric(
  instrumentation: RetrievalInstrumentation | undefined,
  metric: 'fetch_verses_db_ms' | 'fetch_verses_api_ms' | 'enrich_ms',
  startedAt: number
): void {
  instrumentation?.onMetric?.(metric, performance.now() - startedAt);
}

// isLowRetrievalConfidence is now in ./semantic-gate.ts.

export async function retrieveContextForQuery(
  query: string,
  translation: string,
  apiKey?: string,
  instrumentation?: RetrievalInstrumentation,
  options?: { aiBinding?: unknown }
): Promise<VerseContext[]> {
  const debugState = ENABLE_RETRIEVAL_DEBUG ? createRetrievalDebugState() : undefined;
  // Cloudflare env.AI binding, when the edge route provides one. Absent in
  // local dev/tests, where neural stages gracefully fall back.
  const rawBinding = options?.aiBinding as WorkersAiBinding | null | undefined;
  const aiBinding =
    rawBinding && typeof rawBinding.run === 'function' ? rawBinding : null;

  // Cache hit
  const contextCacheVersion = buildContextCacheVersion();
  const cached = await getCachedRetrievalContext({ query, translation, version: contextCacheVersion });
  if (cached) {
    return cloneVerses(cached);
  }

  const topK = clampTopK();
  const { domain, intent, expandedQuery, normalizedQuery, negationHints } = classifyAndExpand(query);
  const matchedPericopes = matchPericopes(query);
  const hasMatchedPericopes = matchedPericopes.length > 0;
  const directRefs = extractDirectReferences(normalizedQuery);
  const hasRangedDirectRefs = directRefs.some(
    (ref) => typeof ref.endVerse === 'number' && ref.endVerse > ref.verse
  );
  const directRefIds = directRefs
    .filter((ref) => !(typeof ref.endVerse === 'number' && ref.endVerse > ref.verse))
    .map((ref) => `${ref.book} ${ref.chapter}:${ref.verse}`);

  // Fast path: direct reference or verse explanation (only if NO named pericope matched)
  if (
    !hasRangedDirectRefs &&
    !hasMatchedPericopes &&
    (intent === 'DIRECT_REFERENCE' || intent === 'VERSE_EXPLANATION') &&
    directRefIds.length > 0
  ) {
    const exactVerses = await fetchVersesByIds(directRefIds.slice(0, topK), translation);
    let focusedVerses = exactVerses;

    if (intent === 'VERSE_EXPLANATION' && exactVerses.length > 0) {
      try {
        const tskVerses = await getTskCrossReferences(exactVerses, translation);
        focusedVerses = [...exactVerses, ...tskVerses];
      } catch (error) {
        console.warn('Explanation cross-reference retrieval failed; continuing with target verses only', error);
      }
    }

    attachIndexedOriginals(focusedVerses);
    const enrichStartedAt = performance.now();
    // Optimization #4: Selective Enrichment
    // Only enrich the focal target verses (exactVerses), not cross-references.
    await Promise.all([
      enrichOriginalLanguages(exactVerses),
      applyTranslationOverride(focusedVerses, translation),
    ]);
    recordRetrievalMetric(instrumentation, 'enrich_ms', enrichStartedAt);
    const deduped = dedupeByVerseId(focusedVerses);
    const normalized = normalizeVerses(deduped).slice(0, topK);
    await setCachedRetrievalContext({ query, translation, version: contextCacheVersion }, normalized).catch(
      (err) => console.warn('Failed to cache retrieval context', err)
    );
    return cloneVerses(normalized);
  }

  // Hybrid search path (with query decomposition for compound/comparison queries)
  const subQueries = decomposeQuery(query);
  const hybridSearchPromise: Promise<VerseResult[]> = subQueries.length > 1
    ? (async () => {
        const subResults = await Promise.all(
          subQueries.map((subQ) => {
            const { expandedQuery: subExpanded, negationHints: subNeg } = classifyAndExpand(subQ);
            return hybridSearch(
              subExpanded,
              { topK, translation, negationHints: subNeg, topicalExpansionMode: true, aiBinding },
              debugState
            );
          })
        );

        const scoreMap = new Map<string, { result: (typeof subResults)[0][0]; rrf: number }>();
        for (const resList of subResults) {
          resList.forEach((r, rank) => {
            const key = r.verseId.trim().toUpperCase();
            const prev = scoreMap.get(key);
            const rrfInc = 1 / (60 + rank + 1);
            if (prev) {
              prev.rrf += rrfInc;
            } else {
              scoreMap.set(key, { result: r, rrf: rrfInc });
            }
          });
        }
        return Array.from(scoreMap.values())
          .sort((a, b) => b.rrf - a.rrf)
          .slice(0, topK * 2)
          .map((entry) => ({ ...entry.result, score: entry.rrf }));
      })()
    : hybridSearch(
        expandedQuery,
        { topK, translation, negationHints, topicalExpansionMode: intent === 'TOPICAL_QUERY', aiBinding },
        debugState
      );

  const matchedTopicsPromise = ENABLE_TOPIC_RETRIEVAL_BOOST
    ? detectMatchedTopicsWithDataset(normalizedQuery, aiBinding)
    : Promise.resolve(new Set<string>());

  const clusterScoresPromise = getClusterBoostScores(normalizedQuery);

  const passageCandidatesPromise = ENABLE_PASSAGE_RETRIEVAL
    ? fetchPassageWindowCandidates(normalizedQuery, RETRIEVAL_ENRICHMENT_LIMITS.maxPassageCandidates)
        .then((raw) => mergeOverlappingPassages(raw, RETRIEVAL_ENRICHMENT_LIMITS.passageOverlapMergeThreshold))
    : Promise.resolve([]);

  const [hybridResults, matchedTopics, clusterScores, passageCandidates] = await Promise.all([
    hybridSearchPromise,
    matchedTopicsPromise,
    clusterScoresPromise,
    passageCandidatesPromise,
  ]);

  const passageScores = buildPassageSignalScores(passageCandidates);

  // GraphRAG expansion (off by default; gated by ENABLE_GRAPH_RAG)
  let allCandidates = hybridResults;
  if (ENABLE_GRAPH_RAG && hybridResults.length > 0) {
    const seedIds = hybridResults.slice(0, 10).map((r) => r.verseId);
    const graphResult = await graphRagExpand(seedIds, matchedTopics ?? new Set());
    if (debugState) {
      addRetrievalStageTrace(debugState, {
        stage: 'graph_rag',
        action: 'expanded',
        seedCount: graphResult.diagnostics.seedCount,
        expandedCount: graphResult.diagnostics.expandedCount,
        depthReached: graphResult.diagnostics.traversalDepthReached,
        latencyMs: graphResult.diagnostics.graphLatencyMs,
      });
    }
    // Merge graph-expanded candidates with calibrated graph scores
    const graphCandidates: Array<{ verseId: string; score?: number; semanticSimilarity?: number }> =
      (graphResult.candidates ?? graphResult.expandedIds.map(id => ({ verseId: id, score: 0.5 })))
        .filter((c) => !hybridResults.some((r) => r.verseId.toUpperCase() === c.verseId.toUpperCase()));
    allCandidates = [...hybridResults, ...graphCandidates];
  }

  const candidateOrder = ENABLE_DETERMINISTIC_RERANKER
    ? await applyDeterministicReranker(
      allCandidates,
      directRefIds,
      topK,
      debugState,
      matchedTopics,
      clusterScores,
      passageScores
    )
    : allCandidates.map((result, index) => ({
      verseId: result.verseId.trim().toUpperCase(),
      finalScore:
        typeof result.score === 'number'
          ? result.score
          : (allCandidates.length - index) / allCandidates.length,
      ...(typeof result.semanticSimilarity === 'number'
        ? { semanticSimilarity: result.semanticSimilarity }
        : {}),
    }));

  // Conditional neural re-ranking (Workers AI bge-reranker-base). Gates on
  // the fused ordering above, refines at most the top-12 head, and keeps
  // the fused order on every fallback path (no binding, gate miss, error).
  let finalCandidateOrder = candidateOrder.map((entry) => entry.verseId);
  const rankedForGate: RankedVerse[] = candidateOrder.map((entry, index) => ({
    verseId: entry.verseId,
    score: entry.finalScore,
    rankLexical: index + 1,
    ...(typeof entry.semanticSimilarity === 'number'
      ? { semanticSimilarity: entry.semanticSimilarity }
      : {}),
  }));
  const gatePassed = ENABLE_NEURAL_RERANK && shouldRerank(normalizedQuery, rankedForGate, intent);
  const rerankStartedAt = performance.now();
  if (gatePassed && aiBinding) {
    try {
      const headIds = finalCandidateOrder.slice(0, RERANK_MAX_CANDIDATES);
      const hydrated = await fetchVersesByIds(headIds, translation);
      await applyTranslationOverride(hydrated, translation);
      const verseTexts = new Map(
        hydrated.map((verse) => [verse.reference.trim().toUpperCase(), verse.text])
      );
      const { ranked: reranked, applied } = await rerankCandidates(
        normalizedQuery,
        rankedForGate,
        verseTexts,
        aiBinding
      );
      finalCandidateOrder = reranked.map((candidate) => candidate.verseId.trim().toUpperCase());
      console.info(JSON.stringify({
        event: 'neural_rerank',
        action: applied ? 'applied' : 'fallback',
        headCount: headIds.length,
        topRef: finalCandidateOrder[0] ?? null,
        latencyMs: Number((performance.now() - rerankStartedAt).toFixed(2)),
      }));
      if (debugState) {
        addRetrievalStageTrace(debugState, {
          stage: 'neural_rerank',
          action: applied ? 'applied' : 'fallback',
          headCount: headIds.length,
          topRef: finalCandidateOrder[0] ?? null,
        });
      }
    } catch (error) {
      console.warn('[retrieval] neural rerank stage failed; keeping fused order', error);
      if (debugState) {
        addRetrievalStageTrace(debugState, { stage: 'neural_rerank', action: 'error_fallback' });
      }
    }
  } else {
    if (debugState) {
      addRetrievalStageTrace(debugState, {
        stage: 'neural_rerank',
        action: 'skipped',
        reason: !ENABLE_NEURAL_RERANK
          ? 'flag_off'
          : !aiBinding
            ? 'no_binding'
            : 'gate_miss',
      });
    }
  }

  const candidateOrderIds = finalCandidateOrder;

  const pericopeRefIds: string[] = [];
  if (matchedPericopes.length > 0) {
    for (const p of matchedPericopes.slice(0, 2)) {
      // Expand the FULL pericope (e.g. all 17 verses of Ten Commandments), not just topK.
      // Cap at 20 verses per pericope to avoid bloating context for very long passages.
      const fullPericopeSize = p.endVerse - p.startVerse + 1;
      const maxVerses = Math.min(fullPericopeSize, 20);
      pericopeRefIds.push(...expandPericopeVerseIds(p, maxVerses));
    }
  }

  const orderedIds: string[] = [];
  const seenIds = new Set<string>();
  for (const verseId of [...pericopeRefIds, ...directRefIds, ...candidateOrderIds]) {
    const key = verseId.trim().toUpperCase();
    if (seenIds.has(key)) continue;
    seenIds.add(key);
    orderedIds.push(key);
  }
  // When a named pericope matched, allow up to pericope_size + topK results (capped at 20)
  // so the full passage is returned alongside supporting context verses.
  // Without a pericope match, topK (5–8) is unchanged.
  const effectiveLimit = matchedPericopes.length > 0
    ? Math.min(pericopeRefIds.length + topK, 20)
    : topK;
  const limitedIds = orderedIds.slice(0, effectiveLimit);

  const fetchVersesStartedAt = performance.now();
  
  // Phase 4: Context Window Expansion
  // N+1 FIX: Previously, fetchContextWindow was called per-ID inside a .map(),
  // creating N separate DB/API fetches. fetchContextWindowsBatch collects all
  // window refs for the expansion IDs in a single deduplicated pass, then
  // issues exactly one fetchVersesByIds call for all of them.
  const expansionLimit = 3;
  const expansionIds = limitedIds.slice(0, expansionLimit);
  const remainingIds = limitedIds.slice(expansionLimit);

  const passageRetrievalEnabled =
    ENABLE_PASSAGE_RETRIEVAL &&
    (intent === 'VERSE_EXPLANATION' ||
      isLowRetrievalConfidence(hybridResults, topK, TSK_CONFIG.MIN_RETRIEVAL_CONFIDENCE));

  const passageVerseIds = passageRetrievalEnabled
    ? Array.from(
        new Set(
          passageCandidates
            .slice(0, RETRIEVAL_ENRICHMENT_LIMITS.maxPassageCandidates)
            .flatMap((candidate) => candidate.verseIds)
        )
      )
    : [];

  // Unified single-hop bulk fetch:
  // Collect window refs, remaining IDs, and passage candidates into a single deduplicated pass.
  // Completely eliminates up to 3 separate parallel/sequential DB round-trips to Turso.
  const windowRefs = new Set<string>();
  for (const verseId of expansionIds) {
    const parsed = parseReferenceKey(verseId);
    if (!parsed) continue;
    for (let i = -1; i <= 1; i++) {
      const v = parsed.verse + i;
      if (v > 0) {
        windowRefs.add(`${parsed.book} ${parsed.chapter}:${v}`);
      }
    }
  }

  const allTargetIds = Array.from(new Set([...windowRefs, ...remainingIds, ...passageVerseIds]));
  const allTargetVerses = await fetchVersesByIds(allTargetIds, translation);
  const targetVerseMap = new Map(allTargetVerses.map((v) => [v.reference.trim().toUpperCase(), v]));

  const batchExpanded = Array.from(windowRefs)
    .map((ref) => targetVerseMap.get(ref.trim().toUpperCase()))
    .filter((v): v is VerseContext => Boolean(v));
  const remainingVerses = remainingIds
    .map((id) => targetVerseMap.get(id.trim().toUpperCase()))
    .filter((v): v is VerseContext => Boolean(v));
  const passageVerses = passageVerseIds
    .map((id) => targetVerseMap.get(id.trim().toUpperCase()))
    .filter((v): v is VerseContext => Boolean(v));

  const primaryById = new Map<string, VerseContext>();
  for (const id of expansionIds) {
    const v = targetVerseMap.get(id.trim().toUpperCase());
    if (v) primaryById.set(v.reference.trim().toUpperCase(), v);
  }
  const primaryVersesOrdered = Array.from(primaryById.values());
  const windowPadding = batchExpanded.filter(
    (v) => !primaryById.has(v.reference.trim().toUpperCase())
  );

  // Preserve ranked hit order: focal hits, remaining ranked hits, then window padding.
  let verses: VerseContext[] = [...primaryVersesOrdered, ...remainingVerses, ...windowPadding];

  if (passageVerses.length > 0) {
    const byRef = new Map(verses.map((v) => [v.reference.trim().toUpperCase(), v]));
    for (const verse of passageVerses) {
      const key = verse.reference.trim().toUpperCase();
      if (!byRef.has(key)) byRef.set(key, verse);
    }
    verses = Array.from(byRef.values());
  }

  recordRetrievalMetric(instrumentation, 'fetch_verses_db_ms', fetchVersesStartedAt);


  const shouldUseApiFallback =
    verses.length === 0 ||
    (limitedIds.length > 0 && verses.length < Math.min(limitedIds.length, topK));

  addRetrievalStageTrace(debugState, {
    stage: 'api_fallback',
    action: shouldUseApiFallback ? 'used' : 'skipped',
    reason: shouldUseApiFallback
      ? (verses.length === 0 ? 'no_verses_after_hybrid_fetch' : 'partial_hybrid_fetch')
      : 'hybrid_fetch_sufficient',
  });

  if (shouldUseApiFallback) {
    const apiFetchStartedAt = performance.now();
    try {
      const apiVerses = await retrieveContextViaApis(normalizedQuery, translation, debugState);
      const existingRefs = new Set(verses.map((v) => v.reference.trim().toUpperCase()));
      for (const apiVerse of apiVerses) {
        const key = apiVerse.reference.trim().toUpperCase();
        if (!existingRefs.has(key)) {
          existingRefs.add(key);
          verses.push(apiVerse);
        }
      }
    } catch (error) {
      console.warn('API retrieval failed; continuing with available verses', error);
    } finally {
      recordRetrievalMetric(instrumentation, 'fetch_verses_api_ms', apiFetchStartedAt);
    }
  }

  const source = shouldUseApiFallback ? 'api_fallback' : 'db';
  const postProcessed = shouldUseApiFallback
    ? verses
    : applyCuratedTopicalLists(
        normalizedQuery,
        applyTopicGuards(normalizedQuery, verses, debugState, source),
        debugState,
        source
      );

  attachIndexedOriginals(postProcessed);
  const enrichStartedAt = performance.now();
  // On-demand deep morphology: Only queries requiring linguistic or word study
  // incur the multi-table DB round-trips for MorphHB/OpenGNT parse codes.
  // Standard topical/study queries already have in-memory indexed Strong's tags from attachIndexedOriginals.
  const needsDeepMorphology = DEEP_MORPHOLOGY_QUERY_REGEX.test(normalizedQuery);
  if (needsDeepMorphology) {
    const FOCAL_ENRICHMENT_LIMIT = 3;
    const focalVerses = postProcessed.slice(0, FOCAL_ENRICHMENT_LIMIT);
    await Promise.all([
      enrichOriginalLanguages(focalVerses),
      applyTranslationOverride(postProcessed, translation),
    ]);
  } else {
    await applyTranslationOverride(postProcessed, translation);
  }
  recordRetrievalMetric(instrumentation, 'enrich_ms', enrichStartedAt);
  const deduped = dedupeByVerseId(postProcessed);
  const finalLimit = matchedPericopes.length > 0 ? effectiveLimit : topK;
  const normalized = normalizeVerses(deduped).slice(0, finalLimit);

  if (debugState) {
    logRetrievalDiagnostics(debugState, { translation, domain, topK, finalVerses: normalized });
  }

  await setCachedRetrievalContext({ query, translation, version: contextCacheVersion }, normalized);
  return cloneVerses(normalized);
}
