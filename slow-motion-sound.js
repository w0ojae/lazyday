const OPEN_CUTOFF = 12000;
const MUTE_AFTER_MS = 1500;
const REFLECTIONS = [
  {delay: .049, pan: -.65, gain: .14},
  {delay: .093, pan: .65, gain: .10},
];

export function createSlowMotionSound(context, {ambienceRate, ambienceCutoff} = {}) {
  const destination = context?.destination;
  let oscillator, envelope, waveform, releaseTimer;
  const reflections = [];
  let held = false, disposed = false;

  function retireVoice() {
    clearTimeout(releaseTimer);
    if (oscillator) {
      try {oscillator.stop();} catch { /* Creation may have stopped before start. */ }
      oscillator.disconnect();
      oscillator = null;
    }
    envelope?.disconnect();
    envelope = null;
    for (const node of reflections) node.disconnect();
    reflections.length = 0;
  }

  function stop() {
    held = false;
    if (context && context.state !== 'closed') {
      ambienceRate?.setValueAtTime(1, context.currentTime);
      ambienceCutoff?.setValueAtTime(OPEN_CUTOFF, context.currentTime);
    }
    retireVoice();
  }

  function startVoice(now) {
    oscillator = context.createOscillator();
    envelope = context.createGain();
    envelope.gain.value = 0;
    // A strong fundamental and warm overtones make the drop audible on small speakers.
    waveform ??= context.createPeriodicWave(
      Float32Array.of(0, 0, 0, .14, -.06, 0),
      Float32Array.of(0, 1, .54, .29, .16, .07),
    );
    oscillator.setPeriodicWave(waveform);
    oscillator.frequency.value = 138;
    oscillator.connect(envelope);
    envelope.connect(destination);
    if (context.createStereoPanner) {
      for (const reflection of REFLECTIONS) {
        const delay = context.createDelay(.1);
        const gain = context.createGain();
        const pan = context.createStereoPanner();
        reflections.push(delay, gain, pan);
        delay.delayTime.value = reflection.delay;
        gain.gain.value = reflection.gain;
        pan.pan.value = reflection.pan;
        envelope.connect(delay).connect(gain).connect(pan).connect(destination);
      }
    }
    oscillator.start(now);
  }

  function setActive(active) {
    if (disposed || !destination || context?.state !== 'running') {
      stop();
      return false;
    }
    if (Boolean(active) === held) return held;

    const now = context.currentTime;
    try {
      clearTimeout(releaseTimer);
      if (active) {
        if (!oscillator) startVoice(now);
        // Each target starts from the current value so a quick re-press stays continuous.
        oscillator.frequency.setTargetAtTime(56, now, .31);
        envelope.gain.setTargetAtTime(.17, now, .115);
        ambienceRate?.setTargetAtTime(.25, now, .18);
        ambienceCutoff?.setTargetAtTime(300, now, .135);
      } else {
        oscillator.frequency.setTargetAtTime(48, now, .28);
        envelope.gain.setTargetAtTime(0, now, .21);
        ambienceRate?.setTargetAtTime(1, now, .24);
        ambienceCutoff?.setTargetAtTime(OPEN_CUTOFF, now, .24);
        releaseTimer = setTimeout(retireVoice, MUTE_AFTER_MS);
      }
      held = Boolean(active);
      return held;
    } catch {
      stop();
      return false;
    }
  }

  function dispose() {
    disposed = true;
    stop();
    waveform = null;
  }
  return {setActive, stop, dispose};
}
