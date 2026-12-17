// The demo mailbox's owner (roadmap M3.1): a made-up person at a made-up company, on reserved
// example domains only (RFC 2606), so the demo, its screenshots and the tests never show a real
// person. Pure and shared: lib/demo.ts builds the mailbox around it, the API routes use DEMO_OWNER as
// the signed-in address in demo mode, and test/brand.test.ts checks it stays neutral.
export const DEMO_PERSONA = {
  name: "Alex Morgan",
  first: "Alex",
  email: "alex@example.com",
  company: "Morgan & Reed Advisory",
  site: "https://example.com/",
  phone: "555-0100",
} as const;

// The owner every demo-mode request runs as.
export const DEMO_OWNER: string = DEMO_PERSONA.email;
