import React, { useEffect, useRef, useState, useCallback, useLayoutEffect } from 'react';
import { Message } from './Message';
import {
  SUPPORTED_TRANSLATION_CODES,
  TranslationSelect,
  type TranslationCode,
} from './TranslationSelect';
import { StudyPane } from './study/StudyPane';
import { useStudyPane } from './study/useStudyPane';
import { Icon } from './Icon';
import { messageText, type ChatMessage } from './chat-types';
import { useNativeChat } from './useNativeChat';
import { useDarkMode, useMediaQuery } from './useDarkMode';

type ChatInnerProps = {
  isDarkMode: boolean;
  toggleDarkMode: () => void;
  onNewChat: () => void;
};

const TRANSLATION_STORAGE_KEY = 'biblelm-translation';
const DEFAULT_TRANSLATION: TranslationCode = 'BSB';

const STARTER_PROMPTS = [
  'Good Samaritan in Greek',
  'Romans 8:28 context',
  'What does the Bible say about faith?',
  'Genesis 1:1 original words',
];

/** Plain-text snapshot of an assistant message (for streaming phase UI). */
function getAssistantText(message: ChatMessage): string {
  return messageText(message);
}

export function Chat() {
  const { isDarkMode, toggleDarkMode } = useDarkMode();
  const [resetKey, setResetKey] = useState(0);

  const handleNewChat = () => {
    setResetKey((prev) => prev + 1);
  };

  return (
    <ChatInner
      key={resetKey}
      isDarkMode={isDarkMode}
      toggleDarkMode={toggleDarkMode}
      onNewChat={handleNewChat}
    />
  );
}

