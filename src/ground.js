// The ground, as one thing everything can ask.
//
// The island has a shape - the hill - and surfaces laid on top of it: the
// roads, the pavements, the sand. A thing that stands on the ground stands on
// the top of the surface under it, so the height comes in two parts: the
// shape of the land, and the lift of the surface that is laid on it.
//
// One lookup answers the height and what the ground is made of, so the ground
// a car feels under its wheels, the ground a person stands on and the ground
// the roads are drawn at are the same number by construction, rather than
// three that have to be kept in step by hand.
//
// The surfaces are found through a grid, the same shape as the one the
// colliders use. There are hundreds of them - every road and every pavement
// is one - and walking the whole list for every wheel of every car every
// frame is more than the frame can afford.

import { insidePolygon } from './collision.js';
import { ROAD_TOP, WALK_TOP } from './config.js';

// What each kind of ground is like to drive on, and how high it sits above
// the land underneath it.
//
// `grip` scales how hard the car can steer and how much of a shove it takes
// before it slides; `drag` is how much of the engine's push the surface eats,
// with 1 being a dry road and 2 being sand that the wheels sink into. The
// numbers are not physics, they are the feel of the surface, and they are
// here so that adding a surface to a map is only a polygon and a name.
export const SURFACE_KINDS = {
  asphalt: { lift: ROAD_TOP, grip: 1, drag: 1 },
  walk: { lift: WALK_TOP, grip: 0.96, drag: 1.1 },
  grass: { lift: 0, grip: 0.8, drag: 1.7 },
  sand: { lift: 0.03, grip: 0.58, drag: 2.4 },
  rock: { lift: 0, grip: 0.9, drag: 1.2 },
  shallow: { lift: 0, grip: 0.45, drag: 3.2 },
  // The bridge deck is a road that is not on the ground but a little above it.
  deck: { lift: ROAD_TOP + 0.02, grip: 1, drag: 1 },
};

const FALLBACK = SURFACE_KINDS.asphalt;

// The grid the surfaces are found through. Four metres is about as coarse as
// it can be and still keep a car's wheel on one cell.
const CELL = 4;

// One number per cell, so the grid is a plain Map with integer keys.
function cellKey(cx, cz) {
  return (cx & 0xffff) * 65536 + (cz & 0xffff);
}

// The ground footprint of a surface: a rectangle has its own, a turned box
// gets the extent of the box turned, and a polygon gets its bounding box.
function boundsOf(area) {
  if (area.rect) return area.rect;
  if (area.box) {
    const b = area.box;
    const s = Math.abs(Math.sin(b.heading));
    const c = Math.abs(Math.cos(b.heading));
    const hx = b.halfL * s + b.halfW * c;
    const hz = b.halfL * c + b.halfW * s;
    return { minX: b.x - hx, maxX: b.x + hx, minZ: b.z - hz, maxZ: b.z + hz };
  }
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const [x, z] of area.ring) {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }
  return { minX, maxX, minZ, maxZ };
}

// Whether a surface covers a point.
function covers(area, x, z) {
  if (area.rect) {
    const r = area.rect;
    return x >= r.minX && x <= r.maxX && z >= r.minZ && z <= r.maxZ;
  }
  if (area.box) {
    const b = area.box;
    const dx = x - b.x;
    const dz = z - b.z;
    const side = dx * Math.cos(b.heading) - dz * Math.sin(b.heading);
    const fwd = dx * Math.sin(b.heading) + dz * Math.cos(b.heading);
    return Math.abs(side) <= b.halfW && Math.abs(fwd) <= b.halfL;
  }
  return insidePolygon(x, z, area.ring);
}

// The ground: the shape of the land, and the surfaces laid on it.
//
// The surfaces are searched in the order they are laid, and the first one
// that covers a point is the one on top of it, so a patch of sand laid over a
// road wins by being laid after it.
export function createGround({ base, fallback = 'asphalt' }) {
  // The bare land, where no surface has been laid. It feels like a road,
  // because that is what the island has always felt like, but it is the land
  // itself: nothing has been laid on it, so it is not a road's height up.
  const bare = { kind: fallback, lift: 0 };
  const areas = [];
  const cells = new Map();
  const where = new Map();

  // Lays a surface on the ground.
  function addArea(area) {
    areas.push(area);
    const b = boundsOf(area);
    const keys = [];
    for (let cz = Math.floor(b.minZ / CELL); cz <= Math.floor(b.maxZ / CELL); cz += 1) {
      for (let cx = Math.floor(b.minX / CELL); cx <= Math.floor(b.maxX / CELL); cx += 1) {
        const key = cellKey(cx, cz);
        keys.push(key);
        let bucket = cells.get(key);
        if (!bucket) {
          bucket = [];
          cells.set(key, bucket);
        }
        bucket.push(area);
      }
    }
    where.set(area, keys);
    return area;
  }

  // The surface on top at a point, or null for the bare land.
  function areaAt(x, z) {
    const bucket = cells.get(cellKey(Math.floor(x / CELL), Math.floor(z / CELL)));
    if (!bucket) return null;
    for (let i = 0; i < bucket.length; i += 1) {
      if (covers(bucket[i], x, z)) return bucket[i];
    }
    return null;
  }

  // What the ground is made of at a point.
  function kindAt(x, z) {
    const area = areaAt(x, z);
    return area ? area.kind : bare.kind;
  }

  // How high the ground is: the shape of the land, plus the lift of whatever
  // surface is laid on it. This is the height a thing stands on.
  function heightAt(x, z) {
    const area = areaAt(x, z);
    const feel = area ? SURFACE_KINDS[area.kind] : null;
    return base(x, z) + (feel ? feel.lift : bare.lift);
  }

  // The height, the kind and the feel of the ground, in one lookup.
  function surfaceAt(x, z, out = {}) {
    const area = areaAt(x, z);
    const kind = area ? area.kind : bare.kind;
    const feel = SURFACE_KINDS[kind] ?? FALLBACK;
    out.height = base(x, z) + (area ? feel.lift : bare.lift);
    out.kind = kind;
    out.grip = feel.grip;
    out.drag = feel.drag;
    return out;
  }

  return { addArea, areaAt, kindAt, heightAt, surfaceAt, baseAt: base, areas };
}

// The list of ground types a map declares, turned into what createGround
// wants. A map may name the polygons itself; anything it leaves unnamed is
// still ground, it is just the default surface.
export function surfaceAreas(spec = []) {
  const out = [];
  for (const area of spec) {
    if (!area) continue;
    if (area.rect && area.kind) {
      out.push({ rect: area.rect, kind: area.kind });
    } else if (area.ring && area.kind) {
      out.push({ ring: area.ring, kind: area.kind });
    }
  }
  return out;
}
