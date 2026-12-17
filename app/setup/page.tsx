import { config } from "@/lib/config.ts";
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { APP_NAME } from "@/lib/brand.ts";
import { setupGate, setupStatus } from "@/lib/setup.ts";
import { currentEmail } from "@/lib/auth.ts";
import { edition } from "@/lib/editionserver.ts";
import { SetupWizard } from "@/components/SetupWizard.tsx";
import "./setup.css";

// The first-run setup page (lib/setup.ts). Anyone may open it while the server isn't set up; after
// that only the signed-in owner. Everyone else is sent to sign-in ("/"): that is also where the open
// page lands when the last secret is pasted and it reloads (/api/setup still answers them 404).
export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: `Set up ${APP_NAME}`, robots: { index: false, follow: false } };

export default async function SetupPage() {
  if (setupGate(setupStatus(process.env, edition().signIn.signUp() !== null, config().tenancy === "multi"), await currentEmail()) === "refused") redirect("/");
  return <SetupWizard />;
}
