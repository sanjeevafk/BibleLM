import type { ReactNode, SVGProps } from 'react';

export type IconName =
  | 'book-open' | 'sparkles' | 'languages' | 'search' | 'chevron-right'
  | 'chevron-left' | 'chevron-down' | 'moon' | 'sun' | 'github' | 'layers' | 'copy' | 'check'
  | 'arrow-down' | 'arrow-up' | 'plus' | 'rotate' | 'square' | 'book-open-text'
  | 'close' | 'loader' | 'quote' | 'message-circle' | 'send';

const shapes: Record<IconName, ReactNode> = {
  'book-open': <><path d="M12 7v14" /><path d="M3 18V5a2 2 0 0 1 2-2h2a5 5 0 0 1 5 5 5 5 0 0 1 5-5h2a2 2 0 0 1 2 2v13" /><path d="M3 18a2 2 0 0 0 2 2h2a5 5 0 0 1 5 1 5 5 0 0 1 5-1h2a2 2 0 0 0 2-2" /></>,
  sparkles: <><path d="m12 3 1.3 5.7L19 10l-5.7 1.3L12 17l-1.3-5.7L5 10l5.7-1.3L12 3Z" /><path d="m19 16 .7 2.3L22 19l-2.3.7L19 22l-.7-2.3L16 19l2.3-.7L19 16Z" /><path d="m5 2 .6 2.4L8 5l-2.4.6L5 8l-.6-2.4L2 5l2.4-.6L5 2Z" /></>,
  languages: <><path d="m5 8 6 6" /><path d="m4 14 7-7 2-3" /><path d="M2 5h12" /><path d="M7 2h2" /><path d="M14 21 20 9l6 12" /><path d="M16 17h8" /></>,
  search: <><circle cx="10.8" cy="10.8" r="6.8" /><path d="m16 16 5 5" /></>,
  'chevron-right': <path d="m9 18 6-6-6-6" />,
  'chevron-left': <path d="m15 18-6-6 6-6" />,
  'chevron-down': <path d="m6 9 6 6 6-6" />,
  moon: <path d="M20.8 14.2A8.8 8.8 0 0 1 9.8 3.2 9 9 0 1 0 20.8 14.2Z" />,
  sun: <><circle cx="12" cy="12" r="4" /><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41m11.32 11.32 1.41 1.41M2 12h2m16 0h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41" /></>,
  github: <><path d="M9 19c-4.3 1.4-4.3-2.5-6-3m12 6v-3.9a3.4 3.4 0 0 0-.9-2.7c3-.3 6.2-1.5 6.2-6.7a5.2 5.2 0 0 0-1.4-3.6 4.8 4.8 0 0 0-.1-3.6S17.6 1.2 15 3a13.2 13.2 0 0 0-7 0C5.4 1.2 4.2 1.5 4.2 1.5a4.8 4.8 0 0 0-.1 3.6 5.2 5.2 0 0 0-1.4 3.6c0 5.2 3.2 6.4 6.2 6.7A3.4 3.4 0 0 0 8 18v4" /></>,
  layers: <><path d="m12 3 9 5-9 5-9-5 9-5Z" /><path d="m3 12 9 5 9-5M3 16l9 5 9-5" /></>,
  copy: <><rect x="8" y="8" width="13" height="13" rx="2" /><path d="M16 8V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h3" /></>,
  check: <path d="m5 12 4 4L19 6" />,
  'arrow-down': <><path d="M12 4v15" /><path d="m6 13 6 6 6-6" /></>,
  'arrow-up': <><path d="M12 20V5" /><path d="m6 11 6-6 6 6" /></>,
  plus: <><path d="M12 5v14M5 12h14" /></>,
  rotate: <><path d="M3 12a9 9 0 1 0 2.6-6.4L3 8" /><path d="M3 3v5h5" /><path d="M12 7v5l3 2" /></>,
  square: <rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor" stroke="none" />,
  'book-open-text': <><path d="M12 7v14" /><path d="M3 18V5a2 2 0 0 1 2-2h2a5 5 0 0 1 5 5 5 5 0 0 1 5-5h2a2 2 0 0 1 2 2v13" /><path d="M6 8h2m-2 3h3m7-3h2m-2 3h3" /></>,
  close: <><path d="m18 6-12 12M6 6l12 12" /></>,
  loader: <><path d="M12 2v4m0 12v4M4.93 4.93l2.83 2.83m8.48 8.48 2.83 2.83M2 12h4m12 0h4M4.93 19.07l2.83-2.83m8.48-8.48 2.83-2.83" /></>,
  quote: <><path d="M3 21c3 0 6-2 6-7V5H3v7h4c0 3-1 4-4 5v4Z" /><path d="M14 21c3 0 6-2 6-7V5h-6v7h4c0 3-1 4-4 5v4Z" /></>,
  'message-circle': <path d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z" />,
  send: <><path d="m22 2-7 20-4-9-9-4Z" /><path d="M22 2 11 13" /></>,
};

export function Icon({
  name,
  className,
  ...props
}: SVGProps<SVGSVGElement> & { name: IconName }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      {...props}
    >
      {shapes[name]}
    </svg>
  );
}
