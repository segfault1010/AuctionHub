# Working on AuctionHub

- Use Node.js 22.16 or newer and install the pinned dependencies with `npm ci`. Commit the npm lockfile with dependency changes.
- Run `npm audit`, `npm test`, and `npm run build` before publishing dependency or app changes. Run `npm run test:browser` for changes that affect the live room. Set `CHROMIUM_PATH` to use an installed Chromium binary.
- Keep auction rules in `server/auction.mjs`. Validate authorization, deadlines, and exact bid prices on the server. Commit a sale, purse debit, and RTM consumption together.
- Keep the browser room contract aligned across the SQLite server and the Vercel function. Local rooms use SQLite and streaming. Hosted rooms use authenticated polling and conditional writes to a private Vercel Blob store.
- Preserve the per-room player and form snapshot. Record sources for player data in `data/README.md` and keep simulation benchmarks in `server/simulation-backtest.md`.
- Keep database files, generated builds, environment values, and access tokens out of Git.
