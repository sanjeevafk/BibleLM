import { useEffect, useState } from 'react';
import { Icon, type IconName } from '@/components/Icon';

const DARK_MODE_KEY = 'biblelm-dark-mode';

function getInitialDarkMode(): boolean {
  const stored = localStorage.getItem(DARK_MODE_KEY);
  return stored !== null ? stored === 'true' : window.matchMedia('(prefers-color-scheme: dark)').matches;
}

const features: Array<{ icon: IconName; title: string; description: string; note?: string }> = [
  {
    icon: 'search',
    title: 'Exact citations only',
    description: 'Every answer quotes authentic scripture verses with canonical chapter and verse references. Zero invented text.',
  },
  {
    icon: 'languages',
    title: 'Original-language morphology',
    description: "Every key word provides Strong's concordance numbers, transliterations, lexical glosses, and morphological parsing.",
    note: 'Powered by MorphHB and OpenHebrewBible',
  },
  {
    icon: 'layers',
    title: 'Hybrid lexical and semantic retrieval',
    description: 'BM25 keyword search paired with vector embeddings and Reciprocal Rank Fusion finds relevant scripture in milliseconds.',
  },
  {
    icon: 'book-open',
    title: 'Enforced doctrinal neutrality',
    description: 'Strict system constraints ban speculative theology, theological bias, and modern interpretations, letting Scripture speak directly.',
  },
];

const sources = [
  {
    name: 'Berean Study Bible',
    tag: 'BSB',
    detail: 'Primary English translation for clarity, modern expression, and strict fidelity to the biblical text.',
  },
  {
    name: 'MorphHB & OpenHebrewBible',
    tag: 'Hebrew OT',
    detail: 'Westminster Leningrad Codex with comprehensive morphological analysis, clause segmentation, and Strong’s alignment.',
  },
  {
    name: "Strong's Concordance",
    tag: 'Greek & Hebrew',
    detail: 'Complete lexicon of root words, transliterations, and biblical glosses for in-depth exegesis.',
  },
  {
    name: 'Treasury of Scripture Knowledge',
    tag: 'Cross-References',
    detail: 'Exhaustive cross-reference graph connecting thematic and prophetic passages across both Testaments.',
  },
];

