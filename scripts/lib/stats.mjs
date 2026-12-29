// Uncertainty estimates for benchmarks. Everything is seeded so that reports are reproducible.
import { mean, rng, round } from "./harness.mjs";

/** Wilson score interval for a success proportion; stays sensible near 0 and 1. */
export function wilson(k, n, z = 1.96) {
  if (!n) return [0, 0];
  const p = k / n, d = 1 + (z * z) / n;
  const c = (p + (z * z) / (2 * n)) / d;
  const h = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / d;
  return [round(Math.max(0, c - h)), round(Math.min(1, c + h))];
}

/** Percentile bootstrap interval of the mean. Pass one value per independent unit (query or task). */
export function bootstrapCI(values, iters = 2000, seed = 17) {
  const n = values.length;
  if (!n) return [0, 0];
  const rand = rng(seed), means = new Float64Array(iters);
  for (let i = 0; i < iters; i++) {
    let s = 0;
    for (let j = 0; j < n; j++) s += values[Math.floor(rand() * n)];
    means[i] = s / n;
  }
  means.sort();
  return [round(means[Math.floor(iters * 0.025)]), round(means[Math.floor(iters * 0.975)])];
}

/**
 * Paired comparison b - a over the same units: bootstrap interval of the mean difference and a
 * two-sided sign-flip randomisation p-value.
 */
export function paired(a, b, iters = 5000, seed = 29) {
  const d = b.map((v, i) => v - a[i]);
  const n = d.length, obs = mean(d);
  const rand = rng(seed);
  let extreme = 0;
  for (let i = 0; i < iters; i++) {
    let s = 0;
    for (const v of d) s += rand() < 0.5 ? v : -v;
    if (Math.abs(s / (n || 1)) >= Math.abs(obs) - 1e-12) extreme++;
  }
  return {
    n, delta: round(obs), ci95: bootstrapCI(d, 2000, seed),
    p: obs === 0 ? 1 : round((extreme + 1) / (iters + 1)),
    wins: d.filter(v => v > 1e-9).length, losses: d.filter(v => v < -1e-9).length,
  };
}

/** nDCG@k with exponential gains over graded labels. */
export function gradedNdcg(ranked, grades, k = 10) {
  const gain = g => 2 ** (g || 0) - 1;
  const dcg = list => list.slice(0, k).reduce((s, g, i) => s + gain(g) / Math.log2(i + 2), 0);
  const ideal = dcg(Object.values(grades).sort((x, y) => y - x));
  return ideal ? dcg(ranked.map(id => grades[id] || 0)) / ideal : 0;
}
