# AuctionHub simulation evaluation

Model version `t20-1.0.0` estimates T20 scoring and dismissal probabilities from attributed ball-by-ball records. The phase scoring distributions were fitted from 30,345 eligible IPL deliveries in the 2024 and 2025 seasons. Player ratings blend prior T20 career records, recent form, and cricket-role averages. The production room freezes the lineup, ratings data, model version, and seed used to compute its trophy.

## Historical match check

The check used 57 eligible IPL matches from 28 March to 31 May 2026. For each match it estimated win probability over 400 simulations, alternating which side batted first. Lineups came from each side's preceding fixture. Player inputs used statistics available before the evaluated match. The comparison baseline was a chronological team Elo model with a K-factor of 20. This check includes only full-length matches for which both preceding squads could be reconstructed with a keeper and five bowling options.

| Method | Brier score ↓ | Winner accuracy |
| --- | ---: | ---: |
| Ball-by-ball simulation | 0.260 | 54.4% |
| Team Elo | 0.242 | 57.9% |
| Even odds | 0.250 | — |

Team Elo performed better on this historical sample. AuctionHub uses the simulator to compare custom squads in a fantasy room. The displayed 95% interval shows sampling variation across simulated tournaments.

## Reproduce

Download the [Cricsheet IPL JSON archive](https://cricsheet.org/downloads/) and pass its local path to the scripts.

```sh
python server/simulation-history.py path/to/ipl_json.zip --train
python server/simulation-history.py path/to/ipl_json.zip | node server/simulation-backtest.mjs
```

Cricsheet publishes the underlying match data and its attribution terms. [Cricsheet licensing](https://cricsheet.org/licensing/)
