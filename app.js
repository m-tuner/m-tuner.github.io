'use strict';
const $ = id => document.getElementById(id);
const inApp = location.hostname === 'appassets.androidplatform.net'; // the Android app serves these files itself
const IN_TUNE = 3, RANGE = 60; // cents

// ---- Saved choices ----
const saved = { instrument: 'guitar', tuning: 'Standard', a4: 440, custom: {} };
try { Object.assign(saved, JSON.parse(localStorage.getItem('mevam') || '{}')); } catch { /* unreadable: start fresh */ }
if (!INSTRUMENTS[saved.instrument]) saved.instrument = 'guitar';
const tunings = () => INSTRUMENTS[saved.instrument].tunings;
const customStrings = () => saved.custom[saved.instrument] || tunings().Standard;
if (saved.tuning !== 'Custom' && !tunings()[saved.tuning]) saved.tuning = 'Standard';
const strings = () => saved.tuning === 'Custom' ? customStrings() : tunings()[saved.tuning];
const save = () => { try { localStorage.setItem('mevam', JSON.stringify(saved)); } catch { /* private window: works, but forgets */ } };
const full = midi => noteName(midi) + octave(midi);

// ---- Gauge drawing: one small mark is 2 cents, so the scale runs from -60 to +60 ----
function drawGauge() {
  const at = (deg, r) => { const a = (deg - 90) * Math.PI / 180; return `${(200 + r * Math.cos(a)).toFixed(2)} ${(205 + r * Math.sin(a)).toFixed(2)}`; };
  const arc = (from, to, r, w) => `<path fill="none" stroke-width="${w}" d="M${at(from, r)}A${r} ${r} 0 0 1 ${at(to, r)}"/>`;
  let marks = arc(-90, -7, 173, 5) + arc(7, 90, 173, 5) + arc(-90, -6, 108, 4.5) + arc(6, 90, 108, 4.5);
  for (let deg = -90; deg <= 90; deg += 3) {
    if (!deg) continue;
    const [inner, outer, w] = deg % 30 === 0 ? [124, 160, 4.5] : deg % 15 === 0 ? [130, 153, 3.2] : [135, 148, 2.7];
    marks += `<path stroke-width="${w}" d="M${at(deg, inner)}L${at(deg, outer)}"/>`;
  }
  $('scale').innerHTML = marks + '<circle cx="200" cy="205" r="13" stroke="none"/>';
  $('needle').setAttribute('d', 'M194.5 205 198.6 66a1.4 1.4 0 0 1 2.8 0L205.5 205a5.5 5.5 0 0 1-11 0z');
  $('arrow').setAttribute('d', 'M187 24.500h26q3 0 1.5 2.600L201.5 50q-1.5 2.4-3 0L185.5 27.100q-1.5-2.6 1.5-2.600z');
}

// ---- What the tuner shows ----
let chromatic = false, locked = null; // locked: string number, or null for automatic
const tracker = new Tracker();
let goal = 0, shown = 0;

function show(midi) {
  const box = $('tuner'), hint = $('hint');
  let target = null, active = locked;
  if (midi !== null) {
    if (chromatic) target = Math.round(midi);
    else { active = locked ?? nearestString(midi, strings()); target = strings()[active]; }
  } else if (locked !== null) target = strings()[locked];

  $('note').innerHTML = target === null ? '–' : `${noteName(target).replace('♯', '<sup>♯</sup>')}${octave(target)}`;
  $('note').classList.toggle('idle', midi === null);
  [...$('strings').children].forEach((b, i) => { b.classList.toggle('on', i === active); b.setAttribute('aria-pressed', i === active); });

  const cents = midi === null ? null : (midi - target) * 100;
  const good = cents !== null && Math.abs(cents) <= IN_TUNE;
  box.classList.toggle('good', good);
  box.classList.toggle('off', cents !== null && !good);
  $('cents').textContent = cents === null ? '' : `${cents > 0.05 ? '+' : cents < -0.05 ? '−' : ''}${Math.abs(cents).toFixed(Math.abs(cents) < 100 ? 1 : 0)} cents · ${freqOf(midi, saved.a4).toFixed(1)} Hz`;
  const words = cents === null ? (mic ? 'Play a string' : problem) : good ? 'In tune' : cents < 0 ? 'Too low, tune up' : 'Too high, tune down';
  if (hint.textContent !== words) hint.textContent = words;
  goal = cents === null ? 0 : Math.max(-RANGE, Math.min(RANGE, cents));
}

