import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { APP_NAME } from "@/lib/brand.ts";
import { currentEmail } from "@/lib/auth.ts";
import { edition } from "@/lib/editionserver.ts";
import { Welcome } from "@/components/Welcome.tsx";
import "../setup/setup.css";

// Where a new sign-up lands (lib/edition.ts onboarding): the edition's steps, drawn from data. A
// self-hosted copy has none and goes straight to the inbox, as does anyone not signed in.
export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: `Welcome to ${APP_NAME}`, robots: { index: false, follow: false } };

export default async function WelcomePage() {
  const owner = await currentEmail();
  if (!owner || !(await edition().onboarding(owner))) redirect("/");
  return <Welcome />;
}
