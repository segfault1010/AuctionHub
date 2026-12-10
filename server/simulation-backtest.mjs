import { createInterface } from 'node:readline';
import { matchProbability, MODEL_VERSION } from './simulation.mjs';

const report = {
  model: MODEL_VERSION,
  matches: 0,
  firstMatch: null,
  lastMatch: null,
  brier: { simulation: 0, elo: 0, coin: 0 },
  accuracy: { simulation: 0, elo: 0 },
};
const bins = Array.from({ length: 5 }, (_, i) => ({
  range: [i / 5, (i + 1) / 5], matches: 0, predicted: 0, observed: 0,
}));
const lines = createInterface({ input: process.stdin });
for await (const line of lines) {
  if (!line.trim()) continue;
  const example = JSON.parse(line);
  const prediction = matchProbability({ ...example, seed: example.matchId });
  report.firstMatch ??= example.date;
  report.lastMatch = example.date;
  report.matches++;
  report.brier.simulation += (prediction - example.actual) ** 2;
  report.brier.elo += (example.elo - example.actual) ** 2;
  report.brier.coin += (0.5 - example.actual) ** 2;
  report.accuracy.simulation += Number(Number(prediction >= 0.5) === example.actual);
  report.accuracy.elo += Number(Number(example.elo >= 0.5) === example.actual);
  const bin = bins[Math.min(4, Math.floor(prediction * 5))];
  bin.matches++;
  bin.predicted += prediction;
  bin.observed += example.actual;
}

if (!report.matches) throw new Error('Provide historical examples as JSON lines.');
for (const metric of [report.brier, report.accuracy]) {
  for (const key of Object.keys(metric)) metric[key] /= report.matches;
}
report.calibration = bins.filter(bin => bin.matches).map(bin => ({
  ...bin, predicted: bin.predicted / bin.matches, observed: bin.observed / bin.matches,
}));
process.stdout.write(JSON.stringify(report, null, 2) + '\n');