function ChatInner({
  isDarkMode,
  toggleDarkMode,
  onNewChat,
}: ChatInnerProps) {
  const [input, setInput] = useState('');
  const [selectedTranslation, setSelectedTranslation] = useState<TranslationCode>(() => {
    if (typeof window === 'undefined') {
      return DEFAULT_TRANSLATION;
    }
    const stored = localStorage.getItem(TRANSLATION_STORAGE_KEY) as TranslationCode | null;
    return stored && SUPPORTED_TRANSLATION_CODES.includes(stored) ? stored : DEFAULT_TRANSLATION;
  });
  const scrollRef = useRef<HTMLDivElement>(null);
  const isDesktopLayout = useMediaQuery('(min-width: 1024px)');

  const study = useStudyPane();
  const [studyPrimary, setStudyPrimary] = useState<TranslationCode>(selectedTranslation);
  const [studySecondary, setStudySecondary] = useState<TranslationCode>(
    selectedTranslation === 'KJV' ? 'WEB' : 'KJV'
  );
  const hasCustomStudyTranslations = useRef(false);

  // Sync default study translations to the active chat translation until the
  // user explicitly picks a translation inside the study pane.
  useEffect(() => {
    if (!hasCustomStudyTranslations.current) {
      setStudyPrimary(selectedTranslation);
      setStudySecondary(selectedTranslation === 'KJV' ? 'WEB' : 'KJV');
    }
  }, [selectedTranslation]);

  const handleStudyPrimaryChange = useCallback((next: TranslationCode) => {
    hasCustomStudyTranslations.current = true;
    setStudyPrimary(next);
  }, []);

  const handleStudySecondaryChange = useCallback((next: TranslationCode) => {
    hasCustomStudyTranslations.current = true;
    setStudySecondary(next);
  }, []);

  const { messages, sendMessage, regenerate, stop, status, error, rateLimitWarning } = useNativeChat();

  const isLoading = status === 'submitted' || status === 'streaming';

  const shouldAutoScroll = useRef(true);
  const [isAtBottom, setIsAtBottom] = useState(true);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const isProgrammaticScroll = useRef(false);
  const programmaticScrollTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const submitScrollTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    localStorage.setItem(TRANSLATION_STORAGE_KEY, selectedTranslation);
  }, [selectedTranslation]);

  useEffect(() => {
    return () => {
      if (programmaticScrollTimer.current) clearTimeout(programmaticScrollTimer.current);
      if (submitScrollTimer.current) clearTimeout(submitScrollTimer.current);
    };
  }, []);

  const setProgrammaticScroll = useCallback(() => {
    isProgrammaticScroll.current = true;
    if (programmaticScrollTimer.current) {
      clearTimeout(programmaticScrollTimer.current);
    }
    programmaticScrollTimer.current = setTimeout(() => {
      isProgrammaticScroll.current = false;
    }, 600);
  }, []);

  const scrollToBottom = useCallback((smooth = false) => {
    if (scrollRef.current) {
      if (smooth) {
        setProgrammaticScroll();
      }
      scrollRef.current.scrollTo({
        top: scrollRef.current.scrollHeight,
        behavior: smooth ? 'smooth' : 'instant',
      });
    }
  }, [setProgrammaticScroll]);

  const handleScrollToBottom = useCallback(() => {
    // Re-pin follow mode so appended stream tokens keep us at the bottom
    // even though content grows mid-flight.
    shouldAutoScroll.current = true;
    setIsAtBottom(true);
    scrollToBottom(true);
  }, [scrollToBottom]);

  const handleUserScrollIntent = useCallback(() => {
    isProgrammaticScroll.current = false;
    if (programmaticScrollTimer.current) {
      clearTimeout(programmaticScrollTimer.current);
      programmaticScrollTimer.current = null;
    }
  }, []);

  const handleScroll = useCallback(() => {
    if (scrollRef.current) {
      const { scrollTop, scrollHeight, clientHeight } = scrollRef.current;
      // Disengage autoscroll as soon as the user scrolls up past 40px.
      const atBottom = scrollHeight - scrollTop - clientHeight < 40;
      if (atBottom) {
        isProgrammaticScroll.current = false;
        shouldAutoScroll.current = true;
        setIsAtBottom(true);
      } else if (!isProgrammaticScroll.current) {
        shouldAutoScroll.current = false;
        setIsAtBottom(false);
      }
    }
  }, []);

  useLayoutEffect(() => {
    if (shouldAutoScroll.current && messages.length > 0) {
      scrollToBottom();
    }
  }, [messages, isLoading, scrollToBottom]);

  useEffect(() => {
    const handleResize = () => handleScroll();
    window.addEventListener('resize', handleResize, { passive: true });
    return () => window.removeEventListener('resize', handleResize);
  }, [handleScroll]);

  const handleTranslationChange = useCallback((newTranslation: TranslationCode) => {
    setSelectedTranslation(newTranslation);
  }, []);

  const submitQuery = useCallback(async (rawText: string) => {
    const trimmed = rawText.trim();
    if (!trimmed || isLoading) return;

    shouldAutoScroll.current = true;
    setIsAtBottom(true);
    setInput('');
    if (submitScrollTimer.current) clearTimeout(submitScrollTimer.current);
    submitScrollTimer.current = setTimeout(() => scrollToBottom(true), 50);

    await sendMessage(trimmed, selectedTranslation);
  }, [isLoading, scrollToBottom, selectedTranslation, sendMessage]);

  const handleSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void submitQuery(input);
  };

  const handleRetry = useCallback(() => {
    // Resubmits the previous user prompt without duplicating it.
    void regenerate(selectedTranslation);
  }, [regenerate, selectedTranslation]);

  // Auto-grow the composer up to its max height.
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
  }, [input]);

  const lastMessage = messages[messages.length - 1];
  const lastAssistantText = lastMessage?.role === 'assistant' ? getAssistantText(lastMessage) : '';
  // Pre-token progress: the worker tags stream-open metadata with
  // phase: 'synthesizing', and no assistant text yet means no tokens
  // have arrived — show the active progress bubble below.
  const showSynthesizing =
    isLoading && lastMessage?.role === 'assistant' && !lastAssistantText;

  return (
    <div className="chat-app">
      <div className="chat-layout">
      <div className="chat-main">
      {/* Header */}
      <header className="chat-header">
        <div className="chat-header-inner">
          <div className="chat-header-brand">
            <a href="/" className="chat-brand-link" aria-label="BibleLM Home">
              <div className="chat-brand-icon">
                <Icon name="book-open" />
              </div>
              <div className="chat-title">
                <strong>BibleLM</strong>
                <span>Scriptural Reporter</span>
              </div>
            </a>
            <button
              type="button"
              className="button button--ghost button--icon chat-new-button"
              onClick={onNewChat}
              aria-label="Start new chat"
              title="New chat"
            >
              <Icon name="plus" />
            </button>
          </div>

          <div className="chat-controls">
            <TranslationSelect
              value={selectedTranslation}
              onChange={handleTranslationChange}
              disabled={isLoading}
            />

            <button
              type="button"
              className="button button--ghost button--icon"
              onClick={toggleDarkMode}
              title="Toggle dark mode"
              aria-label="Toggle dark mode"
            >
              {isDarkMode ? <Icon name="sun" /> : <Icon name="moon" />}
            </button>
          </div>
        </div>
      </header>

      {/* Messages */}
      <section
        className="chat-messages"
        ref={scrollRef}
        onScroll={handleScroll}
        onWheel={handleUserScrollIntent}
        onTouchMove={handleUserScrollIntent}
      >
        {messages.length === 0 ? (
          <div className="chat-welcome-wrap">
            <div className="chat-welcome">
              <div className="chat-welcome-emblem">
                <div className="chat-welcome-glow" aria-hidden="true" />
                <div className="chat-welcome-icon">
                  <Icon name="book-open" />
                </div>
              </div>
              <h1 className="chat-welcome-title">BibleLM</h1>
              <h2 className="chat-welcome-subtitle">Scripture study &amp; exegesis</h2>
              <p className="chat-welcome-desc">
                Direct verse citations with interlinear Greek and Hebrew lexical morphology.<br />
                No editorial commentary.
              </p>

              <div className="chat-prompts-card">
                <h3 className="chat-prompts-title">Start a study</h3>
                <div className="starter-prompts" role="group" aria-label="Starter prompts">
                  {STARTER_PROMPTS.map((prompt) => (
                    <button
                      key={prompt}
                      type="button"
                      disabled={isLoading}
                      onClick={() => void submitQuery(prompt)}
                      className="starter-prompt"
                    >
                      <Icon name="search" className="starter-prompt-icon" />
                      <span className="starter-prompt-text">{prompt}</span>
                      <Icon name="chevron-right" className="starter-prompt-arrow" />
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </div>
        ) : (
          <div className="chat-content">
            <div className="message-list">
              {messages.map((message) => (
                <Message
                  key={message.id}
                  message={message}
                  onExploreVerse={study.openStudy}
                  isStreaming={isLoading && message.id === lastMessage?.id && message.role === 'assistant'}
                />
              ))}

              {isLoading && (!lastMessage || lastMessage.role === 'user') && (
                <div className="chat-status" role="status" aria-live="polite">
                  <Icon name="loader" className="icon-spin" />
                  <span>Retrieving verses...</span>
                </div>
              )}

              {showSynthesizing && (
                <div className="chat-status" role="status" aria-live="polite">
                  <Icon name="loader" className="icon-spin" />
                  <span>Synthesizing response...</span>
                </div>
              )}

              {error && (
                <div className="chat-error">
                  <p>{error.message || 'An error occurred. Please try again.'}</p>
                  <button
                    type="button"
                    className="button button--outline button--small retry-button"
                    onClick={handleRetry}
                  >
                    <Icon name="rotate" />
                    Retry
                  </button>
                </div>
              )}
            </div>
          </div>
        )}
      </section>

      {/* Floating scroll-to-bottom button */}
      {!isAtBottom && messages.length > 0 && (
        <button
          type="button"
          className="button button--primary button--icon chat-scroll-bottom"
          onClick={handleScrollToBottom}
          aria-label="Scroll to bottom"
          title="Scroll to bottom"
        >
          <Icon name="arrow-down" />
        </button>
      )}

      {/* Input Form */}
      <div className="chat-composer">
        <div className="chat-composer-inner">
          {rateLimitWarning && (
            <div className="rate-limit-warning">
              {rateLimitWarning}
            </div>
          )}
          <form
            onSubmit={handleSubmit}
            className="composer-form"
          >
            <div className="composer-capsule">
              <Icon name="message-circle" className="composer-lead-icon" />
              <textarea
                ref={textareaRef}
                value={input}
                onChange={(event) => setInput(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                    event.preventDefault();
                    void submitQuery(input);
                  }
                }}
                placeholder="Ask a question or enter a reference..."
                disabled={isLoading}
                rows={1}
                aria-label="Ask a question"
                className="composer-textarea"
              />
              {isLoading ? (
                <button
                  type="button"
                  className="composer-button composer-button--active"
                  onClick={stop}
                  aria-label="Stop generating"
                  title="Stop generating"
                >
                  <Icon name="square" />
                </button>
              ) : (
                <button
                  type="submit"
                  className="composer-button composer-button--send"
                  disabled={!input.trim()}
                  aria-label="Send message"
                >
                  <Icon name="send" />
                </button>
              )}
            </div>
          </form>
          <p className="composer-caption">
            Translation: {selectedTranslation} - Exact quotes, no commentary · OpenHebrewBible CC BY-NC 4.0
          </p>
        </div>
      </div>
      </div>

      {/* Desktop (≥1024px): side-by-side split view */}
      {isDesktopLayout && study.isOpen && study.target && (
        <aside
          aria-label="Side-by-side study pane"
          className="study-desktop"
        >
          <div>
            <StudyPane
              target={study.target}
              primary={studyPrimary}
              secondary={studySecondary}
              onPrimaryChange={handleStudyPrimaryChange}
              onSecondaryChange={handleStudySecondaryChange}
              onClose={study.closeStudy}
              onNavigateChapter={study.navigateChapter}
              onFocusPericope={study.focusPericope}
            />
          </div>
        </aside>
      )}
      </div>

      {/* Mobile / tablet (<1024px): slide-out drawer */}
      {!isDesktopLayout && study.isOpen && study.target && (
        <div className="study-mobile">
          <div
            aria-hidden="true"
            onClick={study.closeStudy}
            className="study-mobile-overlay"
          />
          <aside
            aria-label="Side-by-side study pane"
            role="dialog"
            aria-modal="true"
            className="study-mobile-drawer"
          >
            <StudyPane
              target={study.target}
              primary={studyPrimary}
              secondary={studySecondary}
              onPrimaryChange={handleStudyPrimaryChange}
              onSecondaryChange={handleStudySecondaryChange}
              onClose={study.closeStudy}
              onNavigateChapter={study.navigateChapter}
              onFocusPericope={study.focusPericope}
            />
          </aside>
        </div>
      )}
    </div>
  );
}
