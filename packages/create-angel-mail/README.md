# create-angel-mail

Start your own [Angel Mail](https://angelmail.io), an email client for people who work with AI agents. Free and open source (AGPL-3.0).

```bash
npx create-angel-mail my-mail --email you@gmail.com
cd my-mail && npm install && npm run dev
```

It downloads the app and writes `.env.local` with your address and fresh secrets, made on your computer and never sent anywhere. `npm run dev` then prints a `/setup` link that walks you through your own Google app; paste its client ID and secret into `.env.local` and sign in. Needs Node 22 and git.

`--docker` sets it up for Docker Compose instead; `--help` lists the rest. [Run it yourself](https://github.com/PirateKing44/Angel-Mail/blob/main/docs/REFERENCE.md#run-it-yourself) has every step, on your computer, a server with Docker, or Vercel.
