const DURATION = .44;
const RETRIGGER_FADE = .01;
const LEVEL = .1;

function makeSipBuffer(context) {
  const sampleRate = context.sampleRate;
  const buffer = context.createBuffer(1, Math.ceil(sampleRate * DURATION), sampleRate);
  const samples = buffer.getChannelData(0);
  // Two short pulls carry irregular, low liquid resonances. A small wet release
  // follows the second pull. The subdued upper band gives the liquid body room.
  const lowCoefficient = 1 - Math.exp(-2 * Math.PI * 105 / sampleRate);
  const highCoefficient = 1 - Math.exp(-2 * Math.PI * 1900 / sampleRate);
  const middleCoefficient = 1 - Math.exp(-2 * Math.PI * 730 / sampleRate);
  const outputCoefficient = 1 - Math.exp(-2 * Math.PI * 2200 / sampleRate);
  const glugs = [
    {start: .043, length: .037, frequency: 440, sweep: -185, level: .19},
    {start: .087, length: .031, frequency: 330, sweep: -130, level: .24},
    {start: .126, length: .023, frequency: 520, sweep: -225, level: .14},
    {start: .210, length: .040, frequency: 390, sweep: -175, level: .25},
    {start: .258, length: .035, frequency: 290, sweep: -105, level: .23},
    {start: .305, length: .030, frequency: 460, sweep: -210, level: .17},
    {start: .365, length: .032, frequency: 360, sweep: -135, level: .095},
  ];
  function pulse(time, start, end) {
    if (time <= start || time >= end) return 0;
    return Math.sin(Math.PI * (time - start) / (end - start)) ** 1.15;
  }
  let randomState = 0x5a17c9e3;
  let low = 0, high = 0, middle = 0, output = 0, peak = 0;
  for (let index = 0; index < samples.length; index++) {
    randomState ^= randomState << 13;
    randomState ^= randomState >>> 17;
    randomState ^= randomState << 5;
    const noise = (randomState >>> 0) / 0x80000000 - 1;
    low += lowCoefficient * (noise - low);
    high += highCoefficient * (noise - high);
    middle += middleCoefficient * (noise - middle);
    const time = index / sampleRate;
    const suction = pulse(time, .014, .164) + .94 * pulse(time, .187, .354);
    const release = pulse(time, .354, .423);
    const pressure = .78 + .14 * Math.sin(time * 109) + .08 * Math.sin(time * 181 + 1.3);
    const liquidNoise = (middle - low) * .82 + (high - middle) * .09;
    let sound = liquidNoise * suction * pressure;
    sound += (middle - low) * release * .15;
    for (const glug of glugs) {
      const age = time - glug.start;
      if (age < 0 || age > glug.length) continue;
      const phase = 2 * Math.PI * (glug.frequency * age + glug.sweep * age * age / (2 * glug.length));
      const roughness = Math.sin(phase + .18 * Math.sin(age * 419)) * .8 + (middle - low) * .65;
      sound += roughness * Math.sin(Math.PI * age / glug.length) ** 2 * glug.level;
    }
    output += outputCoefficient * (sound - output);
    samples[index] = output;
    peak = Math.max(peak, Math.abs(samples[index]));
  }
  const scale = peak > 0 ? .75 / peak : 0;
  for (let index = 0; index < samples.length; index++) samples[index] *= scale;
  return buffer;
}

/** One local sound effect, routed through the caller's chosen effects bus. */
export function createCafeSipSound(audioContext, destination) {
  const voices = new Set();
  let buffer = null;

  function disconnect(voice) {
    if (!voices.delete(voice)) return;
    voice.source.onended = null;
    try {voice.source.disconnect();} catch { /* The context may already be closed. */ }
    try {voice.gain.disconnect();} catch { /* The context may already be closed. */ }
  }
  function cancel(voice, time) {
    try {voice.source.stop(time);} catch { /* An ended source is already silent. */ }
    disconnect(voice);
  }
  function fade(voice, now) {
    let value = LEVEL;
    if (voice.fadeEnd !== null) {
      value = voice.fadeValue * Math.max(0, (voice.fadeEnd - now) / (voice.fadeEnd - voice.fadeStart));
    }
    voice.gain.gain.cancelScheduledValues(now);
    voice.gain.gain.setValueAtTime(value, now);
    voice.gain.gain.linearRampToValueAtTime(0, now + RETRIGGER_FADE);
    voice.fadeStart = now;
    voice.fadeEnd = now + RETRIGGER_FADE;
    voice.fadeValue = value;
    voice.source.stop(voice.fadeEnd);
  }
  function retire(now) {
    for (const voice of voices) {
      if (voice.startsAt > now || voice.endsAt <= now || (voice.fadeEnd !== null && voice.fadeEnd <= now)) {
        cancel(voice, now);
      }
    }
  }
  function play() {
    if (!destination || audioContext?.state !== 'running') return false;
    const now = audioContext.currentTime;
    let source, gain, voice;
    try {
      buffer ??= makeSipBuffer(audioContext);
      retire(now);
      // An incoming source starts after the audible voice fades. Repeated
      // clicks replace a pending source, keeping at most two connected voices.
      for (const current of voices) fade(current, now);
      const startsAt = voices.size ? now + RETRIGGER_FADE : now;
      source = audioContext.createBufferSource();
      gain = audioContext.createGain();
      gain.gain.setValueAtTime(LEVEL, now);
      source.buffer = buffer;
      source.connect(gain);
      gain.connect(destination);
      voice = {source, gain, startsAt, endsAt: startsAt + buffer.duration,
        fadeStart: null, fadeEnd: null, fadeValue: LEVEL};
      voices.add(voice);
      source.onended = () => disconnect(voice);
      source.start(startsAt);
      return true;
    } catch {
      if (voice) cancel(voice, now);
      else {
        try {source?.disconnect();} catch { /* A partial connection may have failed. */ }
        try {gain?.disconnect();} catch { /* A partial connection may have failed. */ }
      }
      return false;
    }
  }
  function stop() {
    const now = audioContext?.currentTime ?? 0;
    retire(now);
    for (const voice of voices) {
      if (audioContext?.state !== 'running') cancel(voice, now);
      else {
        try {fade(voice, now);} catch {cancel(voice, now);}
      }
    }
  }
  return {play, stop};
}
