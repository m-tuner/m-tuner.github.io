'use strict';
// Note detection and tuning data. No screen code here, so tests can run it on its own.

const NAMES = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];
const noteName = midi => NAMES[midi % 12];
const octave = midi => Math.floor(midi / 12) - 1;
const freqOf = (midi, a4 = 440) => a4 * 2 ** ((midi - 69) / 12);
const midiOf = (freq, a4 = 440) => 69 + 12 * Math.log2(freq / a4);

const LOWEST = 27, HIGHEST = 1400; // Hz: below a 5-string bass, above any fretted open string
const samplesNeeded = rate => Math.floor(rate / LOWEST) + Math.floor(rate * 0.043) + 2;

// YIN: finds the shift at which the sound best repeats itself. Returns Hz, or null when there is no clear note.
function detectPitch(buf, rate) {
  const window = Math.floor(rate * 0.043), maxLag = Math.floor(rate / LOWEST), minLag = Math.floor(rate / HIGHEST);
  if (buf.length < window + maxLag + 1) return null;
  let energy = 0;
  for (let i = 0; i < window; i++) energy += buf[i] * buf[i];
  if (Math.sqrt(energy / window) < 0.0015) return null; // silence

  const d = new Float32Array(maxLag + 1);
  d[0] = 1;
  let total = 0;
  for (let lag = 1; lag <= maxLag; lag++) {
    let sum = 0;
    for (let i = 0; i < window; i++) { const x = buf[i] - buf[i + lag]; sum += x * x; }
    total += sum;
    d[lag] = total ? sum * lag / total : 1;
  }

  let lag = 0;
  for (let t = minLag; t < maxLag; t++) {
    if (d[t] < 0.15) { for (lag = t; t < maxLag && d[t] < 0.15; t++) if (d[t] < d[lag]) lag = t; break; }
  }
  if (!lag) return null;

  // The dip many periods later marks the same note far more finely than the first one.
  // Low notes have wide, noisy dips, so the curve is fitted through more points there.
  const reach = Math.max(1, Math.floor(lag / 100));
  const bottom = t => {
    const w = Math.min(reach, maxLag - t);
    let y0 = 0, y1 = 0, y2 = 0, x2 = 0, x4 = 0;
    for (let x = -w; x <= w; x++) { const y = d[t + x]; y0 += y; y1 += x * y; y2 += x * x * y; x2 += x * x; x4 += x ** 4; }
    const n = 2 * w + 1, curve = (n * y2 - x2 * y0) / (n * x4 - x2 * x2), shift = -y1 / x2 / (2 * curve);
    return curve > 0 && Math.abs(shift) <= w ? t + shift : t;
  };
  let period = bottom(lag);
  for (let k = 2; k * period + 3 < maxLag; k *= 2) {
    let best = Math.round(k * period);
    for (let t = best - 2; t <= best + 2; t++) if (d[t] < d[best]) best = t;
    if (d[best] > 0.25) break;
    period = bottom(best) / k;
  }
  return rate / period;
}

// Steadies the reading: ignores one-off jumps and keeps the last note on screen for a moment after it fades.
class Tracker {
  constructor(hold = 1500) { this.hold = hold; this.reset(); }
  reset() { this.recent = []; this.jump = null; this.value = null; this.heard = -Infinity; }
  push(midi, now) {
    if (midi === null) {
      if (now - this.heard > this.hold) this.reset();
      return this.value;
    }
    if (this.value !== null && Math.abs(midi - this.value) > 0.7) {
      const sure = this.jump !== null && Math.abs(midi - this.jump) < 0.5;
      this.jump = midi;
      if (!sure) return this.value;
      this.recent = [];
    }
    this.jump = null;
    this.heard = now;
    this.recent.push(midi);
    if (this.recent.length > 5) this.recent.shift();
    this.value = [...this.recent].sort((a, b) => a - b)[this.recent.length >> 1];
    return this.value;
  }
}

const nearestString = (midi, strings) =>
  strings.reduce((best, s, i) => Math.abs(s - midi) < Math.abs(strings[best] - midi) ? i : best, 0);

// Strings are MIDI note numbers, in the order you see them on the instrument (E2 = 40, A4 = 69).
const INSTRUMENTS = {
  guitar: { name: 'Guitar', tunings: {
    'Standard': [40, 45, 50, 55, 59, 64],
    'Drop D': [38, 45, 50, 55, 59, 64],
    'Half step down': [39, 44, 49, 54, 58, 63],
    'Whole step down': [38, 43, 48, 53, 57, 62],
    'Drop C♯': [37, 44, 49, 54, 58, 63],
    'Drop C': [36, 43, 48, 53, 57, 62],
    'Double drop D': [38, 45, 50, 55, 59, 62],
    'DADGAD': [38, 45, 50, 55, 57, 62],
    'Open C': [36, 43, 48, 55, 60, 64],
    'Open D': [38, 45, 50, 54, 57, 62],
    'Open E': [40, 47, 52, 56, 59, 64],
    'Open G': [38, 43, 50, 55, 59, 62],
    'Open A': [40, 45, 52, 57, 61, 64],
    'Baritone': [35, 40, 45, 50, 54, 59],
    '7-string': [35, 40, 45, 50, 55, 59, 64],
  } },
  bass: { name: 'Bass', tunings: {
    'Standard': [28, 33, 38, 43],
    'Drop D': [26, 33, 38, 43],
    'Half step down': [27, 32, 37, 42],
    'Whole step down': [26, 31, 36, 41],
    '5-string': [23, 28, 33, 38, 43],
    '6-string': [23, 28, 33, 38, 43, 48],
  } },
  ukulele: { name: 'Ukulele', tunings: {
    'Standard': [67, 60, 64, 69],
    'Low G': [55, 60, 64, 69],
    'D tuning': [69, 62, 66, 71],
    'Baritone': [50, 55, 59, 64],
  } },
};

if (typeof module !== 'undefined') module.exports = { noteName, octave, freqOf, midiOf, samplesNeeded, detectPitch, Tracker, nearestString, INSTRUMENTS };
