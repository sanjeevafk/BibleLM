/**
 * High-performance BM25 Implementation for Bible Retrieval.
 * 
 * Tuning Parameters:
 * k1 = 1.2 (Standard for short/medium documents)
 * b = 0.65 (Adjusted for verse-length documents)
 * 
 * IDF Smoothing: log((N - df + 0.5) / (df + 0.5) + 1)
 */

export interface BM25Doc {
  id: string;
  text: string;
  [key: string]: any;
}

export interface BM25Config {
  k1?: number;
  b?: number;
  phraseBoost?: number;
}

export type RawBM25State = {
  totalDocs: number;
  avgDocLength: number;
  docFreqs: Record<string, number>;
  termFreqs: Record<string, Record<string, number>>;
  docLengths: Record<string, number>;
};

const BM25_PUNCTUATION_RE = /[^\w\s']/g;
const BM25_WHITESPACE_RE = /\s+/;
const BM25_WHITESPACE_GLOBAL_RE = /\s+/g;

function normalizeForPhrase(text: string): string {
  return text.toLowerCase().replace(BM25_PUNCTUATION_RE, ' ').replace(BM25_WHITESPACE_GLOBAL_RE, ' ').trim();
}

export class BM25Engine {
  private k1: number;
  private b: number;
  private phraseBoost: number;

  private totalDocs: number = 0;
  private avgDocLength: number = 0;
  private docLengths: Map<string, number> = new Map();
  private termFreqs: Map<string, Map<string, number>> = new Map(); // term -> docId -> count
  private docFreqs: Map<string, number> = new Map(); // term -> docCount
  private rawState: RawBM25State | null = null;

  private docs: Map<string, BM25Doc> = new Map();

  constructor(config: BM25Config = {}) {
    this.k1 = config.k1 ?? 1.2;
    this.b = config.b ?? 0.65;
    this.phraseBoost = config.phraseBoost ?? 1.5;
  }

  /**
   * Conservative tokenizer: preserves apostrophes, removes most other punctuation.
   */
  private tokenize(text: string): string[] {
    return text
      .toLowerCase()
      .replace(BM25_PUNCTUATION_RE, ' ') // Preserve apostrophes, but strip other punctuation
      .split(BM25_WHITESPACE_RE)
      .filter(t => t.length > 0);
  }

  /**
   * Indexes a collection of documents.
   */
  public async index(docs: BM25Doc[]) {
    // Clear existing state
    this.totalDocs = 0;
    this.avgDocLength = 0;
    this.docs.clear();
    this.docLengths.clear();
    this.termFreqs.clear();
    this.docFreqs.clear();

    if (docs.length === 0) return;

    this.totalDocs = docs.length;
    let totalLength = 0;

    for (const doc of docs) {
      this.docs.set(doc.id, doc);
      const tokens = this.tokenize(doc.text);
      const length = tokens.length;
      this.docLengths.set(doc.id, length);
      totalLength += length;

      const counts: Record<string, number> = {};
      for (const token of tokens) {
        counts[token] = (counts[token] || 0) + 1;
      }

      for (const [term, count] of Object.entries(counts)) {
        if (!this.termFreqs.has(term)) {
          this.termFreqs.set(term, new Map());
        }
        this.termFreqs.get(term)!.set(doc.id, count);
        this.docFreqs.set(term, (this.docFreqs.get(term) || 0) + 1);
      }
    }

    this.avgDocLength = totalLength / this.totalDocs;
  }

  public static readonly CONVERSATIONAL_STOP_WORDS: Set<string> = new Set([
    'what', 'does', 'the', 'say', 'about', 'how', 'who', 'where', 'when',
    'why', 'tell', 'explain', 'which'
  ]);

  /**
   * Calculates the BM25 score for a query against all indexed documents.
   */
  public search(query: string, limit: number = 10): Array<{ doc: BM25Doc; score: number }> {
    const rawTokens = this.tokenize(query);
    if (rawTokens.length === 0) return [];

    // Filter conversational query fluff when content tokens exist (dramatic CPU speedup & higher precision)
    const contentTokens = rawTokens.filter((t) => !BM25Engine.CONVERSATIONAL_STOP_WORDS.has(t));
    const queryTokens = contentTokens.length > 0 ? contentTokens : rawTokens;

    if (this.avgDocLength <= 0 || this.totalDocs === 0) return [];

    const scores: Map<string, number> = new Map();

    if (this.rawState) {
      for (const term of queryTokens) {
        const df = Object.hasOwn(this.rawState.docFreqs, term) ? this.rawState.docFreqs[term] : 0;
        if (!df) continue;

        // Smoothed IDF
        const idf = Math.log(((this.totalDocs - df + 0.5) / (df + 0.5)) + 1);
        const docMap = Object.hasOwn(this.rawState.termFreqs, term) ? this.rawState.termFreqs[term] : undefined;
        if (!docMap) continue;

        for (const docId in docMap) {
          if (!Object.hasOwn(docMap, docId)) continue;
          const tf = docMap[docId];
          const dl = Object.hasOwn(this.rawState.docLengths, docId)
            ? this.rawState.docLengths[docId]
            : this.avgDocLength;

          // BM25 Score formula
          const numerator = tf * (this.k1 + 1);
          const denominator = tf + this.k1 * (1 - this.b + this.b * (dl / this.avgDocLength));

          const termScore = idf * (numerator / denominator);
          scores.set(docId, (scores.get(docId) || 0) + termScore);
        }
      }
    } else {
      for (const term of queryTokens) {
        if (!this.docFreqs.has(term)) continue;

        const df = this.docFreqs.get(term)!;
        // Smoothed IDF
        const idf = Math.log(((this.totalDocs - df + 0.5) / (df + 0.5)) + 1);

        const docFreqMap = this.termFreqs.get(term)!;
        for (const [docId, tf] of docFreqMap.entries()) {
          const dl = this.docLengths.get(docId)!;

          // BM25 Score formula
          const numerator = tf * (this.k1 + 1);
          const denominator = tf + this.k1 * (1 - this.b + this.b * (dl / this.avgDocLength));

          const termScore = idf * (numerator / denominator);
          scores.set(docId, (scores.get(docId) || 0) + termScore);
        }
      }
    }

    // Sort by raw BM25 score first, then apply phrase boost only to Top 100
    // to avoid blocking the event loop with regex on 15,000+ matched documents.
    const PHRASE_BOOST_CANDIDATE_LIMIT = 100;
    const sortedCandidates = Array.from(scores.entries())
      .map(([docId, score]) => ({ doc: this.docs.get(docId) ?? { id: docId, text: '' }, score }))
      .sort((a, b) => b.score - a.score);

    const normalizedQuery = normalizeForPhrase(query);
    if (normalizedQuery.length > 5 && this.docs.size > 0) { // Only boost longer queries when texts exist
      // Apply phrase boost only to Top 100 candidates — not the full matched set
      const boostWindow = sortedCandidates.slice(0, PHRASE_BOOST_CANDIDATE_LIMIT);
      for (const candidate of boostWindow) {
        const normalizedDoc = normalizeForPhrase(candidate.doc.text);
        if (normalizedDoc.includes(normalizedQuery)) {
          candidate.score *= this.phraseBoost;
        }
      }
      // Re-sort the boost window since scores changed, then stitch back
      boostWindow.sort((a, b) => b.score - a.score);
      sortedCandidates.splice(0, PHRASE_BOOST_CANDIDATE_LIMIT, ...boostWindow);
    }

    return sortedCandidates.slice(0, limit);
  }

  /**
   * Serializes the engine's internal maps for persistence.
   */
  public exportState(): object {
    if (this.rawState) {
      return this.rawState;
    }
    return {
      totalDocs: this.totalDocs,
      avgDocLength: this.avgDocLength,
      docFreqs: Object.fromEntries(this.docFreqs),
      termFreqs: Object.fromEntries(
        Array.from(this.termFreqs.entries()).map(([term, docMap]) => [
          term,
          Object.fromEntries(docMap)
        ])
      ),
      docLengths: Object.fromEntries(this.docLengths),
      // We don't serialize 'docs' since it's large and reconstructed from the index file.
    };
  }

  /**
   * Hydrates the engine from a serialized state object.
   * Directly assigns rawState to eliminate 1,800ms cold-start CPU overhead
   * of converting 15,000+ terms into nested Maps on serverless/edge runtimes.
   */
  public importState(state: any, indexData?: Record<string, { text: string; bm25Text?: string }>) {
    this.rawState = state;
    this.totalDocs = state.totalDocs;
    this.avgDocLength = state.avgDocLength;
    this.docFreqs.clear();
    this.docLengths.clear();
    this.termFreqs.clear();
    this.docs.clear();

    if (indexData) {
      for (const [id, val] of Object.entries(indexData)) {
        this.docs.set(id, { id, text: val.text });
      }
    }
  }

  /**
   * Static factory for quick initialization
   */
  public static async createFromIndex(indexData: Record<string, { text: string; bm25Text?: string }>, config?: BM25Config): Promise<BM25Engine> {
    const engine = new BM25Engine(config);
    const docs: BM25Doc[] = Object.entries(indexData).map(([id, val]) => ({
      id,
      // Use the contextually-enriched text for BM25 if available; raw text otherwise
      text: val.bm25Text ?? val.text
    }));
    await engine.index(docs);
    return engine;
  }

  /**
   * Static factory for hydration from state
   */
  public static createFromState(state: any, indexData?: Record<string, { text: string }>, config?: BM25Config): BM25Engine {
    const engine = new BM25Engine(config);
    engine.importState(state, indexData);
    return engine;
  }
}

