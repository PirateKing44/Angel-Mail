// The right panel's width (contact, search tips, agent draft preview): dragged from its left edge,
// remembered per device. Pure, shared by the client and the tests.

export const PANEL_DEFAULT = 320;
export const PANEL_MIN = 240;
export const PANEL_MAX = 640;
export const PANEL_STEP = 16; // ← → on the focused handle
// The list or conversation keeps at least this much beside a wide panel.
export const MAIN_MIN = 420;

// A width the layout can hold: between PANEL_MIN and PANEL_MAX, and never so wide that the middle
// column (window minus the rail, folder panel and panel) drops below MAIN_MIN.
export function clampPanel(width: number, room = Infinity): number {
  if (!Number.isFinite(width)) return PANEL_DEFAULT;
  const max = Math.max(PANEL_MIN, Math.min(PANEL_MAX, room - MAIN_MIN));
  return Math.round(Math.min(max, Math.max(PANEL_MIN, width)));
}

// The saved value from localStorage; anything unreadable is the default.
export function savedPanel(raw: string | null | undefined): number {
  const n = Number(raw);
  return raw && Number.isFinite(n) ? clampPanel(n) : PANEL_DEFAULT;
}
