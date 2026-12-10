# IPL 2027 catalog

The snapshot is dated 10 December 2026. It includes the 282 rows in the 3 December official mini-auction shortlist and 184 franchise contracts, with the 9 December PBKS–GT trade applied. Mumbai Indians' purse uses the figure shown on the IPL auction dashboard. The mini preset uses the shortlist order and published reserve prices. The fantasy preset adds retained players to its eligible player pool and gives them game reserve prices.

- [IPL shortlist](https://www.iplt20.com/news/article/tata-ipl-2027-player-auction-list-announced)
- [IPL retention list](https://www.iplt20.com/news/article/tata-ipl-2027-player-retentions-announced)
- [IPL auction dashboard](https://www.iplt20.com/auction/2027/to-be-auctioned)
- [IPL PBKS–GT trade](https://www.iplt20.com/news/article/pbks-gt-complete-player-trade-involving-suryansh-shedge-and-gurnoor-brar)

Role, country, and capped status for the fantasy-only rows use curated values. Team colors are app accent colors.

## Player statistics

[Cricsheet](https://cricsheet.org/) supplies IPL, domestic and international T20 ball-by-ball data under the [Open Data Commons Attribution License](https://cricsheet.org/licensing/). [Archive coverage](https://cricsheet.org/coverage/) varies by competition and year. Career figures aggregate available IPL games for IPL players or covered domestic T20 games for players without IPL appearances. Recent form uses available games in the 365 days up to the snapshot date. Each aggregate records its observed dates and competitions. Some shortlisters have no verified identity match or covered record. Those players have missing stats and the simulation uses its role baseline.

To regenerate `player-stats.json`, download the People Register files and match archives from Cricsheet, then run the import with Python 3 and Node already installed.

```sh
python3 scripts/import-player-stats.py --as-of 2026-12-10 \
  --register people.csv names.csv -- \
  ipl_json.zip sma_json.zip bbl_json.zip cpl_json.zip sat_json.zip ntb_json.zip \
  ctc_json.zip lpl_json.zip ssm_json.zip t20s_male_json.zip ilt_json.zip mlc_json.zip psl_json.zip
node --test data/catalog.test.mjs
```

`cricsheet-crosswalk.tsv` resolves abbreviated names and people who share a name. Verify identity against the [Cricsheet Register](https://cricsheet.org/register/) before adding entries. The TSV shortlist contains the officially published cap classification for mini-auction players.

## Portraits

`portraits.json` contains selected Wikimedia Commons image URLs, credits and file-specific license links. Use a placeholder for players without a licensed photo and for failed image requests.
