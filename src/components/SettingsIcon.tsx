import type { ReactNode } from 'react';

const glyphs = {
  wallet: <><path d="M19 8V6a2 2 0 0 0-2-2L5 7a2 2 0 0 0-2 2v10a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-3M5 8h14a1 1 0 0 1 1 1v2"/><path d="M16.5 11H21v5h-4.5a2.5 2.5 0 0 1 0-5Z"/><path d="M17 13.5h.2"/></>,
  category: <><rect x="4" y="3.5" width="6" height="7" rx="1.2"/><rect x="14" y="3.5" width="6" height="7" rx="1.2"/><rect x="4" y="14" width="6" height="7" rx="1.2"/><rect x="14" y="14" width="6" height="7" rx="1.2"/></>,
  tag: <><path d="M20.5 5v7l-8.7 8.4a1.7 1.7 0 0 1-2.4 0l-5.8-5.8a1.7 1.7 0 0 1 0-2.4L12 3.5h7a1.5 1.5 0 0 1 1.5 1.5Z"/><circle cx="16.6" cy="7.5" r=".7"/></>,
  folder: <path d="M3 7a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"/>,
  cycle: <><path d="M12 5a7 7 0 0 1 6.5 4.4L21 7m0 0v4h-4M12 19a7 7 0 0 1-6.5-4.4L3 17m0 0v-4h4"/><path d="M5 10a7.2 7.2 0 0 1 12-3.4M19 14a7.2 7.2 0 0 1-12 3.4"/></>,
  backup: <><rect x="3" y="4" width="18" height="5" rx="1.4"/><path d="M5 9v10a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V9m-3.5 7v-1a2 2 0 0 0-2-2h-4m2-2-2 2 2 2"/></>,
  storage: <><ellipse cx="12" cy="5.4" rx="7.5" ry="3.3"/><path d="M4.5 5.4v13.2c0 1.8 3.4 3.3 7.5 3.3s7.5-1.5 7.5-3.3V5.4M4.5 12c0 1.8 3.4 3.3 7.5 3.3s7.5-1.5 7.5-3.3"/></>,
  cash: <><rect x="2.5" y="5.5" width="19" height="13" rx="2"/><circle cx="12" cy="12" r="2.6"/><path d="M6 12h.5m11 0h.5"/></>,
  card: <><rect x="2.5" y="5" width="19" height="14" rx="2"/><path d="M3 10h18M6 15h4"/></>,
  search: <><circle cx="10.5" cy="10.5" r="5.5"/><path d="m15 15 5 5"/></>,
  back: <path d="m14 6-6 6 6 6"/>,
  next: <path d="m10 5 6 7-6 7"/>,
  target: <><circle cx="11" cy="13" r="8"/><circle cx="11" cy="13" r="4"/><path d="m11 13 9-9m-4 0h4v4"/></>,
  bars: <path d="M4 20v-7m5 7V8m5 12V4m5 16V10" strokeWidth="3" />,
  pie: <><path d="M11 3a9 9 0 1 0 10 10H11Z" fill="currentColor" stroke="none"/><path d="M13 3v8h8a9 9 0 0 0-8-8Z" fill="currentColor" stroke="none"/></>,
  alert: <><circle cx="12" cy="12" r="9" fill="currentColor" stroke="none"/><path d="M12 7.5v5M12 16h.01" stroke="white"/></>,
  github: <path fill="currentColor" stroke="none" d="M12 2a10 10 0 0 0-3.16 19.49c.5.1.68-.22.68-.48v-1.87c-2.78.6-3.37-1.18-3.37-1.18-.46-1.16-1.1-1.47-1.1-1.47-.91-.62.07-.61.07-.61 1 .07 1.53 1.03 1.53 1.03.9 1.52 2.34 1.08 2.91.83.09-.65.35-1.08.63-1.33-2.22-.25-4.55-1.11-4.55-4.94 0-1.09.39-1.98 1.03-2.68-.1-.25-.45-1.26.1-2.63 0 0 .84-.27 2.75 1.02A9.6 9.6 0 0 1 12 6.84c.85 0 1.71.11 2.51.34 1.91-1.29 2.75-1.02 2.75-1.02.55 1.37.2 2.38.1 2.63.64.7 1.03 1.59 1.03 2.68 0 3.84-2.34 4.69-4.57 4.94.36.31.68.91.68 1.84v2.76c0 .27.18.58.69.48A10 10 0 0 0 12 2Z"/>,
} satisfies Record<string, ReactNode>;

export function SettingsIcon({ name }: { name: keyof typeof glyphs }) {
  return <svg className="settings-icon" aria-hidden="true" focusable="false" viewBox="0 0 24 24"
    fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round">
    {glyphs[name]}
  </svg>;
}
