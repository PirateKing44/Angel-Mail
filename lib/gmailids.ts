// The Gmail API paths GmailProvider.call() may reach: segments of Gmail's own id characters only, so
// an id an agent passes ("<id>/trash?") can't turn one call into another (SEC.2). Pure, tested in
// test/hardening.test.ts.
export const GMAIL_PATH = /^(\/[A-Za-z0-9_-]+)+$/;
