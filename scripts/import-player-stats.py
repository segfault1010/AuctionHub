#!/usr/bin/env python3
"""Build player-stats.json from Cricsheet JSON archives and People Register CSVs."""

import argparse
import csv
from collections import defaultdict
from datetime import date, timedelta
import json
from pathlib import Path
import re
import subprocess
import unicodedata
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[1]
SOURCE = "https://cricsheet.org/downloads/"
COUNTS = ("runs", "balls", "dismissals", "bowlingBalls", "wickets", "runsConceded")
UNATTRIBUTED_WICKETS = {"run out", "retired hurt", "retired out", "obstructing the field", "timed out"}
NOT_OUT = {"retired hurt", "retired not out"}
NAME_VARIANTS = {
    "Abishek Porel": "Abishek Porel",
    "Allah Mohammad Ghazanfar": "AM Ghazanfar",
    "Auqib Dar": "Auqib Nabi",
    "Bevon Jacobs": "B Jacobs",
    "Deepak Chahar": "DL Chahar",
    "Deepak Hooda": "DJ Hooda",
    "Harnoor Pannu": "Harnoor Singh",
    "Hrithik Shokeen": "HR Shokeen",
    "Kumar Kartikeya": "K Kartikeya",
    "Maheesh Theekshana": "M Theekshana",
    "Mahipal Lomror": "MK Lomror",
    "Matheesha Pathirana": "M Pathirana",
    "Mohammad Arshad Khan": "Arshad Khan",
    "Nehal Wadhera": "N Wadhera",
    "Prashant Veer": "PR Veer",
    "R Sai Kishore": "Sai Kishore",
    "Rahul Tripathi": "RA Tripathi",
    "Rasikh Dar": "Rasikh Salam",
    "Reece Topley": "RJW Topley",
    "Shimron Hetmyer": "SO Hetmyer",
    "Smaran Ravichandran": "R Smaran",
    "Spencer Johnson": "SJ Johnson",
    "Tushar Deshpande": "TU Deshpande",
    "Vaibhav Sooryavanshi": "Vaibhav Suryavanshi",
}


def normalize(name):
    return re.sub(r"[^a-z0-9]", "", unicodedata.normalize("NFKD", name.casefold()))


def load_registry(paths):
    names = defaultdict(set)
    for path in paths:
        with open(path, encoding="utf-8", newline="") as source:
            for entry in csv.DictReader(source):
                for field in ("name", "unique_name"):
                    if entry.get(field):
                        names[normalize(entry[field])].add(entry["identifier"])
    return names


def new_counts():
    return dict.fromkeys(COUNTS, 0)


def new_aggregate():
    return {"dates": [], "competitions": set(), **new_counts(), "phases": {}}


def increment(aggregate, phase, field, value=1):
    aggregate[field] += value
    phase_counts = aggregate["phases"].setdefault(phase, new_counts())
    phase_counts[field] += value


def statistics(archives, by_identifier, cutoff):
    output = defaultdict(lambda: defaultdict(new_aggregate))
    seen = set()
    aliases = defaultdict(set)
    last_year = cutoff - timedelta(days=365)
    for archive_path in archives:
        with ZipFile(archive_path) as archive:
            for filename in sorted(archive.namelist()):
                if not filename.endswith(".json") or filename in seen:
                    continue
                with archive.open(filename) as source:
                    match = json.load(source)
                info = match["info"]
                match_date = date.fromisoformat(info["dates"][0])
                match_type = info["match_type"]
                if match_type not in {"T20", "ODM", "MDM"} or info["gender"] != "male" or match_date > cutoff:
                    continue
                seen.add(filename)
                registry = info.get("registry", {}).get("people", {})
                competition = info.get("event", {}).get("name", "International T20")
                for name, identifier in registry.items():
                    aliases[normalize(name)].add(identifier)
                international = info.get("team_type") == "international"
                if match_type == "T20":
                    format_key = "ipl" if competition == "Indian Premier League" else ("t20i" if international else "domestic")
                    scopes = [format_key]
                    if match_date >= last_year:
                        scopes.append("recent")
                elif international:
                    continue
                else:
                    scopes = ["list-a" if match_type == "ODM" else "first-class"]

                active = {}
                for names in info.get("players", {}).values():
                    for name in names:
                        player = by_identifier.get(registry.get(name))
                        if player is not None:
                            active[name] = [output[player][key] for key in scopes]
                            for aggregate in active[name]:
                                aggregate["dates"].append(match_date)
                                aggregate["competitions"].add(competition)

                for innings in match["innings"]:
                    if innings.get("super_over"):
                        continue
                    for over in innings.get("overs", []):
                        phase = "powerplay" if over["over"] < 6 else "middle" if over["over"] < 15 else "death"
                        for ball in over["deliveries"]:
                            extras = ball.get("extras", {})
                            for aggregate in active.get(ball["batter"], ()):
                                increment(aggregate, phase, "runs", ball["runs"]["batter"])
                                if not extras.get("wides"):
                                    increment(aggregate, phase, "balls")
                            for aggregate in active.get(ball["bowler"], ()):
                                conceded = ball["runs"]["total"] - sum(extras.get(key, 0) for key in ("byes", "legbyes", "penalty"))
                                increment(aggregate, phase, "runsConceded", conceded)
                                if not (extras.get("wides") or extras.get("noballs")):
                                    increment(aggregate, phase, "bowlingBalls")
                                for wicket in ball.get("wickets", ()):
                                    if wicket["kind"] not in UNATTRIBUTED_WICKETS:
                                        increment(aggregate, phase, "wickets")
                            for wicket in ball.get("wickets", ()):
                                if wicket["kind"] not in NOT_OUT:
                                    for aggregate in active.get(wicket["player_out"], ()):
                                        increment(aggregate, phase, "dismissals")
    return output, aliases, len(seen)


