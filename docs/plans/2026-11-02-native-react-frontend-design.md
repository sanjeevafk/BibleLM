# Native React Frontend Design

**Status:** Approved
**Date:** 2026-11-02

## Intent

Keep React, React DOM, Vite, and TypeScript. Remove the other frontend UI/runtime libraries and replace their roles with React components, standard CSS, and browser APIs. This keeps the current app and its deployment shape while reducing frontend dependencies.

The scope is the browser frontend only. Dependencies still used by the Worker, data builders, tests, linting, or development tooling remain. In particular, the Worker uses the `ai` package to produce its current UI message stream, so that package stays.

## Current frontend

The client is a Vite-built React/TypeScript app with `/` and `/chat` routes. React Router handles navigation, Tailwind supplies most layout and visual styling, shared controls wrap Radix primitives, Lucide supplies icons, and `@ai-sdk/react` manages chat messages and streaming.

The chat UI also renders streamed Markdown, verse citation cards, original-language details, translation selection, copy/retry/stop controls, and a responsive study pane. Study state is shareable through `?study=` and `?pericope=` query parameters. The Worker returns an AI SDK UI message stream with text deltas and response metadata.

## Goals

- Keep the current home and chat screens, responsive layouts, and user-facing behavior.
- Keep React, React DOM, Vite, TypeScript, and the Vite React integration used for development.
- Remove frontend presentation/runtime libraries, including React Router, the React AI SDK hook, Tailwind, Radix-based wrappers, Lucide, and React Markdown packages.
- Use standard CSS and native browser APIs without adding replacement UI dependencies.
- Keep the Worker API and chat stream contract unchanged.
- Render model text safely, without inserting untrusted content through `innerHTML`.

## Non-goals

- Rewriting the Worker, retrieval pipeline, database access, or data build scripts.
- Removing backend packages that remain in use.
- Removing Vite, TypeScript, React, test/lint tools, or unrelated build tooling.
- Redesigning the product or changing the app's content and features.

## Approaches considered

1. **Keep React, Vite, and TypeScript; replace frontend support libraries with native code. Selected by the user.** This reduces frontend dependencies while preserving the current component model and build workflow.
2. **Keep the existing frontend libraries.** This is the smallest change but does not meet the dependency-reduction request.
3. **Remove React and Vite as well.** This would be a larger rewrite and conflicts with the user's instruction to keep both.

## Design decisions

- **Routing:** Use ordinary same-origin links for `/` and `/chat`; let the browser handle navigation and back/forward history. The app selects the screen from `location.pathname`. Preserve the existing unknown-path redirect to `/` and study query parameters.
- **Styling:** Replace utility classes with feature-level CSS and the existing CSS variables for colors, fonts, and theme. Keep the current visual hierarchy and responsive behavior. Use CSS keyframes for existing loading and entrance effects.
- **Controls and icons:** Use native buttons, selects, textareas, and `details`/`summary` where they fit. Implement remaining dialogs/popovers with small accessible React components using focus, keyboard, and outside-click handling. Replace Lucide with local inline SVG icons. Delete UI wrappers once their behavior is ported.
- **Chat transport:** Replace `useChat` with a small typed client hook based on `fetch`, `ReadableStream`, and `AbortController`. Send the request shape accepted by `parseChatRequest` (`messages` plus `translation`) and decode the existing AI SDK stream's start, text-delta, finish, and error records. Preserve progressive text, response metadata, rate-limit headers, stop, retry, and conversation history. Do not change the Worker protocol.
- **Message rendering:** Keep citation extraction and structured response handling. Replace React Markdown and remark-gfm with a small renderer that builds React elements from text. Support the current CommonMark/GFM features enabled today: headings, paragraphs, emphasis, links, ordered and unordered lists, block quotes, inline/fenced code, tables, strikethrough, task lists, and autolinks. Preserve verse formatting and original-language tokens. Treat raw model HTML as text, allow only safe link protocols, and never use `innerHTML`. Preserve citation copy/study actions, expandable original-language sections, and Peshitta text.
- **Study pane:** Keep the current chapter loading, translation comparison, pericope navigation, verse focus, and URL synchronization. Replace Radix accordion/popover behavior with native elements or focused React implementations, including Escape and outside-click handling.
- **Dependency cleanup:** Remove frontend packages after their imports are gone. Keep the Vite React integration, TypeScript types, and non-UI project tools. Keep packages used by Worker routes and build scripts even if they appear in the same package manifest.

## Acceptance criteria

- `/` and `/chat` work through normal browser navigation; back/forward and study deep links continue to work.
- The existing chat flow retains translation selection, streaming progress, stop, retry, rate-limit warning, response metadata, citations, copy actions, and study-pane interactions.
- Current message content renders with the supported formatting and original-language details, and model output is never passed to `innerHTML`.
- The screens use standard CSS without Tailwind utility classes or frontend UI-library imports.
- Frontend code no longer imports React Router, `@ai-sdk/react`, React Markdown, remark-gfm, Lucide, Radix wrappers, or class/style helper packages.
- Worker behavior, API request/response contracts, and retrieval/data code remain unchanged.

## Builder calls

- Preserve the current visual design and features; this is a dependency migration, not a product redesign.
- Keep React/Vite development tooling and TypeScript because the user explicitly retained them or chose them in this conversation.
- Keep backend and repository tooling packages when they are still used outside the browser UI.
