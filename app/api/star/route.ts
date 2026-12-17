import { apiError, requireEmail } from "@/lib/auth.ts";
import { starPreview, starRepo } from "@/lib/starprompt.ts";

// The repository the app asks a star for (lib/starprompt.ts) and its count, while it is public. GitHub
// answers 404 for a private repository, so until it goes public this says there is nothing to ask for.
// Read once an hour per server: GitHub allows 60 unauthenticated reads an hour. With STAR_PREVIEW=1 it
// answers the repository anyway (lib/starprompt.ts starPreview), so the ask can be tried before launch.
type Star = { repo: string; url: string; stars: number } | { repo: null };

const HOUR = 3600_000;
let cached: { at: number; repo: string; value: Star } | null = null;

async function lookup(repo: string | null, preview: boolean): Promise<Star> {
  if (!repo) return { repo: null };
  const shown = await fromGitHub(repo);
  if (shown.repo || !preview) return shown;
  return { repo, url: `https://github.com/${repo}`, stars: 0 };
}

async function fromGitHub(repo: string): Promise<Star> {
  const r = await fetch(`https://api.github.com/repos/${repo}`, {
    headers: { accept: "application/vnd.github+json", "user-agent": "angel-mail" },
    signal: AbortSignal.timeout(5000),
    cache: "no-store",
  }).catch(() => null);
  if (!r?.ok) return { repo: null };
  const j = (await r.json().catch(() => null)) as { private?: boolean; stargazers_count?: number } | null;
  if (!j || j.private) return { repo: null };
  return { repo, url: `https://github.com/${repo}`, stars: typeof j.stargazers_count === "number" ? j.stargazers_count : 0 };
}

export async function GET() {
  try {
    await requireEmail();
    const repo = starRepo(process.env);
    const preview = starPreview(process.env);
    const key = `${repo}${preview ? " preview" : ""}`;
    if (!cached || cached.repo !== key || Date.now() - cached.at > HOUR) cached = { at: Date.now(), repo: key, value: await lookup(repo, preview) };
    return Response.json(cached.value, { headers: { "cache-control": "private, max-age=3600" } });
  } catch (e) {
    return apiError(e);
  }
}