def summarize(aggregate, format_label, include_phases=True):
    counts = {key: aggregate[key] for key in COUNTS}
    competitions = sorted(aggregate["competitions"])
    dates = aggregate["dates"]
    return {
        "format": format_label,
        "competition": ", ".join(competitions),
        "from": min(dates).isoformat(),
        "to": max(dates).isoformat(),
        "matches": len(dates),
        **counts,
        "strikeRate": round(counts["runs"] * 100 / counts["balls"], 2) if counts["balls"] else None,
        "economy": round(counts["runsConceded"] * 6 / counts["bowlingBalls"], 2) if counts["bowlingBalls"] else None,
        **({"phases": aggregate["phases"]} if include_phases else {}),
        "source": SOURCE,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--register", nargs="+", required=True, type=Path, help="people.csv and names.csv")
    parser.add_argument("--as-of", required=True, type=date.fromisoformat)
    parser.add_argument("--output", type=Path, default=ROOT / "data/player-stats.json")
    parser.add_argument("archives", nargs="+", type=Path)
    args = parser.parse_args()
    catalog = json.loads(subprocess.check_output([
        "node", "--input-type=module", "-e",
        "import { players } from './data/catalog.mjs'; console.log(JSON.stringify(players.map(({ id, name, iplMatches }) => ({ id, name, iplMatches }))));",
    ], cwd=ROOT))
    names = load_registry(args.register)
    with (ROOT / "data/cricsheet-crosswalk.tsv").open(encoding="utf-8", newline="") as source:
        crosswalk = {row["name"]: row["cricsheetId"] for row in csv.DictReader(source, delimiter="\t")}
    by_identifier = {}
    unmatched = []
    for player in catalog:
        has_variant = player["name"] in NAME_VARIANTS
        identifier = crosswalk.get(player["name"])
        if identifier is not None:
            by_identifier[identifier] = player["id"]
            continue
        options = names[normalize(player["name"])]
        if len(options) != 1 and has_variant:
            options = names[normalize(NAME_VARIANTS[player["name"]])]
        if len(options) == 1:
            by_identifier[next(iter(options))] = player["id"]
        else:
            unmatched.append((player["id"], player["name"], options))
    aggregates, aliases, seen = statistics(args.archives, by_identifier, args.as_of)
    resolve = [(player_id, aliases[normalize(name)]) for player_id, name, options in unmatched if not options]
    for player_id, options in resolve:
        if len(options) == 1:
            identifier = next(iter(options))
            by_identifier.setdefault(identifier, player_id)
    if any(player_id not in aggregates and len(options) == 1 for player_id, options in resolve):
        aggregates, _, _ = statistics(args.archives, by_identifier, args.as_of)
    output = {}
    raw_catalog = {player["id"]: player for player in catalog}
    for player_id, data in sorted(aggregates.items()):
        stats = {}
        if data["ipl"]["dates"]:
            stats["iplMatches"] = len(data["ipl"]["dates"])
            stats["stats"] = summarize(data["ipl"], "IPL")
        elif data["domestic"]["dates"] and not raw_catalog[player_id]["iplMatches"]:
            stats["stats"] = summarize(data["domestic"], "Domestic T20")
        formats = (("domestic", "Domestic T20"), ("list-a", "List A"), ("first-class", "First-class"), ("t20i", "T20I"))
        additional = [summarize(data[key], label, include_phases=False) for key, label in formats
                      if data[key]["dates"] and (key != "domestic" or stats.get("stats", {}).get("format") != label)]
        if additional:
            stats["additionalStats"] = additional
        if data["recent"]["dates"]:
            stats["form"] = summarize(data["recent"], "Recent T20")
        if stats:
            output[player_id] = stats
    with args.output.open("w", encoding="utf-8") as destination:
        destination.write("{\n")
        rows = [json.dumps(player_id) + ":" + json.dumps(stats, separators=(",", ":")) for player_id, stats in output.items()]
        destination.write(",\n".join(rows) + "\n}\n")
    print(f"Imported {seen} matches and {len(output)} player records. {len(unmatched)} registry matches required review or fallback.")


if __name__ == "__main__":
    main()
