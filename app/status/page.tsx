import type { Metadata } from "next";
import { APP_NAME } from "@/lib/brand.ts";
import { statusPageUrl } from "@/lib/health.ts";
import { StatusPage } from "@/components/StatusPage.tsx";
import "./status.css";

// The public status page (roadmap M4.5): what /api/health says, in words, refreshed every minute. It
// reads nothing else, so it shows no more than the health check does. An outside status page, when
// STATUS_PAGE_URL is set, is linked for incident history.
export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: `${APP_NAME} status`, robots: { index: false, follow: false } };

export default function Status() {
  return <StatusPage app={APP_NAME} history={statusPageUrl(process.env)} />;
}
