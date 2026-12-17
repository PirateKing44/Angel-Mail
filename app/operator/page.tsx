import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { APP_NAME } from "@/lib/brand.ts";
import { currentEmail } from "@/lib/auth.ts";
import { edition } from "@/lib/editionserver.ts";
import { Operator } from "@/components/Operator.tsx";
import "../setup/setup.css";

// The page of whoever runs the service (lib/edition.ts operator): invites, billing setup, accounts,
// routing, costs. Not linked from the app and not in Settings. Signed out goes to the sign-in page;
// anyone signed in who isn't the operator gets the 404 of a page that doesn't exist.
export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: `Operator · ${APP_NAME}`, robots: { index: false, follow: false } };

export default async function OperatorPage() {
  const owner = await currentEmail();
  if (!owner) redirect("/");
  if (!edition().isOperator(owner)) notFound();
  return <Operator />;
}
