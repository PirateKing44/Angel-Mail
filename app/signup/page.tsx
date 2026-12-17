import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { APP_NAME } from "@/lib/brand.ts";
import { currentEmail } from "@/lib/auth.ts";
import { edition } from "@/lib/editionserver.ts";
import { signUpHref } from "@/lib/signuplink.ts";
import "./signup.css";

// Between the sign-up button and Google (lib/edition.ts SignUpGuide): what to click on Google's own
// pages, drawn from the edition's data. Without a guide (a self-hosted copy, or Google has verified the
// app) it is the sign-in page, as it is for anyone signed in already.
export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: `Sign up · ${APP_NAME}`, robots: { index: false, follow: false } };

export default async function SignUpPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const p = await searchParams;
  const guide = edition().signIn.signUp()?.guide;
  const back = signUpHref("/", { invite: p.invite, ref: p.ref });
  if (!guide || (await currentEmail())) redirect(back);
  const { src, still, width, height, alt } = guide.image;
  return (
    <main className="signup">
      <div className="signup-inner">
        <header className="signup-head">
          {/* People also arrive here straight from the site's plans, so it says where they are. */}
          <a className="signup-brand" href={back}>
            <img src="/icon-192.png" width={32} height={32} alt="" />
            {APP_NAME}
          </a>
          <h1>{guide.title}</h1>
          <p>{guide.note}</p>
        </header>
        <picture className="signup-picture">
          <source media="(prefers-reduced-motion: reduce)" srcSet={still} />
          <img src={src} width={width} height={height} alt={alt} />
        </picture>
        <div className="signup-side">
          <ol className="signup-steps">
            {guide.steps.map((s) => (
              <li key={s.title}>
                <strong>{s.title}</strong>
                {s.note && <span>{s.note}</span>}
              </li>
            ))}
          </ol>
          <div className="signup-actions">
            <a className="btn primary big" href={signUpHref("/api/auth/google", p)}>
              {guide.button}
            </a>
            <a className="signup-back" href={back}>
              Back
            </a>
          </div>
        </div>
      </div>
    </main>
  );
}