// ---- Microphone ----
let audio = null, mic = null, starting = false, problem = '', samples = null, lastRead = 0, awake = null;
const wanted = () => !$('tuner').hidden && !document.hidden;
const context = () => audio ||= new (window.AudioContext || window.webkitAudioContext)();
const session = type => { if (navigator.audioSession) try { navigator.audioSession.type = type; } catch { /* older iPhone */ } };

async function startMic() {
  if (mic || starting) return;
  starting = true; problem = ''; $('start').hidden = true;
  try {
    session('play-and-record');
    // Phone calls want these filters; they would distort an instrument.
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
    if (!wanted()) { stream.getTracks().forEach(t => t.stop()); return; }
    const ctx = context();
    ctx.resume();
    const source = ctx.createMediaStreamSource(stream), ear = ctx.createAnalyser();
    ear.fftSize = 4096;
    while (ear.fftSize < samplesNeeded(ctx.sampleRate)) ear.fftSize *= 2;
    source.connect(ear);
    samples = new Float32Array(ear.fftSize);
    mic = { stream, source, ear };
    stream.getTracks()[0].onended = () => { stopMic(); problem = 'The microphone stopped'; $('start').hidden = false; show(null); };
    navigator.wakeLock?.request('screen').then(lock => { if (mic) awake = lock; else lock.release(); }, () => {});
  } catch (e) {
    problem = e.name === 'NotAllowedError' ? 'The microphone is off. Tap Start, or allow it in your phone’s settings.'
      : e.name === 'NotFoundError' ? 'No microphone found' : 'The microphone is not available';
    $('start').hidden = false;
  } finally {
    starting = false;
    show(null);
  }
}
function stopMic() {
  if (!mic) return;
  mic.source.disconnect();
  mic.stream.getTracks().forEach(t => { t.onended = null; t.stop(); });
  mic = null;
  awake?.release(); awake = null;
  tracker.reset();
}
function frame(now) {
  requestAnimationFrame(frame);
  if (mic && now - lastRead > 45) {
    lastRead = now;
    if (audio.state !== 'running') $('start').hidden = false;
    else {
      $('start').hidden = true;
      mic.ear.getFloatTimeDomainData(samples);
      const freq = detectPitch(samples, audio.sampleRate);
      show(tracker.push(freq && midiOf(freq, saved.a4), now));
    }
  }
  if (Math.abs(goal - shown) > 0.02) {
    shown += (goal - shown) * 0.2;
    $('pointer').style.setProperty('--turn', `${(shown * 90 / RANGE).toFixed(2)}deg`);
  }
}

// ---- Reference tone ----
let playing = null;
function stopTone() {
  if (!playing) return;
  const { gain, wave } = playing, t = audio.currentTime;
  gain.gain.cancelScheduledValues(t);
  gain.gain.setTargetAtTime(0, t, 0.03);
  wave.stop(t + 0.25);
  playing = null;
}
function playTone(midi, id) {
  const again = playing?.id === id;
  stopTone();
  if (!again) {
    session('playback');
    const ctx = context(), wave = ctx.createOscillator(), gain = ctx.createGain();
    ctx.resume();
    // Overtones make low bass notes audible on a small phone speaker.
    wave.setPeriodicWave(ctx.createPeriodicWave(new Float32Array(9), Float32Array.of(0, 1, 0.6, 0.42, 0.28, 0.16, 0.1, 0.06, 0.04)));
    wave.frequency.value = freqOf(midi, saved.a4);
    gain.gain.value = 0;
    gain.gain.setTargetAtTime(0.35, ctx.currentTime, 0.03);
    wave.connect(gain).connect(ctx.destination);
    wave.start();
    playing = { wave, gain, id };
  }
  drawTones();
}

