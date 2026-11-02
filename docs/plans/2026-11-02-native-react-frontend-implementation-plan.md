# Native React Frontend Implementation Plan

This plan implements the approved design in `2026-11-02-native-react-frontend-design.md`.

1. **Replace utility styling.** Convert `src/styles/globals.css` and client component classes to standard CSS. Preserve the existing theme variables, responsive layouts, typography, dark mode, and visible states. Remove Tailwind-specific configuration and PostCSS wiring when no longer referenced.

2. **Replace routing and shared UI packages.** Change `/` and `/chat` to normal anchors and select the page from `location.pathname` in `src/App.tsx`. Replace `components/ui` wrappers with semantic HTML and small local React components as needed. Add local inline SVG icons; remove Lucide and React Router imports.

3. **Replace the chat SDK hook.** Add a typed client transport for the existing `/api/chat` request and AI SDK UI stream response. Move message history, loading, error, stop, retry, phase metadata, and rate-limit-header handling into a focused React hook. Keep the worker protocol unchanged.

4. **Replace Markdown and citation UI dependencies.** Port message formatting to a text-safe React renderer for the CommonMark/GFM features listed in the design. Preserve verse cards, original-language tokens, copy actions, structured response metadata, Peshitta, and study links.

5. **Replace study pane primitives.** Port accordion and popover behavior to native details/summary or local accessible React controls. Preserve translation comparison, chapter/pericope navigation, focused verse scrolling, Escape/outside-click behavior, and query-string synchronization.

6. **Remove obsolete dependencies and document the stack.** Remove frontend packages only after the client no longer imports them. Keep React/React DOM, Vite and its React integration, TypeScript, repository tooling, and packages still used by Worker/scripts. Update the README technology-stack summary to match.

7. **Check the resulting source and build setup.** Confirm the code has no removed-library imports or Tailwind utility classes, then run the TypeScript check and a Vite client build. Do not change Worker or data-pipeline behavior.
