# IPL 2027 catalog

The snapshot is dated 10 December 2026. It includes the 282 rows in the 3 December official mini-auction shortlist and 184 franchise contracts, with the 9 December PBKS–GT trade applied. Mumbai Indians' purse uses the figure shown on the IPL auction dashboard. The mini preset uses the shortlist order and published reserve prices. The fantasy preset adds retained players to its eligible player pool and gives them game reserve prices.

- [IPL shortlist](https://www.iplt20.com/news/article/tata-ipl-2027-player-auction-list-announced)
- [IPL retention list](https://www.iplt20.com/news/article/tata-ipl-2027-player-retentions-announced)
- [IPL auction dashboard](https://www.iplt20.com/auction/2027/to-be-auctioned)
- [IPL PBKS–GT trade](https://www.iplt20.com/news/article/pbks-gt-complete-player-trade-involving-suryansh-shedge-and-gurnoor-brar)

Role, country, and capped status for the fantasy-only rows use curated values. Team colors are app accent colors.

Fantasy Mega follows the [published IPL 2025 Mega Auction set order](https://www.iplt20.com/cms/files/jot2qw8s50z1/6E2lO7kLr5D84oVOWK5ObY/528abc7f4c308e5454e22988a2081107/IPL_2025_Auction_List_Nov_19.pdf). Two marquee sets come first, followed by capped and uncapped role groups. The first two role blocks use the published set sizes where the game pool has enough eligible players. The game builds the groups from its own snapshot. The host can adjust upcoming sets in either format.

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

`jersey-portraits.json` links to the IPL's own team-specific portrait assets. Each entry records the franchise and season shown, along with an [official IPL source](https://www.iplt20.com/matches/8c6b3b7b-d2c6-482e-936e-9454d7ee0eb2/More/squads). The app matches the previous franchise where the roster identifies one, and otherwise uses the most recent verified franchise portrait in the archive. For post-season trades, the jersey depicts the club the player represented before the trade. If the jersey portrait is missing or fails to load, the room and directory use an available credited photo. Initials appear when neither image is available.

`public/portraits` contains resized Wikimedia Commons images. `portraits.json` records the local path, original URL, credit, and license where applicable. `linked-portraits.json` records externally hosted headshots, their providers, and their player profile pages. ESPNcricinfo identities were matched using the checked IDs in `espn-headshots.json` and the [Cricsheet Register](https://cricsheet.org/register/). Cricbuzz images come from player profiles and published [IPL](https://www.cricbuzz.com/cricket-series/9241/indian-premier-league-2026/matches), [Syed Mushtaq Ali Trophy](https://www.cricbuzz.com/cricket-series/12420/syed-mushtaq-ali-trophy-elite-2026/matches), and [Under-19 World Cup](https://www.cricbuzz.com/cricket-series/11209/icc-under-19-world-cup-2026/matches) squad pages. The images remain hosted by their providers. Players without a verified photo, or whose photo fails to load, show their initials. The player directory includes the full roster.
