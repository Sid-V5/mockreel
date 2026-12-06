export interface BeatGrid {
  bpm: number;
  beats: number[];
  downbeats: number[];
}

/** Positive changes in bass and broadband energy, sampled in roughly 5 ms windows. */
function onsetEnvelope(pcm: AudioBuffer, hop: number) {
  const envelope = new Float32Array(Math.ceil(pcm.length / hop));
  const stride = Math.max(1, Math.floor(pcm.sampleRate / 8000));
  for (let ch = 0; ch < pcm.numberOfChannels; ch++) {
    const data = pcm.getChannelData(ch);
    let low = 0, previousBass = 0, previousHigh = 0;
    for (let i = 0; i < envelope.length; i++) {
      let bass = 0, high = 0;
      const end = Math.min((i + 1) * hop, data.length);
      for (let j = i * hop; j < end; j += stride) {
        low += 0.12 * (data[j] - low);
        bass += Math.abs(low);
        high += Math.abs(data[j] - low);
      }
      envelope[i] += Math.max(0, bass - previousBass) + 0.6 * Math.max(0, high - previousHigh);
      previousBass = bass;
      previousHigh = high;
    }
  }
  return envelope;
}

export function detectBeats(pcm: AudioBuffer): BeatGrid {
  const hop = Math.max(1, Math.round(pcm.sampleRate / 200));
  const rate = pcm.sampleRate / hop;
  const onset = onsetEnvelope(pcm, hop);
  function correlation(lag: number) {
    let score = 0;
    for (let i = lag; i < onset.length; i++) score += onset[i] * onset[i - lag];
    return score / Math.max(1, onset.length - lag);
  }
  function strongestLag(lo: number, hi: number) {
    let best = lo, strength = 0;
    for (let lag = lo; lag <= hi; lag++) {
      const score = correlation(lag);
      if (score > strength) { best = lag; strength = score; }
    }
    return { best, strength };
  }

  const { best, strength } = strongestLag(Math.round(rate / 3), Math.round(rate * 60 / 70));
  if (!strength) return { bpm: 0, beats: [], downbeats: [] };
  let period = best;
  // A one-bin error accumulates across a song. Measure over increasingly long baselines.
  for (let n = 2; n * period < onset.length / 2; n *= 2) {
    const center = Math.round(n * period);
    period = strongestLag(center - 2, center + 2).best / n;
  }

  const bins = Math.round(period);
  const phases = new Float64Array(bins);
  for (let i = 0; i < onset.length; i++) {
    phases[Math.round((i % period) * bins / period) % bins] += onset[i];
  }
  let phase = phases.indexOf(Math.max(...phases)) * period / bins;
  // An onset straddling the first window belongs to beat zero.
  if (period - phase < 1.5 || phase < 1.5) phase = 0;
  const beats: number[] = [];
  const accents = [0, 0, 0, 0];
  const counts = [0, 0, 0, 0];
  for (let i = 0; ; i++) {
    const pos = phase + i * period;
    if (pos / rate >= pcm.duration - 0.5 / rate) break;
    beats.push(pos / rate);
    let strength = 0;
    for (let j = Math.max(0, Math.round(pos) - 2); j <= Math.min(onset.length - 1, Math.round(pos) + 3); j++) strength += onset[j];
    accents[i % 4] += strength;
    counts[i % 4]++;
  }
  const average = accents.map((v, i) => v / Math.max(1, counts[i]));
  const bar = average.indexOf(Math.max(...average));
  return { bpm: 60 * rate / period, beats, downbeats: beats.filter((_, i) => i % 4 === bar) };
}
