# Long Tail Perps Monitor

A funding and basis monitor for long-tail perpetual pairs. Every hour it scores
pairs across venues, filters them through a locked gate, applies a direction
rule, and records every decision. Paper trading only — no real money, and no
orders are sent to any exchange.

Built for the CoinGecko API × Superteam **Long Tail** hackathon, Trading track.
The starting point was the track's Idea #3, a funding and basis monitor. This
project extends it with a per-pair score, a locked gate, a direction rule, an
hourly decision log, paper trading, and a pre-registered accuracy test.
Divergence is shown as context inside funding alerts; it is not yet an alert
trigger of its own.

Data by CoinGecko API.

## Screenshots

![Overview](docs/screenshot-1.png)

![Scored pairs](docs/screenshot-2.png)

![Funding alerts and paper trading](docs/screenshot-3.png)

![Decision log](docs/screenshot-4.png)

Demo video: [docs/demo.mp4](docs/demo.mp4) (85.7 seconds, English narration).

## How it works

- Coverage: 11 underlyings (SOL, ZEC, HYPE, XRP, AVAX, BNB, NEAR, DOGE, LINK,
  SUI, BCH) across 4 venues (Binance, Bybit, OKX, Hyperliquid), 88 pairs.
- Score 0–100 is the average of three sub-scores:
  - Funding: `min(100, |funding %/day| / 0.45 × 100)`
  - Basis: `min(100, |basis %| / 0.5 × 100)`, where
    `basis_pct = (price − index) / index × 100` from the same ticker. The raw
    CoinGecko basis field is kept as `basis_mentah` and flagged
    `basis_mencurigakan` when it deviates by more than 1 percentage point from
    the computed value, because the raw field proved unreliable.
  - Open-interest change: `min(100, |ΔOI 24h %| / 25 × 100)`
- Locked gate: a pair passes only if score ≥ 40 **and** |funding| ≥ 0.05%/day.
- Direction rule C: LONG only if funding is negative with |funding| ≥
  0.05%/day, ΔOI 24h > 0, and price 24h > 0. SHORT only if funding is
  positive with |funding| ≥ 0.05%/day, ΔOI 24h > 0, and price 24h < 0.
  Otherwise the decision is "no entry".
- Funding alerts: Waspada at ±0.15%/day, Ekstrem at ±0.45%/day.
- Paper trading: 10,000 USDC virtual balance, leverage max 3x (default 2x),
  simple liquidation model, funding charged on full notional. A paper
  auto-trading module exists (50 USDC margin, 2x, max 3 positions, 24-hour
  auto-close) but was kept off during the accuracy test.
- Polling: one hourly cycle, scanner → ledger → monitor → basis.

## Accuracy test

The test plan, gate, direction rule, and adverse-move (MAE) threshold were
locked before the test ran. A signal counted as correct only if the price
8 hours later had moved in the position direction **and** the adverse move
during those 8 hours never breached 5%. Fewer than 5 pooled signals would
have meant an inconclusive verdict.

Result (8 Dec 2026): pooled signals reached **5 of 5 — 3 correct, 0 wrong,
2 undecidable**.

- The fifth signal, BCHUSDC on Binance, LONG (7 Dec 16:02 WIB run, score
  40.52, funding −0.0757%/day), was correct: entry 184.78, 8-hour low 183.77
  (adverse move −0.55%), price at t+8h 184.87 (+0.049%).
- Two earlier signals could not be decided because their t+8h rows are
  missing from the ledger, so only 3 of 5 signals could be fully evaluated.
- Final ledger: 3,076 hourly snapshot rows.

Limits, stated plainly: the sample is small, snapshots are hourly so moves
inside the hour are not captured, some pair-hours are missing from the
ledger, and there is no exit rule yet. The exit rule is the next step,
designed from the adverse-move data and then tested on new data. This system
does not promise profit.

## How CoinGecko API is used

CoinGecko API is the core data source. Derivatives data provides per-venue
perpetual prices, index prices, funding rates, and open interest
(`open_interest_change_percentage_24h`) for scoring, the gate, alerts, and
paper trading. The onchain endpoint provides the SOL spot price from the
Orca SOL/USDC pool for the basis panel. CoinGecko has no funding-rate
history, so history is built from this project's own hourly ledger.

Data by CoinGecko API.

## How Solana is used

The product reads Solana onchain data: the SOL spot price from the Orca
SOL/USDC pool (`Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE`) through the
CoinGecko onchain endpoint. It is shown as spread context inside funding
alerts and in the basis panel, comparing perps price with onchain spot. It
does not enter the score. There is no Solana RPC, no wallet connection, and
no signing — this leg is intentionally thin and stated as such.

## Setup

Requirements: Node.js ≥ 18, Python 3 (only for the static page server), and
your own CoinGecko API key.

1. Copy `.env.example` to `.env` and fill in `COINGECKO_API_KEY` with your
   own key. The key is read from `.env` only by `env.mjs` and is never
   printed. Pro keys use host `pro-api.coingecko.com` with header
   `x-cg-pro-api-key`.
2. Verify the code: `npm run check` and `npm test` (100 tests).
3. Run one hourly cycle in order:

   ```bash
   node scanner-perps.mjs
   node ledger-snapshot.mjs
   node monitor-funding.mjs
   node basis-onchain.mjs
   ```

4. Serve the page from the `public/` folder only, so `.env` is never served:

   ```bash
   python3 -m http.server 8000 --directory public
   ```

   Then open http://localhost:8000/.

> `.env` is never committed (see `.gitignore`). Never paste an API key into
> any other file, chat, or commit. A leaked key disqualifies the entry.

## What this is not

- No RSI/MACD, no buy/sell advice, no profit claims, no invented backtest.
- No newly launched tokens: perpetuals exist on established assets, so
  "long tail" here means the breadth of venue-asset pairs monitored plus the
  rare extreme funding/basis events in the tail of the distribution.
- No real-money trading. That would need exchange API keys, which this
  product does not have.
