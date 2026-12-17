// "Sent with Angel Mail" (roadmap UI.9, 2026-11-06): one small line under the signature of every
// email sent from the app, with a link to the product's site, so the people who get the email can find
// it. On for everyone by default; Settings → Inbox → Sending turns it off (`MailSettings.sentWith`).
// Pure and tested in test/sentwith.test.ts; lib/sendmail.ts decides, lib/compose.ts places it.
//
// It goes after the signature and before the quoted thread, outside the new text, so tracked mail never
// rewrites its link into a click link and the owner's click counts only cover links they wrote. The plain
// text part comes from the HTML as usual: "Sent with Angel Mail (https://angelmail.io)".
import { APP_NAME } from "./brand.ts";

export const SITE_URL = "https://angelmail.io";

// The class marks the line, so a body that already carries one (a draft started from a sent email)
// doesn't get a second.
export const SENT_WITH_CLASS = "angel-sent-with";

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export function sentWithBlock(name: string = APP_NAME, url: string = SITE_URL): string {
  return (
    `<div><br></div><div class="${SENT_WITH_CLASS}" style="color:#8a8a8a;font-size:12px">` +
    `Sent with <a href="${esc(url)}" style="color:#8a8a8a">${esc(name)}</a></div>`
  );
}

export const hasSentWith = (html: string): boolean => html.includes(`class="${SENT_WITH_CLASS}"`);
