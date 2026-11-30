const EPSILON = 1e-8;

/** Sweep the horizontal footprint of a flying character through the walking zone. */
export function sweepNpcFlight(from, to, zone, {radius = .2} = {}) {
  if (!zone?.bounds || ![from?.x, from?.z, to?.x, to?.z, radius].every(Number.isFinite) || radius < 0) return null;
  const dx = to.x - from.x, dz = to.z - from.z;
  const lengthSquared = dx * dx + dz * dz;
  if (lengthSquared <= EPSILON ** 2) return null;
  let hit = null;
  const contactNormals = [];
  let normalX = 0, normalZ = 0;

  function contact(t, nx, nz) {
    if (t < -EPSILON || t > 1 + EPSILON || dx * nx + dz * nz >= -EPSILON) return;
    t = Math.max(0, Math.min(1, t));
    if (!hit || t < hit.t - EPSILON) {
      hit = {t, x: from.x + dx * t, z: from.z + dz * t, nx, nz};
      contactNormals.length = 0;
      contactNormals.push([nx, nz]);
      normalX = nx;
      normalZ = nz;
    } else if (Math.abs(t - hit.t) <= EPSILON) {
      // At a true corner both faces constrain the rebound at the same instant.
      if (contactNormals.some(([x, z]) => Math.abs(x - nx) + Math.abs(z - nz) < EPSILON)) return;
      contactNormals.push([nx, nz]);
      normalX += nx;
      normalZ += nz;
      const length = Math.hypot(normalX, normalZ);
      if (length > EPSILON) {
        hit.nx = normalX / length;
        hit.nz = normalZ / length;
      }
    }
  }

  const bounds = zone.bounds;
  if (dx < -EPSILON) contact(Math.max(0, (bounds.minX + radius - from.x) / dx), 1, 0);
  if (dx > EPSILON) contact(Math.max(0, (bounds.maxX - radius - from.x) / dx), -1, 0);
  if (dz < -EPSILON) contact(Math.max(0, (bounds.minZ + radius - from.z) / dz), 0, 1);
  if (dz > EPSILON) contact(Math.max(0, (bounds.maxZ - radius - from.z) / dz), 0, -1);

  for (const box of zone.obstacles ?? []) {
    if (Math.max(from.x, to.x) < box.minX - radius || Math.min(from.x, to.x) > box.maxX + radius ||
        Math.max(from.z, to.z) < box.minZ - radius || Math.min(from.z, to.z) > box.maxZ + radius) continue;

    const offsetX = from.x - Math.max(box.minX, Math.min(from.x, box.maxX));
    const offsetZ = from.z - Math.max(box.minZ, Math.min(from.z, box.maxZ));
    const separation = Math.hypot(offsetX, offsetZ);
    if (separation > EPSILON && separation < radius - EPSILON) {
      contact(0, offsetX / separation, offsetZ / separation);
    } else if (separation <= EPSILON) {
      const margins = [
        [from.x - box.minX, -1, 0], [box.maxX - from.x, 1, 0],
        [from.z - box.minZ, 0, -1], [box.maxZ - from.z, 0, 1],
      ];
      const [distance, nx, nz] = margins.reduce((nearest, face) => face[0] < nearest[0] ? face : nearest);
      if (distance >= -EPSILON) contact(0, nx, nz);
    }

    if (Math.abs(dx) > EPSILON) {
      const nx = -Math.sign(dx);
      const x = nx < 0 ? box.minX - radius : box.maxX + radius;
      const t = (x - from.x) / dx, z = from.z + dz * t;
      if (z >= box.minZ - EPSILON && z <= box.maxZ + EPSILON) contact(t, nx, 0);
    }
    if (Math.abs(dz) > EPSILON) {
      const nz = -Math.sign(dz);
      const z = nz < 0 ? box.minZ - radius : box.maxZ + radius;
      const t = (z - from.z) / dz, x = from.x + dx * t;
      if (x >= box.minX - EPSILON && x <= box.maxX + EPSILON) contact(t, 0, nz);
    }

    if (radius <= EPSILON) continue;
    for (const [cornerX, nx] of [[box.minX, -1], [box.maxX, 1]]) {
      for (const [cornerZ, nz] of [[box.minZ, -1], [box.maxZ, 1]]) {
        const x = from.x - cornerX, z = from.z - cornerZ;
        const projected = x * dx + z * dz;
        const determinant = projected * projected - lengthSquared * (x * x + z * z - radius * radius);
        if (determinant <= 0) continue;
        const t = (-projected - Math.sqrt(determinant)) / lengthSquared;
        const normalX = (x + dx * t) / radius, normalZ = (z + dz * t) / radius;
        if (normalX * nx >= -EPSILON && normalZ * nz >= -EPSILON) contact(t, normalX, normalZ);
      }
    }
  }
  return hit;
}
