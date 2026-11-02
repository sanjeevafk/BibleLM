import { useEffect, useState } from 'react';
import { Icon, type IconName } from '@/components/Icon';

const DARK_MODE_KEY = 'biblelm-dark-mode';

function getInitialDarkMode(): boolean {
  const stored = localStorage.getItem(DARK_MODE_KEY);
  return stored !== null ? stored === 'true' : window.matchMedia('(prefers-color-scheme: dark)').matches;
}

const features: Array<{ icon: IconName; title: string; description: string; note?: string }> = [
  { icon: 'search', title: 'Exact Citations Only', description: 'Every answer quotes real verses with chapter:verse refs. No invented content.' },
  { icon: 'languages', title: 'Mandatory Original-Language Depth', description: "Every relevant word shows Strong's number, transliteration, gloss, plus advanced layers: clause segmentation, poetic structure, BHS ↔ WLC alignments, and extended glosses.", note: 'Powered by MorphHB + OpenHebrewBible subset' },
  { icon: 'layers', title: 'Hybrid Retrieval (Lexical + Semantic)', description: 'BM25 lexical search + embeddings with Reciprocal Rank Fusion, domain-aware boosts, and query expansion. Strict dedupe by verseId, with topK capped at 10–15.' },
  { icon: 'book-open', title: 'Neutrality Enforced', description: 'A rigid system prompt bans interpretation, application, or bias. Controversial topics get raw text + guards.' },
  { icon: 'sparkles', title: 'Zero-Cost Forever', description: 'Vercel Hobby + free-tier providers + Upstash Redis + static bundles. Optional BYOK for larger models.' },
  { icon: 'search', title: 'Edge-Safe & Private', description: 'Edge-compatible runtime, no user accounts, no tracking.' },
];

export default function HomePage() {
  const [isDarkMode, setIsDarkMode] = useState(getInitialDarkMode);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', isDarkMode);
    localStorage.setItem(DARK_MODE_KEY, String(isDarkMode));
  }, [isDarkMode]);

  return (
    <main className="home-page">
      <div className="home-actions">
        <a className="button button--ghost button--icon" href="https://github.com/voidcommit-afk/BibleLM" target="_blank" rel="noopener noreferrer" title="View on GitHub" aria-label="View on GitHub">
          <Icon name="github" />
        </a>
        <button className="button button--ghost button--icon" onClick={() => setIsDarkMode((value) => !value)} title="Toggle dark mode" aria-label="Toggle dark mode">
          <Icon name={isDarkMode ? 'sun' : 'moon'} />
        </button>
      </div>

      <div className="home-background" aria-hidden="true" />
      <div className="home-glow home-glow--top" aria-hidden="true" />
      <div className="home-glow home-glow--bottom" aria-hidden="true" />

      <div className="home-content">
        <div className="home-identity">
          <div className="home-mark"><Icon name="book-open" /></div>
          <h1 className="home-title">BibleLM</h1>
          <p className="home-tagline">The Scripture-First Bible Chatbot</p>
          <p className="home-made">Made for His Glory ✝️</p>
        </div>
        <p className="home-lede">Zero-cost. Edge-safe. Precision-first.</p>
        <p className="home-copy">
          Ask anything. Get <strong>exact verse quotes</strong>, <strong>original Hebrew/Greek insights</strong>, and
          <strong> cross-references</strong>, with no commentary, no softening, no modern spin.
        </p>
        <a className="button home-cta" href="/chat">
          Try it now → Start Chatting <Icon name="chevron-right" />
        </a>
      </div>

      <section className="home-section">
        <h2>Core Strengths</h2>
        <div className="feature-grid">
          {features.map((feature) => (
            <article className="feature-card" key={feature.title}>
              <div className="feature-icon"><Icon name={feature.icon} /></div>
              <h3>{feature.title}</h3>
              <p>{feature.description}</p>
              {feature.note && <p className="feature-note">{feature.note}</p>}
            </article>
          ))}
        </div>
      </section>

      <section className="home-section">
        <div className="info-card">
          <h2>How It Works</h2>
          <ol>
            <li>Ask a question (e.g., “What does the Bible say about divorce?” or “Break down John 1:1 in Greek”).</li>
            <li>Query expansion + hybrid ranking find the most relevant verses.</li>
            <li>Get direct quotes + cross-refs + original-language layers. No fluff, just Scripture speaking for itself.</li>
          </ol>
        </div>
      </section>

      <section className="home-section">
        <div className="info-card">
          <h2>Current Sources</h2>
          <ul>
            <li><strong>Default Translation:</strong> Berean Study Bible (BSB)</li>
            <li><strong>Original Languages:</strong> OpenScriptures MorphHB, OpenHebrewBible layers (CC BY-NC 4.0), Strong's Concordance</li>
            <li><strong>Cross-References:</strong> Treasury of Scripture Knowledge (TSK)</li>
            <li><strong>Retrieval Stack:</strong> BM25 lexical search, embeddings + pgvector, RRF, and metadata-aware boosts</li>
            <li><strong>Fallbacks:</strong> Public free APIs (bolls.life, etc.)</li>
          </ul>
        </div>
      </section>

      <section className="home-section">
        <div className="info-card">
          <h2>Why BibleLM Stands Out</h2>
          <p>Most Bible AIs add commentary, balance, or “helpful” interpretation. BibleLM refuses to. It stays true to the text, prioritizes original languages, and lets Scripture speak without editorial voice.</p>
        </div>
      </section>

      <footer className="home-footer">
        <a href="https://github.com/voidcommit-afk/BibleLM" target="_blank" rel="noopener noreferrer" className="home-footer-links">
          <Icon name="github" /> GitHub
        </a>
        <div>MIT Licensed • Built for truth-seekers • Actively evolving (hybrid retrieval + metadata boosts now live)</div>
        <div>BibleLM © {new Date().getFullYear()}</div>
      </footer>
    </main>
  );
}
