# GravCap Brewing back office

Cloudflare Worker app for GravCap Brewing staff: scheduling, POS helpers, manuals, TV tools, and related operations. Secrets such as `TOKEN_ENC_KEY`, Square, Xero, and VAPID keys belong in `.dev.vars` or `wrangler secret put`, never in the repo.

**Live site:** https://gravcap-backoffice.gravcapbrewing.workers.dev

## Tech

Cloudflare Workers, D1, and a vanilla HTML/CSS/JS front end in `public/`. Copy `.dev.vars.example` to `.dev.vars` for local development, then `npm install` and `npm run dev`. See `SETUP.md` for deploy steps (use your own admin email).

Built with Grok Bot.
