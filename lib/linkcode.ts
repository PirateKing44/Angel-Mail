// The code an app gets back after adding an inbox (sterlingmail://linked?account=<code>), shared with
// the client so it knows to hand the code back (lib/linkconfirm.ts makes and opens it). No imports:
// the web app reads this (SEC.2).
export const LINK_CODE_PREFIX = "lc.";
export const isLinkCode = (v: string | null | undefined): v is string => typeof v === "string" && v.startsWith(LINK_CODE_PREFIX);
