const finitePoint = point => point && ['x', 'y', 'z'].every(axis => Number.isFinite(point[axis]));
const dot = (a, b) => a.x * b.x + a.y * b.y + a.z * b.z;
const subtract = (a, b) => ({x: a.x - b.x, y: a.y - b.y, z: a.z - b.z});
const cross = (a, b) => ({x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x});
const scaledAdd = (point, direction, scale) => ({
  x: point.x + direction.x * scale, y: point.y + direction.y * scale, z: point.z + direction.z * scale,
});
function normalized(vector) {
  if (!finitePoint(vector)) return null;
  const length = Math.hypot(vector.x, vector.y, vector.z);
  if (length < 1e-8) return null;
  return {x: vector.x / length, y: vector.y / length, z: vector.z / length};
}
function listenerPose(listener) {
  if (!finitePoint(listener?.position)) return null;
  const forward = normalized(listener.forward);
  const suppliedUp = normalized(listener.up ?? {x: 0, y: 1, z: 0});
  if (!forward || !suppliedUp) return null;
  const right = normalized(cross(forward, suppliedUp));
  if (!right) return null;
  return {position: listener.position, forward, up: cross(right, forward)};
}
function windowPoint(window, position) {
  if (!finitePoint(window?.center) || !Number.isFinite(window.halfWidth) || window.halfWidth <= 0 ||
      !Number.isFinite(window.halfHeight) || window.halfHeight <= 0) return null;
  const right = normalized(window.right), up = normalized(window.up);
  if (!right || !up || Math.abs(dot(right, up)) > .001) return null;
  const relative = subtract(position, window.center);
  const horizontal = Math.max(-window.halfWidth, Math.min(window.halfWidth, dot(relative, right)));
  const vertical = Math.max(-window.halfHeight, Math.min(window.halfHeight, dot(relative, up)));
  const point = scaledAdd(scaledAdd(window.center, right, horizontal), up, vertical);
  return {window, point, right, up, normal: cross(right, up),
    distance: Math.hypot(...Object.values(subtract(point, position)))};
}

/**
 * Routes an existing ambience bus through windows during indoor rain.
 * Windows use world-space center/right/up vectors and half extents in meters.
 * reflectionInput is an optional send alongside a caller's separate dry effect.
 */
