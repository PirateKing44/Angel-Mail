// The message a failed request may show. The app's own errors (plain Error) are written for the owner;
// those of the database, the JavaScript engine and libraries say how the server works, so they stay in
// the log (ZAP: Application Error Disclosure).
export const UNEXPECTED = "Something went wrong on the server. Try again in a moment.";
export function ownWordsOnly(e: unknown): string {
  if (!(e instanceof Error) || !e.message) return UNEXPECTED;
  // Errors that carry an HTTP status are made to be answered with (HttpError, SkillCheckError, a model
  // provider's refusal of the owner's own key).
  if (typeof (e as { status?: unknown }).status === "number") return e.message;
  const plain = e.constructor === Error && !("code" in e) && !("severity" in e) && !e.cause;
  return plain ? e.message : UNEXPECTED;
}
