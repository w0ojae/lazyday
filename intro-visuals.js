const clamp = value => Math.max(0, Math.min(1, value));

function smootherRange(progress, start, end) {
  const p = clamp((progress - start) / (end - start));
  return p * p * p * (p * (p * 6 - 15) + 10);
}

/** Every visual follows the same reversible scroll position, without timers. */
export function getIntroVisuals(progress, {reducedMotion = false} = {}) {
  const p = Number.isFinite(progress) ? clamp(progress) : 0;
  if (reducedMotion) {
    return {
      sceneOpacity: p,
      logoOpacity: 1 - p,
      veilOpacity: 0,
      logoScale: 1,
      logoY: 0,
      logoBlur: 0,
      hintOpacity: 1 - p,
      approachProgress: p,
      controlsOpacity: p,
      windowAngle: 0,
      windowOpacity: 1 - p,
      windowGlassOpacity: 1,
      windowScale: 1,
    };
  }
  const logoMotion = smootherRange(p, .03, .48);
  return {
    sceneOpacity: smootherRange(p, .08, .63),
    logoOpacity: 1 - smootherRange(p, .07, .48),
    veilOpacity: .26 * smootherRange(p, .33, .59) * (1 - smootherRange(p, .64, .93)),
    logoScale: 1 - .06 * logoMotion,
    logoY: logoMotion > 0 ? -20 * logoMotion : 0,
    logoBlur: 4 * smootherRange(p, .09, .47),
    hintOpacity: 1 - smootherRange(p, 0, .24),
    approachProgress: clamp((p - .025) / .88),
    controlsOpacity: smootherRange(p, .90, 1),
    windowAngle: 94 * smootherRange(p, .025, .80),
    windowOpacity: 1 - smootherRange(p, .72, .97),
    windowGlassOpacity: 1 - .23 * smootherRange(p, .16, .64),
    windowScale: 1 + .16 * smootherRange(p, .60, .95),
  };
}
