// Surface-water adaptation of Over-the-Window. See THIRD_PARTY_NOTICES.md.
import {CodropsPhysics, DROP_SCALE} from './codrops-physics.js?v=82';
import {HeartfeltRain} from './heartfelt-rain.js';
import {WaterMap} from './raindrops.js?v=87';
import {RAIN_ZOOM} from './heartfelt-field.js?v=82';

export {RAIN_ZOOM, DROP_SCALE};
// Real-time map cadence. Focused holds scale the water time inside each tick.
export const SIMULATION_STEP = 1 / 30;
let spriteImages;

function loadImage(name) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error(`Unable to load rain sprite: ${name}`));
    image.src = new URL(`./assets/${name}`, import.meta.url).href;
  });
}

function loadSprites() {
  return spriteImages ??= Promise.all([
    loadImage('drop-alpha.png'), loadImage('drop-color.png'),
  ]).catch(error => { spriteImages = undefined; throw error; });
}

// Width/height are fixed logical glass coordinates, independent of camera and DPR.
// This module owns CPU maps. Its consumer owns and disposes Three.js textures.
export async function createRainPane({width, height, intensity = 1}) {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width < 1 || height < 1) {
    throw new RangeError('Rain pane width and height must be positive finite pixels.');
  }
  width = Math.round(width); height = Math.round(height);
  const [alpha, color] = await loadSprites();
  const physics = new CodropsPhysics(width, height);
  const rainfall = value => Math.max(0, Math.min(1, Number.isFinite(value) ? value : 1));
  let currentIntensity = rainfall(intensity);
  physics.setRainIntensity(currentIntensity);
  // The first appearance can be drizzle. Keep the initial selected bodies,
  // rather than resetting or reseeding the pane as precipitation increases.
  if (currentIntensity < 1) physics.drops.length = Math.round(physics.drops.length * currentIntensity);
  const rain = new HeartfeltRain();
  const map = new WaterMap(alpha, color, {surfaceDensity: .12});
  map.physics = physics;
  map.field.rain = rain;
  map.resize(width, height);
  map.draw(physics.drops);
  const microGrid = [map.field.originX, map.field.originY, map.field.cols, map.field.rows];
  let active = true, disposed = false, accumulator = 0, waterAccumulator = 0;
  const slowStepOptions = {trailShrinkScale: SIMULATION_STEP * 60};
  const trail = (...args) => map.trail(...args);
  const absorb = (...args) => map.absorb(...args);

  function update(delta, {timeScale = 1} = {}) {
    if (disposed || !active || !Number.isFinite(delta) || delta <= 0) return false;
    const dt = Math.min(delta, .08);
    const scale = Number.isFinite(timeScale) ? Math.max(.15, Math.min(1, timeScale)) : 1;
    const revision = map.revision, maskRevision = map.maskRevision, fieldRevision = map.field.revision;
    const pending = accumulator + dt;
    waterAccumulator += dt * scale;
    accumulator = Math.min(pending, SIMULATION_STEP * 2);
    // Discard long-gap catch-up proportionally in both clocks. Mixing the scale
    // within a partial real tick also keeps press/release transitions continuous.
    waterAccumulator *= accumulator / pending;
    let stepped = false;
    while (accumulator >= SIMULATION_STEP) {
      const stepScale = Math.max(.15, Math.min(1, waterAccumulator / accumulator));
      const waterStep = SIMULATION_STEP * stepScale;
      rain.update(waterStep);
      map.updateRain(rain, physics, waterStep);
      physics.step(waterStep, trail, absorb, stepScale < 1 ? slowStepOptions : undefined);
      // Surface growth and trail age share the same clock as the water bodies.
      // Extra display frames must not redraw canvases or upload new map states.
      map.decay(waterStep);
      map.condense(waterStep);
      map.dirty = true;
      stepped = true;
      accumulator -= SIMULATION_STEP;
      waterAccumulator = Math.max(0, waterAccumulator - waterStep);
    }
    if (accumulator === 0) waterAccumulator = 0;
    if (!stepped) return false;
    // A bounded catch-up may advance two ticks; only its final maps are visible.
    map.draw(physics.drops);
    return revision !== map.revision || maskRevision !== map.maskRevision || fieldRevision !== map.field.revision;
  }

  function setActive(value) {
    if (disposed) return;
    const next = Boolean(value);
    if (active === next) return;
    active = next;
    physics.active = active;
    accumulator = 0;
    waterAccumulator = 0;
  }

  function setIntensity(value) {
    if (disposed) return;
    const next = rainfall(value);
    if (next === currentIntensity) return;
    currentIntensity = next;
    // This affects new arrivals and condensation only. Existing water keeps
    // its mass, adhesion, runoff velocity and selected water clock.
    physics.setRainIntensity(next);
  }

  function dispose() {
    if (disposed) return;
    disposed = true; active = false; accumulator = waterAccumulator = 0;
    physics.active = false; physics.drops.length = 0;
    const canvases = new Set([
      map.canvas, map.mask, map.heightMap, map.residueMap, map.droplets,
      map.heightSprite, map.field.texture, ...map.sprites, ...map.heightSprites,
      ...map.shapedSprites.values(),
    ]);
    for (const canvas of canvases) { canvas.width = 1; canvas.height = 1; }
    map.beads.cells.clear(); map.beads.count = 0;
    map.field.heads.clear(); map.field.consumed.clear(); map.field.records.length = 0;
    map.field.pixels = null; map.field.rain = null;
    map.shapedSprites.clear(); map.deformedPixels.clear();
    map.spritePixels.length = 0; map.trailContours.normal.length = 0; map.trailContours.heartfelt.length = 0;
    map.maskPixels = null;
    map.trailMemory.resize(1, 1);
    map.trailBeads.paths = new WeakMap();
  }

  return {width, height, map, rain, physics, rainZoom: RAIN_ZOOM, dropScale: DROP_SCALE,
    microGrid, update, setActive, setIntensity, dispose};
}
