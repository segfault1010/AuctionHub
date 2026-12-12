# AuctionHub

AuctionHub is a private multiplayer IPL auction game. An auctioneer invites friends, selects two to ten active franchises, and runs a live room. Each friend can claim one team. The host can also bid if they claim a team.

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
- **IPL 2027 Mini** uses the dated pre-auction snapshot, official reserve prices, active franchises' retained squads, and their remaining purses. The snapshot includes the 9 December PBKS–GT trade. There are no RTMs in this preset. The mini uses the shared bidding increment ladder for gameplay.
- **Room controls** include manual or timed auction, extension, pause and resume, finalizing a lot, accelerated nominations, and a standby host. Under **Auction sets**, the host can reorder, skip, or restore upcoming sets and call a different set between lots. **Restore default plan** reinstates the original order and clears skips. Skipped players remain available for accelerated nominations. The ledger records sold and unsold lots, final buyers, fees, and RTM outcomes.
- **Tournament** runs 2,000 seeded seasons locally in a worker. Managers can review suggested XIs, set their own, and select an Impact Player. The team with the highest simulated title probability wins. The [model evaluation](server/simulation-backtest.md) includes the holdout results and their limits.

The release uses React and TypeScript on the web, Node.js on the server, and SQLite for committed room snapshots and command receipts. HTTP submits commands. An authenticated server-sent stream sends each participant an updated snapshot and restores current state after reconnecting. Room state uses the catalog version selected at creation.

## Data and verification

The [data notes](data/README.md) explain the official auction snapshot, player photo credits, and how to regenerate statistics. Domestic T20 availability varies by player and competition. When a verified portrait is unavailable, the card displays the player's initials.

```sh
npm test
npm run build
npx playwright install chromium
npm run test:browser
```

Set `CHROMIUM_PATH` to use an existing Chromium executable. The browser test uses a temporary SQLite database and a local HTTP listener. It exercises separate desktop and mobile sessions, observes a shared bid and sale, restarts the server, and runs the tournament on the restored room.

## Vercel deployment

Link the repository to a Vercel project. `vercel.json` builds the Vite client and routes room requests to the function in Mumbai.

Hosted rooms use authenticated snapshots and conditional writes to persist bids across function instances. Active browsers poll to advance server deadlines and update presence. Unchanged polls return a version with an empty body, and concurrent polls for the same room share a storage read within a function instance. Local rooms use the SQLite server and push committed snapshots over a real-time stream. Hosted rooms and local room codes belong to separate stores.

To use Supabase Free for new rooms, apply the SQL migration in [supabase/migrations](supabase/migrations/) to the selected project and enable its Data API. Set `SUPABASE_URL` and the server-only `SUPABASE_SECRET_KEY` (or legacy `SUPABASE_SERVICE_ROLE_KEY`) in Vercel and redeploy. Keep the key out of `VITE_` variables. New rooms use seven-character codes starting with S. Supabase checks the room version and stores the entire auction update in one transaction. Existing six-character codes continue to use the attached private Blob store. If the Supabase Free project pauses, restore it in the Supabase dashboard.

If create and join return HTTP 503, check the attached Blob store and the team's Blob usage in the Vercel dashboard. If the store exceeded its quota, Hobby teams must wait for Vercel's usage window to reset or change plans. Keep the same store attached to preserve existing room codes. Once Vercel shows it as active, create a test room and join it from a second browser session. See [Vercel Blob pricing and limits](https://vercel.com/docs/vercel-blob/usage-and-pricing#hobby).
