import { openaiChallenge } from "@/lib/plugins.ts";

// OpenAI's domain check for a plugin listing (roadmap PL.1): the token its Plugins dashboard shows,
// set as OPENAI_APPS_CHALLENGE. Not a secret (anyone can read it here once set); 404 while unset.
export function GET() {
  const token = openaiChallenge();
  if (!token) return new Response("Not found", { status: 404 });
  return new Response(token, { headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" } });
}
