const GRAB_DISTANCE = 1.65;
const BEHIND_THRESHOLD = -.42;
const SEARCH_SECONDS = .08;
const FULL_CHARGE_SECONDS = .85;
const MIN_CHARGE_SECONDS = .09;
const FLIGHT_PIVOT_HEIGHT = .60;
const FLIGHT_TURN_SECONDS = .13;
const FLIGHT_LAND_SECONDS = .15;
const FLIGHT_RADIUS = .18;
const FLIGHT_HEAD_REACH = .52;
const WALL_RESTITUTION = .58;
const WALL_TANGENT_RETENTION = .85;
const MAX_WALL_CONTACTS = 4;
const CARRY_DISTANCES = [1, .8, .64, .5];
const CARRY_SIDES = [.20, 0, -.20];
const smoothFlight = t => t * t * (3 - 2 * t);

/** Carry one guest and hand their completed flight to the walking controller. */
export function createNpcToss(THREE, {
  getCamera, getPlayer, getNpcs, canInteract, isClearLine = () => true, onChange,
  reducedMotion = false,
}) {
  const eye = new THREE.Vector3(), aim = new THREE.Vector3(), forward = new THREE.Vector3();
  const right = new THREE.Vector3();
  const reticle = new THREE.Vector2(), raycaster = new THREE.Raycaster();
  const meshes = [], hits = [];
  const carryPoint = new THREE.Vector3();
  const lastCarryEye = new THREE.Vector3(), lastCarryForward = new THREE.Vector3();
  const flightAngles = new THREE.Euler(0, 0, 0, 'YXZ');
  const flightOrientation = new THREE.Quaternion(), transitionOrientation = new THREE.Quaternion();
  const centerOffset = new THREE.Vector3();
  let carryDistance = .98, carrySide = .20;
  let target = null, active = null, flight = null, charging = false, chargeTime = 0;
  let searchIn = 0, disposed = false, lastUI;

  const chargeLevel = () => Math.min(1, chargeTime / FULL_CHARGE_SECONDS);
  const holding = () => Boolean(active && !flight);
  const available = () => !disposed && Boolean(canInteract());

  function publish() {
    const state = {
      canGrab: Boolean(target), holding: holding(), charging,
      charge: Math.round(chargeLevel() * 100) / 100,
    };
    if (lastUI && Object.keys(state).every(key => lastUI[key] === state[key])) return;
    lastUI = state;
    onChange?.(state);
  }

  function updateView() {
    const camera = getCamera();
    if (!camera) return false;
    camera.getWorldPosition(eye);
    camera.getWorldDirection(aim);
    forward.set(aim.x, 0, aim.z);
    if (forward.lengthSq() < 1e-8) {
      forward.set(0, 1, 0).transformDirection(camera.matrixWorld);
      forward.y = 0;
      if (aim.y > 0) forward.negate();
    }
    forward.normalize();
    right.set(-forward.z, 0, forward.x);
    return true;
  }

  function isCloseBehind(guest, origin) {
    const dx = origin.x - guest.position.x, dz = origin.z - guest.position.z;
    const distance = Math.hypot(dx, dz);
    if (distance < .24 || distance > GRAB_DISTANCE) return false;
    const yaw = guest.visual.root.rotation.y;
    return (dx * Math.sin(yaw) + dz * Math.cos(yaw)) / distance <= BEHIND_THRESHOLD;
  }

  function intersectCharacter(character) {
    const root = character.visual.root;
    for (let object = root; object; object = object.parent) if (!object.visible) return null;
    root.updateWorldMatrix(true, true);
    meshes.length = 0;
    hits.length = 0;
    root.traverseVisible(object => {
      if (object.isMesh && !object.userData.modelOutline) meshes.push(object);
    });
    raycaster.intersectObjects(meshes, false, hits);
    return hits.find(({object, face}) => {
      const material = Array.isArray(object.material)
        ? object.material[face?.materialIndex] : object.material;
      return material && material.visible !== false && material.opacity > .001;
    });
  }

  function findTarget(npcs, player) {
    const camera = getCamera();
    if (!npcs || !player || !camera) return null;
    camera.updateWorldMatrix(true, false);
    raycaster.setFromCamera(reticle, camera);
    raycaster.layers.mask = camera.layers.mask;
    raycaster.near = camera.near;
    raycaster.far = camera.far;
    const {origin} = raycaster.ray;
    let nearest = null, nearestHit = null;
    for (const guest of npcs.characters) {
      if (!npcs.canCarry(guest, player) || !isCloseBehind(guest, origin)) continue;
      const hit = intersectCharacter(guest);
      if (!hit || (nearestHit && hit.distance >= nearestHit.distance)) continue;
      nearest = guest;
      nearestHit = hit;
    }
    if (!nearest || !isClearLine(origin, nearestHit.point, nearest)) return null;
    // Fade materials are skipped by the scene occlusion query. Check nearby
    // visible characters here so a closer NPC still blocks the same ray.
    raycaster.far = nearestHit.distance;
    for (const other of npcs.characters) {
      if (other === nearest || other.opacity < .98) continue;
      const hit = intersectCharacter(other);
      if (hit && hit.distance < nearestHit.distance - .0001) return null;
    }
    return nearest;
  }

  function getAimedGuest() {
    return !active && available() ? findTarget(getNpcs(), getPlayer()) : null;
  }

  function paintCarry() {
    if (!updateView()) return;
    const {npcs, character} = active, {root} = character.visual;
    const strength = reducedMotion || !charging ? 0 : chargeLevel();
    const tremble = chargeTime * 87;
    if (!lastCarryEye.equals(eye) || !lastCarryForward.equals(forward)) {
      lastCarryEye.copy(eye);
      lastCarryForward.copy(forward);
      const nav = npcs.navigation?.[character.area];
      carryDistance = .98;
      carrySide = .20;
      if (nav) {
        const eyeSafe = nav.safe(eye);
        carryDistance = .49;
        carrySide = 0;
        // A wall beside the camera can block the usual shoulder offset.
        findCarryPoint: for (const distance of CARRY_DISTANCES) {
          for (const side of CARRY_SIDES) {
            carryPoint.copy(eye).addScaledVector(forward, .98 * distance).addScaledVector(right, side * distance);
            if (!(eyeSafe ? nav.clear(eye, carryPoint) : nav.safe(carryPoint))) continue;
            carryDistance = .98 * distance;
            carrySide = side * distance;
            break findCarryPoint;
          }
        }
      }
    }
    root.position.copy(eye).addScaledVector(forward, carryDistance).addScaledVector(right, carrySide);
    root.position.y += -.96 + aim.y * .34;
    // Keep the guest in sight when looking almost straight down or up.
    root.position.addScaledVector(right, strength * .032 * Math.sin(tremble));
    root.position.y += strength * .022 * Math.sin(tremble * 1.37);
    root.rotation.set(-.08, Math.atan2(forward.x, forward.z),
      strength * .085 * Math.sin(tremble * .81), 'YXZ');
  }

  function canKeepHolding(player) {
    return Boolean(available() && player && player.zone === active.character.area);
  }

  function settle(landing = null) {
    if (!active) return;
    const {npcs, character, yaw} = active;
    const completedFlight = Boolean(flight);
    active = flight = null;
    charging = false;
    chargeTime = 0;
    searchIn = 0;
    character.visual.root.rotation.set(0, yaw, 0, 'YXZ');
    npcs.endCarry(character, landing, getPlayer(), completedFlight ? {keepVisible: true} : undefined);
  }

  function settleInterruptedFlight() {
    if (!flight) return settle();
    const {npcs, character} = active, {root} = character.visual;
    const center = centerOffset.set(0, FLIGHT_PIVOT_HEIGHT, 0).applyQuaternion(root.quaternion).add(root.position);
    settle({x: center.x, y: npcs.throwFloor(character, center), z: center.z});
  }

  function interact(expectedGuest) {
    if (!available() || flight) return false;
    if (holding()) {
      if (expectedGuest !== undefined) return false;
      const {npcs, character} = active;
      const player = getPlayer();
      const point = character.visual.root.position;
      settle(npcs.findCarryLanding(character, point, point, player));
      publish();
      return true;
    }

    const npcs = getNpcs(), player = getPlayer();
    target = findTarget(npcs, player);
    if (!target || (expectedGuest !== undefined && expectedGuest !== target) || !npcs.beginCarry(target, player)) {
      publish();
      return false;
    }
    active = {npcs, character: target, yaw: target.visual.root.rotation.y};
    lastCarryEye.set(NaN, NaN, NaN);
    target = null;
    paintCarry();
    publish();
    return true;
  }

  function startCharge() {
    if (!holding() || charging || !canKeepHolding(getPlayer())) return false;
    charging = true;
    chargeTime = 0;
    publish();
    return true;
  }

  function cancelCharge() {
    if (!charging) return false;
    charging = false;
    chargeTime = 0;
    if (holding()) paintCarry();
    publish();
    return true;
  }

  function planFlight(npcs, character, center, travel, initialDuration) {
    const segments = [];
    const initialSpeed = travel / initialDuration;
    let x = center.x, z = center.z, time = 0;
    let vx = forward.x * initialSpeed, vz = forward.z * initialSpeed;
    for (let contact = 0; contact <= MAX_WALL_CONTACTS && time < initialDuration; contact++) {
      const speed = Math.hypot(vx, vz);
      if (speed < .15) break;
      const remaining = initialDuration - time;
      // The capsule faces the movement direction. Probe ahead to touch with
      // the head instead of letting the torso reach the wall first.
      const probeTime = remaining + FLIGHT_HEAD_REACH / speed;
      const hit = npcs.sweepThrow(character, {x, z}, {x: x + vx * probeTime, z: z + vz * probeTime}, FLIGHT_RADIUS);
      const step = hit ? Math.max(0, hit.t * probeTime - FLIGHT_HEAD_REACH / speed) : remaining;
      if (step > 1e-5) {
        segments.push({x, z, vx, vz, start: time, end: time + step});
        x += vx * step;
        z += vz * step;
        time += step;
      }
      if (!hit) break;
      const normalSpeed = vx * hit.nx + vz * hit.nz;
      if (normalSpeed >= -1e-5) break;
      const offset = (WALL_RESTITUTION + WALL_TANGENT_RETENTION) * normalSpeed;
      vx = WALL_TANGENT_RETENTION * vx - offset * hit.nx;
      vz = WALL_TANGENT_RETENTION * vz - offset * hit.nz;
    }
    const floor = npcs.throwFloor(character, {x, z});
    if (!segments.length || !Number.isFinite(floor)) return null;
    return {segments, endpoint: {x, y: floor, z}, duration: Math.max(.34, time)};
  }

  function releaseCharge() {
    if (!charging || !holding()) return false;
    const player = getPlayer();
    if (chargeTime < MIN_CHARGE_SECONDS || !canKeepHolding(player)) {
      cancelCharge();
      return false;
    }

    const strength = chargeLevel();
    charging = false;
    chargeTime = 0;
    paintCarry();
    const {npcs, character} = active, root = character.visual.root;
    const start = root.position.clone();
    const outside = character.area === 'outside';
    const reach = outside ? 8.7 : 3.0;
    const travel = .8 + reach * strength;
    const launch = root.quaternion.clone();
    const center = centerOffset.set(0, FLIGHT_PIVOT_HEIGHT, 0).applyQuaternion(launch).add(start).clone();
    const speed = outside ? 5.2 + 5.2 * strength : 3.8 + 2.8 * strength;
    const airtime = Math.max(.34, Math.min(1.12, travel / speed));
    const path = planFlight(npcs, character, center, travel, airtime);
    if (!path) {
      settle(null);
      publish();
      return true;
    }
    const rise = Math.max(0, aim.y);
    const lift = .12 + (outside ? .9 * strength + rise * .23 : .21 * strength + rise * .07);
    flight = {...path, center, launch, lift, strength, elapsed: 0, segmentIndex: 0};
    if (reducedMotion) settle(flight.endpoint);
    publish();
    return true;
  }

  function paintFlight() {
    const {endpoint, center, launch, lift, strength, elapsed, duration, segments} = flight;
    const {npcs, character} = active, {visual} = character, {root} = visual;
    while (flight.segmentIndex < segments.length - 1 && elapsed >= segments[flight.segmentIndex].end) {
      flight.segmentIndex++;
    }
    const segment = segments[flight.segmentIndex], previous = segments[flight.segmentIndex - 1];
    const span = Math.min(elapsed, segment.end) - segment.start;
    const x = segment.x + segment.vx * span, z = segment.z + segment.vz * span;
    const t = elapsed / duration;
    const rise = endpoint.y + FLIGHT_PIVOT_HEIGHT - center.y;
    const vy = (rise + 4 * lift * (1 - 2 * t)) / duration;
    const yaw = Math.atan2(segment.vx, segment.vz);
    // Align the head with the tangent, then ease through turns and land feet down.
    flightAngles.set(Math.atan2(Math.hypot(segment.vx, segment.vz), vy), yaw, 0);
    flightOrientation.setFromEuler(flightAngles);
    if (previous && span < FLIGHT_TURN_SECONDS) {
      flightAngles.set(Math.atan2(Math.hypot(previous.vx, previous.vz), vy), Math.atan2(previous.vx, previous.vz), 0);
      flightOrientation.copy(transitionOrientation.setFromEuler(flightAngles)
        .slerp(flightOrientation, smoothFlight(span / FLIGHT_TURN_SECONDS)));
    }
    const launchBlend = smoothFlight(Math.min(1, elapsed / FLIGHT_TURN_SECONDS));
    const landBlend = smoothFlight(Math.min(1, (duration - elapsed) / FLIGHT_LAND_SECONDS));
    root.quaternion.copy(launch).slerp(flightOrientation, launchBlend);
    root.quaternion.slerp(transitionOrientation.setFromEuler(flightAngles.set(0, active.yaw, 0)), 1 - landBlend);
    centerOffset.set(0, 1, 0).applyQuaternion(root.quaternion);
    const support = FLIGHT_PIVOT_HEIGHT * Math.abs(centerOffset.y) + .16 * Math.hypot(centerOffset.x, centerOffset.z);
    const floor = npcs.throwFloor(character, {x, z});
    const arcY = center.y + rise * t + 4 * lift * t * (1 - t);
    root.position.set(x, Number.isFinite(floor) ? Math.max(arcY, floor + support) : arcY, z)
      .addScaledVector(centerOffset, -FLIGHT_PIVOT_HEIGHT);
    visual.setFlightPose?.({time: elapsed, strength, blend: launchBlend * landBlend});
  }

  function update(delta) {
    if (disposed) return;
    const dt = Number.isFinite(delta) ? Math.max(0, delta) : 0;
    const player = getPlayer();
    if (active && !canKeepHolding(player)) {
      settleInterruptedFlight();
    } else if (flight) {
      flight.elapsed += dt;
      if (flight.elapsed >= flight.duration) settle(flight.endpoint);
      else paintFlight();
    } else if (holding()) {
      if (charging) chargeTime += dt;
      paintCarry();
    }
    if (!active) {
      searchIn -= dt;
      if (!available()) target = null;
      else if (searchIn <= 0) {
        target = findTarget(getNpcs(), player);
        searchIn = SEARCH_SECONDS;
      }
    }
    publish();
  }

  function cancel() {
    settleInterruptedFlight();
    target = null;
    searchIn = 0;
    publish();
  }

  return {interact, getAimedGuest, startCharge, releaseCharge, cancelCharge, update, cancel,
    get holding() { return holding(); },
    get busy() { return Boolean(active); },
    dispose() {
      if (disposed) return;
      disposed = true;
      cancel();
    },
  };
}
