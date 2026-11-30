const TOUCH_DRAG_DISTANCE = 6;
const DEFAULT_SLOW_SCALE = .15;
const SLOWDOWN_KNEE = .30;
const FAST_DROP_RATE = 16;
const FAST_DROP_MARGIN = .03;
const SETTLE_SECONDS = .625;

function decelerate(scale, minimum, delta) {
  if (delta === 0 || scale <= minimum) return scale;
  const knee = Math.max(minimum, SLOWDOWN_KNEE);
  if (scale > knee) {
    const fastTarget = knee - FAST_DROP_MARGIN;
    const timeToKnee = Math.log((scale - fastTarget) / FAST_DROP_MARGIN) / FAST_DROP_RATE;
    if (delta < timeToKnee) {
      return fastTarget + (scale - fastTarget) * Math.exp(-FAST_DROP_RATE * delta);
    }
    scale = knee;
    delta -= timeToKnee;
  }
  if (knee === minimum) return minimum;
  // Quadratic ease-out lands on the floor with no abrupt stop. At the default
  // floor its entry slope matches the fast drop at the 30% knee.
  const range = knee - minimum;
  const remaining = Math.max(0, Math.sqrt((scale - minimum) / range) - delta / SETTLE_SECONDS);
  return minimum + range * remaining ** 2;
}

