const PATHS = {
  search: <><circle cx="11" cy="11" r="6.5" fill="none" stroke="currentColor" strokeWidth="1.8" /><path d="M16 16l4.5 4.5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" /></>,
  lock: <><rect x="5" y="10.5" width="14" height="10" rx="2.5" fill="none" stroke="currentColor" strokeWidth="1.8" /><path d="M8.5 10.5V8a3.5 3.5 0 0 1 7 0v2.5" fill="none" stroke="currentColor" strokeWidth="1.8" /></>,
  gear: <><circle cx="12" cy="12" r="3" fill="none" stroke="currentColor" strokeWidth="1.8" /><path d="M12 3v2.5M12 18.5V21M3 12h2.5M18.5 12H21M5.6 5.6l1.8 1.8M16.6 16.6l1.8 1.8M5.6 18.4l1.8-1.8M16.6 7.4l1.8-1.8" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" /></>,
  back: <path d="M14.5 5.5L8 12l6.5 6.5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />,
  close: <path d="M6.5 6.5l11 11M17.5 6.5l-11 11" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />,
  send: <path d="M4 12h13M12 6l6 6-6 6" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />,
  people: <><circle cx="9" cy="8.5" r="3.2" fill="none" stroke="currentColor" strokeWidth="1.8" /><path d="M3.5 19c.6-3.2 2.8-5 5.5-5s4.9 1.8 5.5 5M15.5 5.6a3 3 0 0 1 0 5.8M17.5 14.4c1.6.6 2.7 2.2 3 4.6" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" /></>,
  chats: <path d="M4.5 6.5A2.5 2.5 0 0 1 7 4h10a2.5 2.5 0 0 1 2.5 2.5v7A2.5 2.5 0 0 1 17 16h-6.5L6 19.5V16h0.5A2 2 0 0 1 4.5 14Z" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" />,
  copy: <><rect x="8.5" y="8.5" width="11" height="11" rx="2.5" fill="none" stroke="currentColor" strokeWidth="1.8" /><path d="M15.5 5.5A2 2 0 0 0 13.5 4.5H7a2.5 2.5 0 0 0-2.5 2.5v6.5a2 2 0 0 0 1 1.7" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" /></>,
  device: <><rect x="7" y="3.5" width="10" height="17" rx="2.5" fill="none" stroke="currentColor" strokeWidth="1.8" /><path d="M11 17.5h2" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" /></>,
  phone: <path d="M8 4.5H5.8a1.3 1.3 0 0 0-1.3 1.4C5 13 11 19 18.1 19.5a1.3 1.3 0 0 0 1.4-1.3V16l-3.6-1.5-1.8 1.8a10 10 0 0 1-5-5l1.8-1.8z" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" />,
  exit: <path d="M10 5H6a1 1 0 0 0-1 1v12a1 1 0 0 0 1 1h4M14 8l4 4-4 4M18 12H9" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />,
  plus: <path d="M12 5.5v13M5.5 12h13" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" />,
  logout: <path d="M14 5h4a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1h-4M10 8l-4 4 4 4M6 12h9" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />,
};

export type IconName = keyof typeof PATHS;

export function Icon({ name, size = 20 }: { name: IconName; size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">{PATHS[name]}</svg>;
}

/** Up to two initials: «Соня Кравець» gives «СК», «Борис» gives «Б». */
export const initial = (name: string) => {
  const words = name.trim().split(/\s+/).filter((w) => /\p{L}/u.test(w[0] ?? ""));
  return (words.slice(0, 2).map((w) => w[0]).join("") || name.trim().slice(0, 1) || "?").toUpperCase();
};

/** One of five soft avatar tones, stable for an id. */
export const tone = (id: string) => {
  let h = 0;
  for (const ch of id) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return `tone-${(h % 5) + 1}`;
};
