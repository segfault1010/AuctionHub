# IPL 2027 catalog

The snapshot is dated 10 December 2026. It includes the 282 rows in the 3 December official mini-auction shortlist and 184 franchise contracts, with the 9 December PBKS–GT trade applied. Mumbai Indians' purse uses the figure shown on the IPL auction dashboard. The mini preset uses the shortlist order and published reserve prices. The fantasy preset adds retained players to its eligible player pool and gives them game reserve prices.

- [IPL shortlist](https://www.iplt20.com/news/article/tata-ipl-2027-player-auction-list-announced)
- [IPL retention list](https://www.iplt20.com/news/article/tata-ipl-2027-player-retentions-announced)
- [IPL auction dashboard](https://www.iplt20.com/auction/2027/to-be-auctioned)
- [IPL PBKS–GT trade](https://www.iplt20.com/news/article/pbks-gt-complete-player-trade-involving-suryansh-shedge-and-gurnoor-brar)

Role, country, and capped status for the fantasy-only rows use curated values. Team colors are app accent colors.

Fantasy Mega follows the [published IPL 2025 Mega Auction set order](https://documents.iplt20.com/bcci/documents/1731674068078_TATA%20IPL%202025-%20Auction%20List%20-15.11.24.pdf). Two marquee sets come first, followed by repeating rounds of capped and uncapped role groups. The game builds those groups from its own snapshot, so the players and group sizes vary. The host can adjust upcoming sets in either format.

## Player statistics

[Cricsheet](https://cricsheet.org/) supplies IPL, domestic and international T20 ball-by-ball data under the [Open Data Commons Attribution License](https://cricsheet.org/licensing/). [Archive coverage](https://cricsheet.org/coverage/) varies by competition and year. Career figures aggregate available IPL games or covered domestic T20 games. The player card also shows verified List A, first-class and T20I records when covered. T20 form uses available games in the 365 days up to the snapshot date. Each aggregate records its observed dates and competitions. The mini shortlist separately publishes career and prior-season IPL appearance totals. Some shortlisters have no verified match record in these archives. The simulator uses its role baseline when it lacks usable T20 data.

To regenerate `player-stats.json`, download the People Register files and match archives from Cricsheet, then run the import with Python 3 and Node already installed.

```sh
python3 scripts/import-player-stats.py --as-of 2026-12-10 \
  --register people.csv names.csv -- \
  ipl_json.zip sma_json.zip bbl_json.zip cpl_json.zip sat_json.zip ntb_json.zip \
  ctc_json.zip lpl_json.zip ssm_json.zip t20s_male_json.zip ilt_json.zip mlc_json.zip psl_json.zip \
  ntb_json.zip cch_json.zip bwt_json.zip odc_json.zip rlc_json.zip
node --test data/catalog.test.mjs
```

`cricsheet-crosswalk.tsv` resolves abbreviated names and people who share a name. Verify identity against the [Cricsheet Register](https://cricsheet.org/register/) before adding entries. The TSV shortlist contains the officially published cap classification for mini-auction players.

## Portraits

`public/portraits` contains the resized WebP portraits served by the app. Add licensed photos there and record the public path, original Wikimedia Commons URL, credit and license link in `portraits.json`. Players without a licensed photo or whose image fails to load show a labeled initials placeholder. The player directory contains the full roster independently of live-room storage.
