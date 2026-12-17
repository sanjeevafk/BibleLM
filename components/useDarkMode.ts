import { useCallback, useEffect, useState } from 'react';

const DARK_MODE_STORAGE_KEY = 'biblelm-dark-mode';

function safeMatchMedia(query: string): MediaQueryList | null {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return null;
  try {
    return window.matchMedia(query);
  } catch {
    return null;
  }
}
function readInitialDarkMode(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const stored = window.localStorage.getItem(DARK_MODE_STORAGE_KEY);
    if (stored !== null) return stored === 'true';
  } catch {
    // Storage can be blocked in private/restricted contexts.
  }
  return safeMatchMedia('(prefers-color-scheme: dark)')?.matches ?? false;
}

export function useDarkMode() {
  const [isDarkMode, setIsDarkMode] = useState<boolean>(readInitialDarkMode);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', isDarkMode);
    if (typeof window !== 'undefined') {
      try {
        window.localStorage.setItem(DARK_MODE_STORAGE_KEY, String(isDarkMode));
      } catch {
        // Ignore storage write failures in restricted contexts.
      }
    }
  }, [isDarkMode]);

  const toggleDarkMode = useCallback(() => {
    setIsDarkMode((prev) => !prev);
  }, []);

  return { isDarkMode, toggleDarkMode };
}

export function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState<boolean>(() => safeMatchMedia(query)?.matches ?? false);

  useEffect(() => {
    const media = safeMatchMedia(query);
    if (!media) {
      setMatches(false);
      return;
    }
    setMatches(media.matches);
    const onChange = (event: MediaQueryListEvent) => setMatches(event.matches);
    if (typeof media.addEventListener === 'function') {
      media.addEventListener('change', onChange);
      return () => media.removeEventListener('change', onChange);
    }
    // Fallback for older Safari/WebKit MediaQueryList implementations.
    media.addListener(onChange);
    return () => media.removeListener(onChange);
  }, [query]);

  return matches;
}
