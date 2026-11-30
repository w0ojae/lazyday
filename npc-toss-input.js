const PICKUP_DISTANCE = 6;
const PICKUP_MS = 350;

/** Keeps a pickup tap and the charge hold distinct from first-person look controls. */
export function createNpcTossInput({
  canvas, canCharge, onStart, onRelease, onCancel,
  canPickup = () => true, getPickupTarget, onPickup,
  document: doc = globalThis.document,
}) {
  const listeners = [];
  let pointer = null, pickup = null, keyHeld = false, disposed = false;
  const enabled = () => !disposed && !doc.hidden && canCharge();
  const charging = () => pointer !== null || keyHeld;
  const pickupEnabled = () => !disposed && !doc.hidden && !charging() && canPickup();
  const canStartPrimary = event => !event.defaultPrevented && event.isPrimary !== false &&
    event.target === canvas && event.button === 0;
  const isSpace = event => event.code === 'Space' || event.key === ' ';

  function listen(target, type, handler, options) {
    target.addEventListener(type, handler, options);
    listeners.push(() => target.removeEventListener(type, handler, options));
  }

  function suppress(event) {
    if (event.cancelable) event.preventDefault();
    event.stopPropagation();
  }

  function finish(release = false, keepCapture = false) {
    if (!charging()) return;
    const endedPointer = pointer;
    pointer = null;
    keyHeld = false;
    if (endedPointer?.captured && !keepCapture && canvas.hasPointerCapture?.(endedPointer.id)) {
      try { canvas.releasePointerCapture(endedPointer.id); } catch { /* The pointer may have ended. */ }
    }
    if (release && enabled()) onRelease();
    else onCancel();
  }

  function startPointer(event) {
    if (charging() || !enabled() || !canStartPrimary(event) || onStart() === false) return false;
    pointer = {id: event.pointerId, mouse: event.pointerType === 'mouse', captured: false};
    try {
      canvas.setPointerCapture?.(pointer.id);
      pointer.captured = Boolean(canvas.hasPointerCapture?.(pointer.id));
    } catch { /* Document listeners also handle uncaptured gestures. */ }
    canvas.focus({preventScroll: true});
    return true;
  }

  function startPickup(event, rightHeld = false) {
    if (!onPickup || !canStartPrimary(event) || !pickupEnabled()) return;
    const {clientX, clientY, timeStamp} = event;
    if (![clientX, clientY, timeStamp].every(Number.isFinite)) return;
    const guest = getPickupTarget?.();
    if (guest) pickup = {guest, id: event.pointerId, x: clientX, y: clientY, time: timeStamp, rightHeld};
  }

  function withinPickupDistance(event) {
    return Math.hypot(event.clientX - pickup.x, event.clientY - pickup.y) <= PICKUP_DISTANCE;
  }

  function finishPickup(event, preventDefault = true) {
    if (pickup?.id !== event.pointerId) return;
    const {guest, time, rightHeld} = pickup;
    const movedWithinLimit = withinPickupDistance(event);
    pickup = null;
    const duration = event.timeStamp - time;
    if (!movedWithinLimit || !(duration >= 0 && duration <= PICKUP_MS) ||
        !canStartPrimary(event) || (event.buttons && !(rightHeld && event.buttons === 2)) ||
        !pickupEnabled()) return;
    // Pointer capture can keep the canvas as the target even outside its bounds.
    const bounds = canvas.getBoundingClientRect?.();
    if (bounds && (event.clientX < bounds.left || event.clientX >= bounds.right ||
                   event.clientY < bounds.top || event.clientY >= bounds.bottom)) return;
    if (onPickup(guest) !== false && preventDefault && event.cancelable) event.preventDefault();
  }

  listen(doc, 'pointerdown', event => {
    const interruptedPickup = pickup !== null;
    pickup = null;
    if (startPointer(event)) suppress(event);
    else if (!interruptedPickup) startPickup(event);
  }, {capture: true});

  listen(doc, 'pointermove', event => {
    const mouse = event.pointerType === 'mouse' && Number.isFinite(event.buttons);
    if (pickup?.id === event.pointerId) {
      if (mouse && pickup.rightHeld && event.button === 0 && !(event.buttons & 1)) {
        // While right is still held the left release arrives as a pointermove.
        // Keep this passive so the same event can finish the camera's movement.
        finishPickup(event, false);
      } else if ((mouse && event.buttons !== 1 && !(pickup.rightHeld && event.buttons === 3)) ||
                 !withinPickupDistance(event)) pickup = null;
    }
    if (!mouse) return;
    // Additional button presses and releases arrive as pointermove while another
    // mouse button is held. Keep the right-button look listener in the event path.
    if (!pointer) {
      if (event.button === 0 && (event.buttons & 1) && !startPointer(event) && event.buttons === 3 && !pickup) {
        startPickup(event, true);
      }
      return;
    }
    if (!pointer.mouse || event.pointerId !== pointer.id || (event.buttons & 1)) return;
    // A hover signal without an observed release should cancel, not fling.
    finish(event.button === 0, event.buttons !== 0);
  }, {capture: true, passive: true});

  listen(doc, 'pointerup', event => {
    finishPickup(event);
    if (!pointer || event.pointerId !== pointer.id) return;
    if (pointer.mouse && (event.buttons & 1)) return;
    finish(!pointer.mouse || event.button === 0, pointer.mouse && Boolean(event.buttons));
  }, {capture: true});

  const cancelPointer = event => {
    if (pickup?.id === event.pointerId) pickup = null;
    if (pointer?.id === event.pointerId) finish();
  };
  listen(doc, 'pointercancel', cancelPointer, {capture: true});
  listen(canvas, 'lostpointercapture', cancelPointer);
  listen(canvas, 'pointerleave', event => {
    if (pickup?.id === event.pointerId && !canvas.hasPointerCapture?.(pickup.id)) pickup = null;
    if (!pointer || event.pointerId !== pointer.id || canvas.hasPointerCapture?.(pointer.id)) return;
    if (!event.relatedTarget || event.relatedTarget.tagName === 'IFRAME') finish();
  });

  listen(doc, 'contextmenu', event => {
    pickup = null;
    if (!charging()) return;
    if (event.target === canvas && enabled()) event.preventDefault();
    else finish();
  }, {capture: true});

  listen(doc, 'keydown', event => {
    if (event.key === 'Escape' || event.code === 'Escape') { pickup = null; finish(); return; }
    if (event.code === 'Enter' || event.key === 'Enter') {
      if (event.repeat || event.defaultPrevented || !onPickup || !pickupEnabled() ||
          doc.activeElement !== canvas || event.altKey || event.ctrlKey || event.metaKey) return;
      const guest = getPickupTarget?.();
      if (guest && onPickup(guest) !== false) suppress(event);
      return;
    }
    if (!isSpace(event) || event.defaultPrevented || !enabled() || doc.activeElement !== canvas ||
        event.altKey || event.ctrlKey || event.metaKey) return;
    if (!charging() && !event.repeat && onStart() !== false) keyHeld = true;
    if (keyHeld || pointer) suppress(event);
  }, {capture: true});
  listen(doc, 'keyup', event => {
    if (!isSpace(event) || !keyHeld) return;
    suppress(event);
    finish(true);
  }, {capture: true});
  function cancel() {
    pickup = null;
    finish();
  }
  listen(doc, 'focusin', event => { if (event.target !== canvas) cancel(); });
  listen(doc, 'visibilitychange', () => { if (doc.hidden) cancel(); });
  listen(doc.defaultView, 'blur', cancel);

  return {
    cancel,
    update() {
      if (pickup && !pickupEnabled()) pickup = null;
      if (charging() && !enabled()) finish();
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      cancel();
      listeners.forEach(remove => remove());
    },
  };
}