export function createIndoorSpatialAudio(context, {destination} = {}) {
  const nodes = [];
  const targets = new WeakMap();
  let input = null, reflectionInput = null, direct, spatial, dryWindow, damping;
  let source, reflections = [], supported = false, disposed = false, selectedWindow = null;
  let state = {active: false, sourceId: null, sourcePosition: null, distance: null};

  function own(node) {nodes.push(node); return node;}
  function gain(value) {
    const node = own(context.createGain());
    node.gain.value = value;
    targets.set(node.gain, value);
    return node;
  }
  function target(parameter, value, seconds = .08) {
    const previous = targets.get(parameter);
    if (previous !== undefined && Math.abs(previous - value) < .0001) return;
    if (previous === undefined) parameter.setValueAtTime(value, context.currentTime);
    else parameter.setTargetAtTime(value, context.currentTime, seconds);
    targets.set(parameter, value);
  }
  function positionable(node) {
    return ['positionX', 'positionY', 'positionZ'].every(key => node?.[key]?.setTargetAtTime) ||
      typeof node?.setPosition === 'function';
  }
  function move(node, point, seconds = .08) {
    if (node.positionX?.setTargetAtTime) {
      for (const axis of ['x', 'y', 'z']) target(node[`position${axis.toUpperCase()}`], point[axis], seconds);
    } else node.setPosition(point.x, point.y, point.z);
  }
  function orient(pose) {
    const listener = context.listener;
    move(listener, pose.position, .04);
    if (listener.forwardX?.setTargetAtTime && listener.upX?.setTargetAtTime) {
      for (const [prefix, vector] of [['forward', pose.forward], ['up', pose.up]]) {
        for (const axis of ['x', 'y', 'z']) target(listener[`${prefix}${axis.toUpperCase()}`], vector[axis], .04);
      }
    } else listener.setOrientation(pose.forward.x, pose.forward.y, pose.forward.z, pose.up.x, pose.up.y, pose.up.z);
  }
  function panner(model, rolloff) {
    const node = own(context.createPanner());
    if (!positionable(node)) throw new Error('Spatial position unavailable');
    node.panningModel = model;
    node.distanceModel = 'inverse';
    node.refDistance = 1;
    node.maxDistance = 12;
    node.rolloffFactor = rolloff;
    node.coneInnerAngle = node.coneOuterAngle = 360;
    node.coneOuterGain = 1;
    node.connect(destination);
    return node;
  }
  function disconnectAll() {
    for (const node of nodes) {try {node.disconnect();} catch { /* Closed context. */ }}
  }

  try {
    if (!destination || !context?.createGain) throw new Error('Audio bus unavailable');
    input = gain(1);
    reflectionInput = gain(0);
    if (!positionable(context.listener) ||
        !(context.listener.forwardX?.setTargetAtTime || context.listener.setOrientation)) {
      throw new Error('Spatial listener unavailable');
    }
    direct = gain(1); spatial = gain(0); dryWindow = gain(.94);
    input.connect(direct); direct.connect(destination);
    input.connect(spatial);
    source = panner('HRTF', .1);
    // Put the dry/window gain before its panner to keep the output bus bounded.
    spatial.connect(dryWindow); dryWindow.connect(source);
    damping = own(context.createBiquadFilter());
    damping.type = 'lowpass'; damping.frequency.value = 1050; damping.Q.value = .5;
    spatial.connect(damping); reflectionInput.connect(damping);
    for (const [delaySeconds, level] of [[.022, .035], [.039, .022]]) {
      const delay = own(context.createDelay(.1)), levelNode = gain(level);
      const reflection = panner('equalpower', .05);
      delay.delayTime.value = delaySeconds;
      damping.connect(delay); delay.connect(levelNode); levelNode.connect(reflection);
      reflections.push(reflection);
    }
    supported = true;
  } catch {
    // In a browser without native spatial APIs, the existing ambience continues
    // through the same unity route and the optional reflection send stays silent.
    disconnectAll();
    try {input?.connect(destination);} catch { /* No usable context or destination. */ }
  }

  function update({enabled = false, indoor = false, rainAmount = 0, listener, windows = [], floor} = {}) {
    if (disposed || !supported) return false;
    const pose = listenerPose(listener);
    let nearest = null, previous = null;
    if (pose && indoor) {
      for (const window of Array.isArray(windows) ? windows : []) {
        if (floor !== undefined && window?.floor !== floor) continue;
        const candidate = windowPoint(window, pose.position);
        if (!candidate) continue;
        if (!nearest || candidate.distance < nearest.distance) nearest = candidate;
        if (window === selectedWindow || (window.id !== undefined && window.id === selectedWindow?.id &&
            window.floor === selectedWindow?.floor)) previous = candidate;
      }
      // Small distance changes around a corner should not flip between panes.
      if (previous && nearest && previous.distance <= nearest.distance + .18) nearest = previous;
    }
    const roomActive = Boolean(enabled && indoor && pose && nearest);
    const rain = Number.isFinite(rainAmount) ? Math.max(0, Math.min(1, rainAmount)) : 0;
    const blend = roomActive ? rain : 0;
    if (roomActive) {
      orient(pose);
      move(source, nearest.point, .12);
      const inward = scaledAdd(nearest.window.center, nearest.normal, -.8);
      move(reflections[0], scaledAdd(inward, nearest.right, -nearest.window.halfWidth - .5), .15);
      move(reflections[1], scaledAdd(inward, nearest.right, nearest.window.halfWidth + .5), .15);
      selectedWindow = nearest.window;
    }
    target(direct.gain, 1 - blend, .12);
    target(spatial.gain, blend, .12);
    target(reflectionInput.gain, roomActive ? .35 : 0, .08);
    state = {active: blend > 0, sourceId: roomActive ? nearest.window.id ?? null : null,
      sourcePosition: roomActive ? {...nearest.point} : null,
      distance: roomActive ? nearest.distance : null};
    return state.active;
  }
  function dispose() {
    if (disposed) return;
    disposed = true;
    disconnectAll();
    selectedWindow = null;
    state = {active: false, sourceId: null, sourcePosition: null, distance: null};
  }
  return {input, reflectionInput, update, dispose,
    get supported() {return supported && !disposed;},
    get state() {return {...state, sourcePosition: state.sourcePosition ? {...state.sourcePosition} : null};}};
}
