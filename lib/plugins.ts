// The plugins for ChatGPT, Claude and Grok Bot (roadmap PL.1, docs/PLUGINS.md). Pure, tested in
// test/plugins.test.ts. The plugins themselves live in the public repo PLUGINS_REPO and point at the
// cloud's MCP server; a self-hosted server is connected the way Settings → AI connections shows.

export const PLUGINS_REPO = "PirateKing44/angel-mail-plugins";
export const PLUGIN_NAME = "angel-mail";
export const CLOUD_MCP_URL = "https://app.angelmail.io/mcp";

// OpenAI's Plugins dashboard checks the domain by fetching /.well-known/openai-apps-challenge and
// expects the token it showed. Only a plain token (letters, digits, - _ . : =, at most 512) is served;
// anything else counts as unset, so this route can never serve markup or a second line.
export function openaiChallenge(env: Record<string, string | undefined> = process.env): string | null {
  const t = String(env.OPENAI_APPS_CHALLENGE || "").trim();
  return /^[A-Za-z0-9_.:=-]{1,512}$/.test(t) ? t : null;
}
