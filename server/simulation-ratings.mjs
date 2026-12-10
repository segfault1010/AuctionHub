const PRIORS = {
  'Batter': { bat: 1.35, out: 0.047, runs: 1.47, wicket: 0.036 },
  'Wicketkeeper': { bat: 1.34, out: 0.047, runs: 1.47, wicket: 0.036 },
  'All-rounder': { bat: 1.26, out: 0.053, runs: 1.41, wicket: 0.047 },
  'Bowler': { bat: 0.96, out: 0.080, runs: 1.36, wicket: 0.056 },
};

function t20Stats(values) {
  const records = Array.isArray(values) ? values : [values];
  return records.filter(record => record && /\b(?:I?PL|T20I?)\b/i.test(record.format ?? ''));
}

function competitionWeight(record) {
  const label = `${record.format ?? ''} ${record.competition ?? ''}`;
  if (/\bIPL\b|Indian Premier League/i.test(label)) return 1;
  if (/T20I|international|Big Bash|Blast|SA20|PSL|CPL/i.test(label)) return 0.85;
  return 0.65;
}

function observations(records, field, samples, limit, phase) {
  let numerator = 0;
  let denominator = 0;
  for (const record of records) {
    const observed = phase ? record.phases?.[phase] : record;
    const count = Number(observed?.[samples]);
    const events = Number(observed?.[field]);
    if (!Number.isFinite(count) || count <= 0 || !Number.isFinite(events) || events < 0) continue;
    if ((field === 'wickets' || field === 'dismissals') && events > count) continue;
    const weight = competitionWeight(record) * Math.min(count, limit);
    numerator += events / count * weight;
    denominator += weight;
  }
  return { numerator, denominator };
}

function shrink(records, field, samples, prior, strength, limit, phase) {
  const { numerator, denominator } = observations(records, field, samples, limit, phase);
  return (numerator + prior * strength) / (denominator + strength);
}

export function playerRatings(player) {
  const career = t20Stats(player.stats);
  const form = t20Stats(player.form);
  const role = PRIORS[player.role] ?? PRIORS.Batter;

  function adjustedRate(field, samples, fallback, phase, factor, min, max) {
    const baseline = shrink(career, field, samples, fallback, 140, 900);
    const recent = observations(form, field, samples, 180);
    const current = (recent.numerator * 2 + baseline * 110) / (recent.denominator * 2 + 110);
    const phaseBaseline = current * factor;
    const phaseCareer = shrink(career, field, samples, phaseBaseline, 120, 360, phase);
    const phaseForm = shrink(form, field, samples, phaseCareer, 95, 100, phase);
    return Math.min(max, Math.max(min, phaseForm));
  }

  const phases = [
    ['powerplay', 1.02, 0.94, 1.02, 0.97],
    ['middle', 0.95, 0.94, 0.93, 0.94],
    ['death', 1.17, 1.24, 1.15, 1.22],
  ];
  const ratings = Object.fromEntries(phases.map(([name, score, dismissal, conceded, wicket]) => [
    name, {
      scoreRate: adjustedRate('runs', 'balls', role.bat, name, score, 0.45, 2.5),
      dismissalRate: adjustedRate('dismissals', 'balls', role.out, name, dismissal, 0.014, 0.22),
      runsAllowed: adjustedRate('runsConceded', 'bowlingBalls', role.runs, name, conceded, 0.65, 2.45),
      wicketRate: adjustedRate('wickets', 'bowlingBalls', role.wicket, name, wicket, 0.012, 0.15),
    },
  ]));
  const sample = [...career, ...form].reduce((total, item) =>
    total + Math.max(Number(item.balls) || 0, Number(item.bowlingBalls) || 0), 0,
  );
  return { ...ratings, limitedEvidence: sample < 120 };
}