/** Scene hold input. The hold delay and easing always use real seconds. */
export function createRainSlowMotion({
  canvas,
  canHold,
  keyboardScope,
  onChange,
  reducedMotion = false,
  holdDelay = .24,
  slowScale = DEFAULT_SLOW_SCALE,
  document: doc = globalThis.document,
} = {}) {
  if (!canvas || typeof canHold !== 'function' || !doc) {
    throw new TypeError('A canvas, eligibility gate and document are required.');
  }
  const delay = Number.isFinite(holdDelay) ? Math.max(0, holdDelay) : .24;
  const minimum = Number.isFinite(slowScale) ? Math.max(.05, Math.min(1, slowScale)) : DEFAULT_SLOW_SCALE;
  const listeners = [], contacts = new Set();
  let pointer = null, keyHeld = false, scale = 1, disposed = false, lastState;

  const enabled = () => !disposed && !doc.hidden && Boolean(canHold());
  const holding = () => keyHeld || Boolean(pointer?.active);
  const pending = () => Boolean(pointer && !pointer.active);
  function publish() {
    const next = {enabled: enabled(), pending: pending(), holding: holding()};
    if (!lastState || Object.keys(next).some(key => next[key] !== lastState[key])) {
      lastState = Object.freeze(next);
      onChange?.(lastState);
    }
  }
  function listen(node, type, handler, options) {
    if (!node?.addEventListener) return;
    node.addEventListener(type, handler, options);
    listeners.push(() => node.removeEventListener(type, handler, options));
  }
  function cancel(clearContacts = false) {
    pointer = null; keyHeld = false; scale = 1;
    if (clearContacts) contacts.clear();
    publish();
  }
  function editable(node) {
    return Boolean(node?.isContentEditable || node?.closest?.('input, textarea, select, [contenteditable="true"], [contenteditable=""]'));
  }
  function keyboardAllowed(event) {
    const focused = doc.activeElement;
    return !editable(focused) && !editable(event?.target) &&
      (focused === canvas || Boolean(keyboardScope?.contains?.(focused)));
  }
  const isTimeKey = event => event.code ? event.code === 'KeyT' : event.key?.toLowerCase() === 't';

  function startPointer(event) {
    if (pointer || contacts.size > 1 || event.isPrimary === false || !enabled() ||
        event.target !== canvas || event.button !== 0 ||
        !Number.isFinite(event.clientX) || !Number.isFinite(event.clientY)) return;
    pointer = {id: event.pointerId, mouse: event.pointerType === 'mouse', x: event.clientX, y: event.clientY,
      distance: 0, elapsed: 0, active: delay === 0};
    if (pointer.mouse) {
      // Keep the stream on the scene even when dragging across the player iframe.
      // Native capture ends when the last button is released. The right button
      // can independently control outdoor look on this same canvas.
      try {canvas.setPointerCapture?.(event.pointerId);} catch { /* Document listeners also handle uncaptured input. */ }
    }
    canvas.focus?.({preventScroll: true});
    publish();
  }
  function releasePointer() {
    pointer = null;
    if (!enabled()) {cancel(); return;}
    publish();
  }
  listen(doc, 'pointerdown', event => {
    contacts.add(event.pointerId);
    if (contacts.size > 1 || event.isPrimary === false) {cancel(); return;}
    startPointer(event);
  }, {capture: true, passive: true});
  listen(doc, 'pointermove', event => {
    // Browsers deliver additional mouse-button transitions as pointermove
    // until the final button is released (including right-first, left-second).
    if (event.pointerType === 'mouse' && Number.isFinite(event.buttons)) {
      if ((event.buttons & 1) === 0) {
        if (event.buttons === 0) contacts.delete(event.pointerId);
        if (pointer?.id === event.pointerId) releasePointer();
        return;
      }
      if (event.button === 0) startPointer(event);
    }
    if (!pointer || event.pointerId !== pointer.id) return;
    if (!enabled() || !Number.isFinite(event.clientX) || !Number.isFinite(event.clientY)) {cancel(); return;}
    if (pointer.mouse || pointer.active) return;
    pointer.distance += Math.hypot(event.clientX - pointer.x, event.clientY - pointer.y);
    pointer.x = event.clientX; pointer.y = event.clientY;
    if (pointer.distance > TOUCH_DRAG_DISTANCE) releasePointer();
  }, {capture: true, passive: true});
  listen(doc, 'pointerup', event => {
    if (event.pointerType === 'mouse' && (event.buttons & 1) !== 0) return;
    contacts.delete(event.pointerId);
    if (pointer?.id === event.pointerId) releasePointer();
  }, {capture: true, passive: true});
  listen(doc, 'pointercancel', event => {
    contacts.delete(event.pointerId);
    if (pointer?.id === event.pointerId) cancel();
  }, {capture: true, passive: true});
  listen(canvas, 'lostpointercapture', event => {
    contacts.delete(event.pointerId);
    if (pointer?.id === event.pointerId) cancel();
  });
  listen(canvas, 'pointerleave', event => {
    if (!pointer || pointer.id !== event.pointerId || canvas.hasPointerCapture?.(pointer.id)) return;
    // With no capture, an iframe or leaving the document can hide the release.
    // Ordinary overlays still report events to our document listeners.
    if (!pointer.mouse || !event.relatedTarget || event.relatedTarget.tagName === 'IFRAME') cancel(true);
  });
  listen(doc, 'contextmenu', event => {
    if (enabled() && pointer && event.target === canvas) event.preventDefault();
  }, {capture: true});
  listen(doc, 'keydown', event => {
    if (event.key === 'Escape' || event.code === 'Escape') {cancel(); return;}
    if (!isTimeKey(event) || !enabled() || !keyboardAllowed(event) || event.defaultPrevented ||
        event.ctrlKey || event.metaKey || event.altKey || contacts.size > 1) return;
    if (event.repeat && !keyHeld) return;
    event.preventDefault();
    if (!event.repeat) {keyHeld = true; publish();}
  }, {capture: true});
  listen(doc, 'keyup', event => {
    if (!isTimeKey(event) || !keyHeld) return;
    keyHeld = false; event.preventDefault(); publish();
  }, {capture: true});
  listen(doc, 'focusin', event => {if (keyHeld && !keyboardAllowed(event)) cancel();});
  listen(doc, 'visibilitychange', () => cancel(true));
  listen(doc.defaultView, 'blur', () => cancel(true));

  function update(delta) {
    if (disposed) return 1;
    if (!enabled()) {cancel(true); return scale;}
    const dt = Number.isFinite(delta) ? Math.max(0, delta) : 0;
    let easingDelta = dt;
    if (pointer && !pointer.active) {
      pointer.elapsed += dt;
      if (pointer.elapsed + 1e-9 >= delay) {
        pointer.active = true;
        if (!keyHeld) easingDelta = Math.max(0, Math.min(dt, pointer.elapsed - delay));
      }
    }
    const isHeld = holding();
    if (reducedMotion) scale = isHeld ? minimum : 1;
    else if (isHeld) scale = decelerate(scale, minimum, easingDelta);
    else {
      scale = 1 + (scale - 1) * Math.exp(-11 * easingDelta);
      if (1 - scale < .0001) scale = 1;
    }
    publish();
    return scale;
  }

  publish();
  return {
    get enabled() {return enabled();},
    get pending() {return pending();},
    get holding() {return holding();},
    get scale() {return scale;},
    update,
    reset() {if (!disposed) cancel(true);},
    dispose() {
      if (disposed) return;
      disposed = true; cancel(true);
      listeners.forEach(remove => remove()); listeners.length = 0;
    },
  };
}
