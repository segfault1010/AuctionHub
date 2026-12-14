# AuctionHub

AuctionHub is an independent IPL fan game for private multiplayer auctions. Create a room, bid on players, and see how your squad performs in a simulated tournament.

[Play AuctionHub on Vercel](https://auctionhub-iota.vercel.app/)

## Play with friends

1. Create a room and choose **Fantasy Mega 2027** or **IPL 2027 Mini**. Open **Auction timings** to choose timed or manual play.
2. Share the room code or invite link. Each manager claims one franchise in the lobby, and the host can start once at least two franchises are claimed. The host can bid if they claim a team.
3. Follow the current lot, timer, and exact bid price in the room. Use the auction ledger to review completed lots and the franchise desks to check squads and purses.

## Site and room features

- **IPL-inspired design** with trophy artwork blended into the landing banner, all ten franchise crests, and the TATA IPL logo beside the link to official auction data. The landing page, live room, and player directory share the theme, with light and dark modes.
- **Player scouting** through a searchable directory with role filters, player profiles, portraits, and match records. The live room has a watchlist and a projector view.
- **Animated results** show **SOLD** or **UNSOLD** for the completed lot. In timed play, the next player's timer and bidding open immediately while the result is visible.
- **Sound effects** include a short chime for a bid, a gavel tap when a player is sold, and a descending tone when a player goes unsold. Use **Sound effects** in the room controls to turn them on or off. Sound starts off, and each browser remembers its own setting.

## Run locally

Use Node.js 22.16 or newer.

```sh
npm ci
npm run build
npm start
```

Open [localhost:3000](http://localhost:3000). To play on other devices on the same network, open the host computer's LAN address on port 3000 and share the room code. For development, run `npm run dev` and use the URL Vite prints.

Set `PORT` and `HOST` to configure the production listener. Set `AUCTIONHUB_DB` to choose the SQLite file. The default is `var/auctionhub.sqlite`. Give this file persistent storage and run a single server process. Behind a reverse proxy, use HTTPS and disable response buffering for the room event streams.

## Game formats

- **Fantasy Mega 2027** uses the 2027-era player pool, ₹120 crore per team, and [IPL-style retentions](https://www.iplt20.com/news/article/ipl-governing-council-announces-tata-ipl-player-regulations-2025-27). After another franchise leads, the former team can signal RTM if eligible. The leader gets one chance to raise or hold, then the former team can match the final price or pass. A completed match uses one RTM card. Marquee and role sets precede accelerated nominations.
- **IPL 2027 Mini** uses the dated pre-auction snapshot, official reserve prices, active franchises' retained squads, and their remaining purses. The snapshot includes the 9 December PBKS–GT trade. There are no RTMs in this preset.
- **Open bidding** starts at the reserve in both presets. The next bid adds ₹5 lakh below ₹1 crore, ₹10 lakh from ₹1 crore to just under ₹2 crore, and ₹25 lakh from ₹2 crore onwards. For example, bidding at ₹2 crore advances to ₹2.25 crore, then ₹2.50 crore.
- **Room controls** include manual or timed auction, extension, pause and resume, finalizing a lot, accelerated nominations, and a standby host. Open **Auction sets** to see the remaining players, reorder or skip sets, or call a different set between lots. The host can finish a live or paused auction at any time. Finishing cancels the active lot and keeps completed sales. In timed play, the next lot opens as soon as a player is sold or goes unsold. The auction ledger records every result. In manual play, the host calls the next player.
- **Squads** have up to eight overseas players. Each playing XI can include up to four overseas players. With four overseas starters, the Impact Player must be Indian. Open any franchise's desk to view its squad or download a branded PNG after the auction.
- **Tournament** opens after each active franchise manager marks a legal XI ready. The host can run 2,000 seeded seasons with the built-in simulator or send the squads and frozen form data to Gemini for a scored evaluation. [Built-in model evaluation](server/simulation-backtest.md)

The release uses React and TypeScript on the web, Node.js on the server, and SQLite for committed room snapshots and command receipts. HTTP submits commands. An authenticated server-sent stream sends each participant an updated snapshot and restores current state after reconnecting. Room state uses the catalog version selected at creation.

### Enable Gemini

Set the server-only `GEMINI_API_KEY` locally or add it as a secret in Vercel. If you save it in the gitignored `.env.local` file, launch the local production server with `node --env-file=.env.local server/index.mjs`. To use that file with the dev server, run `node --env-file=.env.local scripts/dev.mjs`. The optional `GEMINI_MODEL` overrides the default of Gemini 3.5 Flash-Lite. [Gemini model documentation](https://aistudio.google.com/docs/models)

## Data and verification

The [data notes](data/README.md) explain the official auction snapshot, player photo credits, and how to regenerate statistics. Domestic T20 availability varies by player and competition. When a verified portrait is unavailable, the card displays the player's initials.

```sh
npm test
npm audit
npm run build
npx playwright install chromium
npm run test:browser
```

Set `CHROMIUM_PATH` to use an existing Chromium executable. The browser tests use isolated SQLite rooms and a local HTTP listener. They cover shared bidding across desktop and mobile, room recovery after a server restart, and tournament simulation. They also check the ₹2.25 crore bid after ₹2 crore, both animated results as the next lot opens, and sound playback with different settings per browser.

## Vercel deployment

Link the repository to a Vercel project. `vercel.json` builds the Vite client and routes room requests to the function in Mumbai.

Hosted rooms use authenticated snapshots and conditional writes to persist bids across function instances. Active browsers poll to advance server deadlines and update presence. Unchanged polls return a version with an empty body, and concurrent polls for the same room share a storage read within a function instance. Local rooms use the SQLite server and push committed snapshots over a real-time stream. Hosted rooms and local room codes belong to separate stores.

To use Supabase Free for new rooms, apply the SQL migration in [supabase/migrations](supabase/migrations/) to the selected project and enable its Data API. Set `SUPABASE_URL` and the server-only `SUPABASE_SECRET_KEY` (or legacy `SUPABASE_SERVICE_ROLE_KEY`) in Vercel and redeploy. Keep the key out of `VITE_` variables. New rooms use seven-character codes starting with S. Supabase checks the room version and stores the entire auction update in one transaction. Existing six-character codes continue to use the attached private Blob store. If the Supabase Free project pauses, restore it in the Supabase dashboard.

If create and join return HTTP 503, check the attached Blob store and the team's Blob usage in the Vercel dashboard. If the store exceeded its quota, Hobby teams must wait for Vercel's usage window to reset or change plans. Keep the same store attached to preserve existing room codes. Once Vercel shows it as active, create a test room and join it from a second browser session. See [Vercel Blob pricing and limits](https://vercel.com/docs/vercel-blob/usage-and-pricing#hobby).
