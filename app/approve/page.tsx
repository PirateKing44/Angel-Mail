import { redirect } from "next/navigation";
import { approveRedirect } from "@/lib/queue.ts";

// Approval links agents handed out before the review queue (`/approve?id=…`) open the item there.
export default async function ApprovePage({ searchParams }: { searchParams: Promise<{ id?: string }> }) {
  redirect(approveRedirect((await searchParams).id));
}