// ---- Screens ----
function button(cls, html, tap, on) {
  const b = document.createElement('button');
  b.className = cls + (on ? ' on' : '');
  b.innerHTML = html;
  if (on !== undefined) b.setAttribute('aria-pressed', on);
  b.onclick = tap;
  return b;
}
function drawTuner() {
  $('tuning').textContent = `${INSTRUMENTS[saved.instrument].name} · ${saved.tuning}`;
  $('strings').replaceChildren(...strings().map((s, i) => {
    const b = button('string', noteName(s), () => { locked = locked === i ? null : i; tracker.reset(); drawTuner(); }, false);
    b.setAttribute('aria-label', `String ${full(s)}`);
    return b;
  }));
  $('strings').style.visibility = chromatic ? 'hidden' : '';
  for (const [id, on] of [['auto', !chromatic && locked === null], ['chromatic', chromatic]]) { $(id).classList.toggle('on', on); $(id).setAttribute('aria-pressed', on); }
  show(null);
}
function drawTones() {
  $('toneInfo').textContent = `${INSTRUMENTS[saved.instrument].name} · ${saved.tuning}`;
  const card = (midi, id, label) => button('tone', `<b>${noteName(midi)}</b>${label}`, () => playTone(midi, id), playing?.id === id);
  $('tones').replaceChildren(
    ...strings().map((s, i) => card(s, i, `${full(s)} · ${freqOf(s, saved.a4).toFixed(1)} Hz`)),
    card(69, 'a4', `A4 · ${saved.a4} Hz`));
}
function drawSettings() {
  const pick = change => () => { change(); locked = null; save(); drawSettings(); drawTuner(); };
  $('instruments').replaceChildren(...Object.entries(INSTRUMENTS).map(([id, { name }]) =>
    button('tile', `<svg aria-hidden="true"><use href="#i-${id}"/></svg>${name}`, pick(() => { saved.instrument = id; saved.tuning = 'Standard'; }), saved.instrument === id)));
  const row = (name, notes) => button('item', `<b>${name}</b><span>${notes.map(noteName).join(' ')}</span>`, pick(() => { saved.tuning = name; }), saved.tuning === name);
  $('tunings').replaceChildren(...Object.entries(tunings()).map(([name, notes]) => row(name, notes)), row('Custom', customStrings()));
  if (saved.tuning === 'Custom') {
    const box = document.createElement('div');
    box.className = 'custom';
    customStrings().forEach((s, i) => {
      const step = document.createElement('div'), label = document.createElement('span');
      const move = by => pick(() => { const next = [...customStrings()]; next[i] = Math.max(23, Math.min(83, s + by)); saved.custom[saved.instrument] = next; });
      const up = button('round', '+', move(1)), down = button('round', '−', move(-1));
      up.setAttribute('aria-label', `Raise string ${i + 1}, now ${full(s)}`);
      down.setAttribute('aria-label', `Lower string ${i + 1}, now ${full(s)}`);
      step.className = 'step'; label.textContent = full(s);
      step.append(up, label, down); box.append(step);
    });
    $('tunings').append(box);
  }
  $('a4').textContent = `${saved.a4} Hz`;
}
function open(tab) {
  for (const s of document.querySelectorAll('main section')) s.hidden = s.id !== tab;
  for (const b of document.querySelectorAll('nav button')) { const on = b.dataset.tab === tab; b.classList.toggle('on', on); if (on) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current'); }
  document.querySelector('main').scrollTop = 0;
  if (tab === 'tone') drawTones(); else stopTone();
  if (tab === 'tuner') { drawTuner(); startMic(); } else stopMic();
}
// The Android back button: returns true when it only moved back to the tuner.
window.goBack = () => { if (!$('tuner').hidden) return false; open('tuner'); return true; };

$('tuning').onclick = () => open('settings');
$('auto').onclick = () => { chromatic = false; locked = null; tracker.reset(); drawTuner(); };
$('chromatic').onclick = () => { chromatic = !chromatic; locked = null; tracker.reset(); drawTuner(); };
$('start').onclick = () => mic ? audio.resume() : startMic();
const setA4 = by => () => { saved.a4 = Math.max(415, Math.min(466, saved.a4 + by)); save(); drawSettings(); };
$('a4down').onclick = setA4(-1); $('a4up').onclick = setA4(1);
for (const b of document.querySelectorAll('nav button')) b.onclick = () => open(b.dataset.tab);
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { stopMic(); stopTone(); if (!$('tone').hidden) drawTones(); }
  else if (!$('tuner').hidden) startMic();
});

drawGauge(); drawSettings();
requestAnimationFrame(frame);
(async () => {
  // In a browser, asking for the microphone before any tap is rude and iPhones may refuse it, so wait for Start.
  let allowed = inApp;
  if (!inApp) try { allowed = (await navigator.permissions.query({ name: 'microphone' })).state === 'granted'; } catch { /* unknown: ask on tap */ }
  if (allowed) return open('tuner');
  starting = true; open('tuner'); starting = false; $('start').hidden = false;
})();
if (!inApp && 'serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');