export default function HomePage() {
  const [isDarkMode, setIsDarkMode] = useState(getInitialDarkMode);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', isDarkMode);
    localStorage.setItem(DARK_MODE_KEY, String(isDarkMode));
  }, [isDarkMode]);

  return (
    <main className="home-page">
      <header className="home-topbar">
        <a href="/" className="home-logo" aria-label="BibleLM Home">
          <div className="home-logo-icon">
            <Icon name="book-open" />
          </div>
          <span>BibleLM</span>
        </a>

        <div className="home-actions">
          <a
            className="button button--ghost button--icon"
            href="https://github.com/voidcommit-afk/BibleLM"
            target="_blank"
            rel="noopener noreferrer"
            title="View on GitHub"
            aria-label="View on GitHub"
          >
            <Icon name="github" />
          </a>
          <button
            type="button"
            className="button button--ghost button--icon"
            onClick={() => setIsDarkMode((value) => !value)}
            title="Toggle dark mode"
            aria-label="Toggle dark mode"
          >
            <Icon name={isDarkMode ? 'sun' : 'moon'} />
          </button>
        </div>
      </header>

      <section className="home-hero-split">
        <div className="home-hero-copy">
          <div className="home-badge">
            <Icon name="book-open-text" />
            <span>Scripture-first study assistant</span>
          </div>

          <h1 className="home-title">
            Verbatim Scripture, Greek &amp; Hebrew roots.
          </h1>

          <p className="home-tagline">
            Exact verse citations with interlinear morphology and cross-references.
            No theological spin, no commentary, and no invented text.
          </p>

          <div className="home-cta-group">
            <a className="button home-cta-primary" href="/chat">
              <span>Start reading</span>
              <Icon name="chevron-right" />
            </a>
            <a
              className="button home-cta-secondary"
              href="https://github.com/voidcommit-afk/BibleLM"
              target="_blank"
              rel="noopener noreferrer"
            >
              <Icon name="github" />
              <span>GitHub</span>
            </a>
          </div>

          <div className="home-promises">
            <div className="home-promise-item">
              <Icon name="check" />
              <span>Exact citations with verse refs</span>
            </div>
            <div className="home-promise-item">
              <Icon name="check" />
              <span>Hebrew &amp; Greek interlinear lexicons</span>
            </div>
            <div className="home-promise-item">
              <Icon name="check" />
              <span>BSB, KJV, WEB, ASV &amp; NHEB translations</span>
            </div>
            <div className="home-promise-item">
              <Icon name="check" />
              <span>Doctrinally neutral &amp; edge-computed</span>
            </div>
          </div>
        </div>

        <div className="hero-preview-card" aria-label="Product preview showing John 1:1">
          <div className="hero-preview-topbar">
            <div className="hero-preview-title">
              <Icon name="quote" />
              <span>John 1:1</span>
              <span className="hero-preview-tag">BSB</span>
            </div>
            <span className="muted-text">Morphology verified</span>
          </div>

          <div className="hero-preview-body">
            <blockquote className="hero-preview-verse">
              &ldquo;In the beginning was the Word, and the Word was with God, and the Word was God.&rdquo;
            </blockquote>

            <div className="hero-preview-interlinear">
              <div className="hero-token-card">
                <div className="hero-token-word greek-text">λόγος</div>
                <div className="hero-token-meta">
                  <span>logos</span>
                  <span>G3056</span>
                </div>
                <div className="hero-token-gloss">Word, divine statement</div>
              </div>

              <div className="hero-token-card">
                <div className="hero-token-word greek-text">θεός</div>
                <div className="hero-token-meta">
                  <span>theos</span>
                  <span>G2316</span>
                </div>
                <div className="hero-token-gloss">God, the Divine</div>
              </div>

              <div className="hero-token-card">
                <div className="hero-token-word greek-text">ἀρχή</div>
                <div className="hero-token-meta">
                  <span>archē</span>
                  <span>G746</span>
                </div>
                <div className="hero-token-gloss">Beginning, origin, ruler</div>
              </div>
            </div>
          </div>

          <div className="hero-preview-footer">
            <span>Synchronized study across 5 translations</span>
            <a href="/chat?study=JHN.1.1" className="button button--link button--small">
              Explore in study pane &rarr;
            </a>
          </div>
        </div>
      </section>

      <section className="home-section">
        <h2>Core capabilities</h2>
        <div className="feature-grid">
          {features.map((feature) => (
            <article className="feature-card" key={feature.title}>
              <div className="feature-icon">
                <Icon name={feature.icon} />
              </div>
              <h3>{feature.title}</h3>
              <p>{feature.description}</p>
              {feature.note && <div className="feature-note">{feature.note}</div>}
            </article>
          ))}
        </div>
      </section>

      <section className="home-section">
        <h2>Scholarly sources &amp; texts</h2>
        <div className="source-grid">
          {sources.map((source) => (
            <div className="source-card" key={source.name}>
              <span className="source-tag">{source.tag}</span>
              <strong>{source.name}</strong>
              <p>{source.detail}</p>
            </div>
          ))}
        </div>
      </section>

      <footer className="home-footer">
        <a
          href="https://github.com/voidcommit-afk/BibleLM"
          target="_blank"
          rel="noopener noreferrer"
          className="home-footer-links"
        >
          <Icon name="github" />
          <span>GitHub repository</span>
        </a>
        <div>Open source under MIT License · Built for careful readers of Scripture</div>
        <div>BibleLM &copy; {new Date().getFullYear()}</div>
      </footer>
    </main>
  );
}
