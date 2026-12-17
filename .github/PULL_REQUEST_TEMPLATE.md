<!-- Thanks for contributing! CONTRIBUTING.md has the setup and the details behind each box. -->

## What and why

<!-- What this changes, and the problem it solves. Link the issue if there is one. -->

## How it was checked

<!-- Tests added or changed, and what you tried by hand (in the demo mailbox, ideally). Screenshots for anything you can see. -->

## Checklist

- [ ] `npm test && npm run typecheck && npm run build` passes
- [ ] Nothing is sent without the owner: agents and new code only draft, queue or propose
- [ ] Email content is treated as data: model answers are checked against a fixed schema
- [ ] Works in the demo mailbox (`DEMO_MODE=1 npm run dev`)
- [ ] No names, addresses, URLs, ids, secrets or real mail in code, tests or screenshots; settings come from config or env
- [ ] Schema changes are a new numbered migration (`lib/migrations.ts`), never an edit to a merged one
- [ ] Docs and `AGENTS.md` Layout updated if files moved or behaviour changed
- [ ] My own work, clean-room (no code, names, copy or assets from other products), and I have signed the CLA (the bot asks on your first pull request)

## Open questions

<!-- Anything you weren't sure about or left out on purpose. -->
