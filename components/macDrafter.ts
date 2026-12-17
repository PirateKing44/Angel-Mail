"use client";

// Draft for me through Claude Code in the Mac app (cli/claude-code.mjs, desktop/preload.cjs): free on
// the owner's own plan, only when Draft for me is pressed. In a browser or on the iPhone there is no
// bridge and the server decides.

type ClaudeOut = { ok: true; json: unknown } | { ok: false; error: string };
type Bridge = { status: () => Promise<{ available: boolean; host?: string }>; draft: (req: { system: string; prompt: string; schema: unknown }) => Promise<ClaudeOut> };

export function desktopClaude(): Bridge | null {
  if (typeof window === "undefined") return null;
  return ((window as unknown as { sterlingDesktop?: { claude?: Bridge } }).sterlingDesktop?.claude as Bridge) || null;
}
