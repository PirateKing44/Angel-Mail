// Search suggestions are deliberately short-lived. Mail queries can contain personal details, so they
// belong to the active app session only, never browser or desktop-profile storage.
export const MAX_RECENT_SEARCHES = 8;

export function rememberSearch(recent: string[], query: string): string[] {
  const clean = query.trim();
  if (!clean) return recent;
  return [clean, ...recent.filter((item) => item !== clean)].slice(0, MAX_RECENT_SEARCHES);
}
