const LOOP_OVERLAP = .18;
const VOICE_FADE = .12;
const CLIPS = {
  normal: {transition: 8.18, loopStart: 9.43, end: 11.88, extension: [.1, 3.86]},
  slow: {transition: 3.93, loopStart: 4.67, end: 8.15},
};

function buildLoop(context, input, {transition, loopStart, end, extension}) {
  const rate = input.sampleRate;
  const frame = seconds => Math.round(seconds * rate);
  const start = frame(transition), loopFrame = frame(loopStart), finish = frame(end);
  const overlap = frame(LOOP_OVERLAP);
  const [extraStart, extraEnd] = extension ? extension.map(frame) : [0, 0];
  const firstLength = finish - start;
  const length = firstLength + (extension ? extraEnd - extraStart - overlap : 0);
  if (finish > input.length || extraEnd > input.length) {
    throw new RangeError('The rain recording is shorter than its loop points.');
  }
  const audio = context.createBuffer(input.numberOfChannels, length, rate);
  const blend = Float32Array.from({length: overlap}, (_, index) =>
    Math.sin(index / (overlap - 1) * Math.PI / 2));

  function join(output, at, source, offset) {
    for (let index = 0; index < overlap; index++) {
      output[at + index] = output[at + index] * blend[overlap - index - 1]
        + source[offset + index] * blend[index];
    }
  }

  for (let channel = 0; channel < input.numberOfChannels; channel++) {
    const source = input.getChannelData(channel), output = audio.getChannelData(channel);
    output.set(source.subarray(start, finish));
    if (extension) {
      // The brighter recording on either side of the effect makes one longer bed.
      join(output, firstLength - overlap, source, extraStart);
      output.set(source.subarray(extraStart + overlap, extraEnd), firstLength);
    }
    // End on the samples just before the loop point, keeping that boundary continuous.
    join(output, length - overlap, source, loopFrame - overlap);
  }
  return {audio, loopStart: (loopFrame - start) / rate};
}

export function createRecordedRain(context, {destination, buffer}) {
  const clips = {
    normal: buildLoop(context, buffer, CLIPS.normal),
    slow: buildLoop(context, buffer, CLIPS.slow),
  };
  const voices = new Map();
  let current = null, disposed = false;

  function retire(mode) {
    const voice = voices.get(mode);
    if (!voice) return;
    voices.delete(mode);
    clearTimeout(voice.timer);
    voice.source.stop();
    voice.source.disconnect();
    voice.gain.disconnect();
  }

  function stop() {
    current = null;
    for (const mode of voices.keys()) retire(mode);
  }

  function start(mode, fromRest, now) {
    const clip = clips[mode];
    const source = context.createBufferSource(), gain = context.createGain();
    const voice = {source, gain, from: 0, target: 0, start: now, end: now};
    source.buffer = clip.audio;
    source.loop = true;
    source.loopStart = clip.loopStart;
    source.loopEnd = clip.audio.duration;
    gain.gain.value = 0;
    source.connect(gain);
    gain.connect(destination);
    source.start(now, fromRest && mode === 'normal' ? clip.loopStart : 0);
    voices.set(mode, voice);
    return voice;
  }

  function fade(voice, target, now) {
    clearTimeout(voice.timer);
    const progress = voice.end === voice.start ? 1 : Math.min(1, (now - voice.start) / (voice.end - voice.start));
    const level = voice.from + (voice.target - voice.from) * progress;
    voice.from = level;
    voice.target = target;
    voice.start = now;
    voice.end = now + VOICE_FADE;
    voice.gain.gain.cancelScheduledValues(now);
    voice.gain.gain.setValueAtTime(level, now);
    voice.gain.gain.linearRampToValueAtTime(target, voice.end);
  }

  function retireAfterFade(mode, voice) {
    // An AudioContext can pause while wall time keeps advancing.
    const remaining = voice.end - context.currentTime;
    if (remaining <= .001) retire(mode);
    else voice.timer = setTimeout(() => retireAfterFade(mode, voice), Math.ceil(remaining * 1000) + 10);
  }

  function update({enabled, holding}) {
    if (disposed || !enabled || context.state !== 'running') {
      stop();
      return false;
    }
    const next = holding ? 'slow' : 'normal';
    if (next === current) return true;

    const now = context.currentTime;
    const voice = voices.get(next) ?? start(next, current === null, now);
    if (current) {
      const previous = voices.get(current);
      fade(previous, 0, now);
      retireAfterFade(current, previous);
    }
    fade(voice, 1, now);
    current = next;
    return true;
  }

  function dispose() {
    disposed = true;
    stop();
  }
  return {update, stop, dispose};
}
