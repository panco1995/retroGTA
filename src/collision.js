// A collider source answers "what could touch this point": the world list
// uses its spatial index, a plain array is scanned as it is.
export function nearby(source, x, z, radius) {
  return source && typeof source.near === 'function' ? source.near(x, z, radius) : source;
}

export function insidePolygon(x, z, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i][0];
    const zi = poly[i][1];
    const xj = poly[j][0];
    const zj = poly[j][1];
    const cross = ((zi > z) !== (zj > z))
      && (x < ((xj - xi) * (z - zi)) / (zj - zi) + xi);
    if (cross) inside = !inside;
  }
  return inside;
}

function outOfRegion(x, z, colliders) {
  let hasRegion = false;
  let inRegion = false;
  for (let i = 0; i < colliders.length; i++) {
    const ring = colliders[i].keepInside;
    if (!ring) continue;
    hasRegion = true;
    if (!inRegion && insidePolygon(x, z, ring)) inRegion = true;
  }
  return hasRegion && !inRegion;
}

// Vehicle boxes store a real oriented rectangle. The axis-aligned bounds are
// only a broad footprint, and a rotated car's corners are empty air.
export function obbHitsCircle(x, z, heading, halfL, halfW, cx, cz, radius) {
  const dx = cx - x;
  const dz = cz - z;
  const side = dx * Math.cos(heading) - dz * Math.sin(heading);
  const fwd = dx * Math.sin(heading) + dz * Math.cos(heading);
  const qx = Math.abs(side) - halfW;
  const qz = Math.abs(fwd) - halfL;
  if (qx <= 0 && qz <= 0) return true;
  const ox = qx > 0 ? qx : 0;
  const oz = qz > 0 ? qz : 0;
  return ox * ox + oz * oz < radius * radius;
}

function obbHitsAabb(x, z, heading, halfL, halfW, box) {
  const fx = Math.sin(heading);
  const fz = Math.cos(heading);
  const rx = Math.cos(heading);
  const rz = -Math.sin(heading);
  const bcx = (box.minX + box.maxX) / 2;
  const bcz = (box.minZ + box.maxZ) / 2;
  const bhx = (box.maxX - box.minX) / 2;
  const bhz = (box.maxZ - box.minZ) / 2;
  const axes = [[1, 0], [0, 1], [fx, fz], [rx, rz]];
  for (let i = 0; i < 4; i++) {
    const ax = axes[i][0];
    const az = axes[i][1];
    const dist = Math.abs((x - bcx) * ax + (z - bcz) * az);
    const reach = Math.abs(fx * ax + fz * az) * halfL
      + Math.abs(rx * ax + rz * az) * halfW
      + Math.abs(ax) * bhx
      + Math.abs(az) * bhz;
    if (dist >= reach) return false;
  }
  return true;
}

export function obbHitsObb(ax, az, aHeading, aHalfL, aHalfW, bx, bz, bHeading, bHalfL, bHalfW) {
  return obbContact(ax, az, aHeading, aHalfL, aHalfW, bx, bz, bHeading, bHalfL, bHalfW, null) !== null;
}

// How two oriented boxes overlap: the axis of least penetration, how far they
// have to be pushed apart along it, and where they touch.
//
// This is the separating axis test with the answer kept instead of thrown away.
// Of the four axes that have to be tested - each box's own two - the one with
// the least overlap is the one they are really apart along, and pushing along it
// is the shortest way out of each other. That is what a collision needs: a
// direction, a depth, and a point to apply a force at.
//
// The normal points from `a` towards `b`, so moving `b` along `normal * depth`
// (and `a` back along `-normal * depth`, weighted by mass) separates them.
//
// The contact point is the middle of the stretch of the separating axis that
// both boxes cover - where the two skins actually meet. It matters: a force
// applied there turns each box about its own centre by however far the point is
// off to one side, and a T-bone hit on the front door and one on the back door
// are the same push at different places, which is the whole difference between
// a car that swings one way and one that swings the other.
export function obbContact(ax, az, aHeading, aHalfL, aHalfW, bx, bz, bHeading, bHalfL, bHalfW, out = {}) {
  const afx = Math.sin(aHeading);
  const afz = Math.cos(aHeading);
  const arx = Math.cos(aHeading);
  const arz = -Math.sin(aHeading);
  const bfx = Math.sin(bHeading);
  const bfz = Math.cos(bHeading);
  const brx = Math.cos(bHeading);
  const brz = -Math.sin(bHeading);
  const axes = [[afx, afz], [arx, arz], [bfx, bfz], [brx, brz]];
  const dx = bx - ax;
  const dz = bz - az;
  let best = Infinity;
  let nx = 0;
  let nz = 0;
  let contactX = 0;
  let contactZ = 0;
  for (let i = 0; i < 4; i += 1) {
    const axisX = axes[i][0];
    const axisZ = axes[i][1];
    const dist = dx * axisX + dz * axisZ;
    const reachA = Math.abs(afx * axisX + afz * axisZ) * aHalfL
      + Math.abs(arx * axisX + arz * axisZ) * aHalfW;
    const reachB = Math.abs(bfx * axisX + bfz * axisZ) * bHalfL
      + Math.abs(brx * axisX + brz * axisZ) * bHalfW;
    const reach = reachA + reachB;
    if (Math.abs(dist) >= reach) return null;
    const depth = reach - Math.abs(dist);
    if (depth < best) {
      best = depth;
      const sign = dist < 0 ? -1 : 1;
      nx = axisX * sign;
      nz = axisZ * sign;
      // The contact point, as a full two-dimensional position.
      //
      // Along the normal it is where the two skins meet, so it lies on the
      // bounding planes rather than at either centre. Across the normal it is
      // where the two boxes meet side to side - the middle of the stretch they
      // both cover - which is what makes a hit on the front door different from
      // one on the back door.
      //
      // A point taken only along the normal would lie on the line between the
      // two centres, and a force through both centres turns neither car: that
      // was the bug that made a T-bone on the doors not turn the car at all.
      const tx = -nz;
      const tz = nx;
      const across = dx * tx + dz * tz;
      const meet = (dist - reachB + reachA) / 2;
      contactX = ax + axisX * meet + tx * (across / 2);
      contactZ = az + axisZ * meet + tz * (across / 2);
    }
  }
  if (!out) return { nx, nz, depth: best };
  out.nx = nx;
  out.nz = nz;
  out.depth = best;
  out.cx = contactX;
  out.cz = contactZ;
  return out;
}

// Ways out of a vehicle rectangle, nearest first. Null when the circle is already clear.
export function circleExitsFromObb(x, z, radius, ox, oz, heading, halfL, halfW) {
  const dx = x - ox;
  const dz = z - oz;
  const cos = Math.cos(heading);
  const sin = Math.sin(heading);
  const side = dx * cos - dz * sin;
  const fwd = dx * sin + dz * cos;
  const limitS = halfW + radius;
  const limitF = halfL + radius;
  if (Math.abs(side) >= limitS || Math.abs(fwd) >= limitF) return null;
  const clampS = Math.max(-limitS, Math.min(limitS, side));
  const clampF = Math.max(-limitF, Math.min(limitF, fwd));
  const edges = [
    [-limitS, clampF],
    [limitS, clampF],
    [clampS, -limitF],
    [clampS, limitF],
  ];
  edges.sort((a, b) => ((a[0] - side) ** 2 + (a[1] - fwd) ** 2) - ((b[0] - side) ** 2 + (b[1] - fwd) ** 2));
  return edges.map(([s, f]) => ({
    x: ox + s * cos + f * sin,
    z: oz - s * sin + f * cos,
  }));
}

// The island edge is a rule, not an object, so there is no collider to hand
// back for it. It still stops the car.
const REGION = { region: true };

// How far below the top of a ledge the ground under a body may be and still
// count as standing on the raised piece of ground the ledge belongs to rather
// than at its foot. A kerb is a step, not a rise: a body on the street below the
// hill has its ground level with the ground outside the edge, and a body on the
// hill has its ground up at the top of it.
const LEDGE_GIVE = 0.5;

// The collider that stops a car, if one does.
//
// `span` is the height range the car occupies, when the caller knows it. A
// collider that carries `minY`/`maxY` only counts when the two ranges overlap:
// that is what lets a wall stand along the side of a raised road without
// blocking the street it passes over, and what a cliff face needs.
//
// `span.ground` is the height of the ground the car is standing on, when the
// caller knows that too. It is only used for a `ledge`, which is the lip of a
// raised piece of ground rather than a wall standing on it; see below.
//
// A collider with no height of its own is a wall of the world - a building, a
// kerb - and stops anything at any height, which is what it always did.
function blockerFor(x, z, heading, length, width, colliders, circles, span = null) {
  const halfL = length / 2;
  const halfW = width / 2;
  const fx = Math.sin(heading);
  const fz = Math.cos(heading);
  // The car reaches halfL ahead of its centre, so that is how far the query
  // has to look to catch anything it would drive into.
  const list = nearby(colliders, x, z, halfL + halfW);
  if (outOfRegion(x, z, list)
    || outOfRegion(x + fx * halfL, z + fz * halfL, list)
    || outOfRegion(x - fx * halfL, z - fz * halfL, list)) return REGION;
  for (let i = 0; i < list.length; i++) {
    const c = list[i];
    if (c.keepInside) continue;
    // Above or below it, and so not in its way.
    if (span && c.minY !== undefined
      && (span.max <= c.minY || span.min >= c.maxY)) continue;
    // A ledge is the lip of a raised piece of ground: solid from the ground
    // outside up to the ground on top, so a car at the foot of a cliff is
    // stopped by it. But a car standing on the hill above it stands on the same
    // ground the lip reaches, and must be able to drive off the edge.
    //
    // What tells the two apart is how high the ground under the car is, not how
    // high the car is: `maxY` is the top of the lip, which is the ground on the
    // hill. A car standing at or near that height is on the hill and drives off;
    // one down at the street is at the foot and is stopped.
    //
    // A car in the air passes for the same reason, from the other side: once it
    // has driven out over the drop it is above the face of the cliff, and the
    // face is not in its way. When it lands below, the ground under it is the
    // street again and the lip stops it like any wall.
    if (c.ledge && span) {
      if (span.over) continue;
      const at = groundAt(span, x, z);
      if (at !== undefined && at >= c.maxY - LEDGE_GIVE) continue;
    }
    if (c.obb) {
      if (obbHitsObb(x, z, heading, halfL, halfW, c.x, c.z, c.heading, c.halfL, c.halfW)) return c;
    } else if (c.circle) {
      if (obbHitsCircle(x, z, heading, halfL, halfW, c.x, c.z, c.radius)) return c;
    } else if (obbHitsAabb(x, z, heading, halfL, halfW, c)) return c;
  }
  if (circles) {
    for (let i = 0; i < circles.length; i++) {
      const body = circles[i];
      if (obbHitsCircle(x, z, heading, halfL, halfW, body.x, body.z, body.radius || 0.36)) return body;
    }
  }
  return null;
}

export function vehicleBlocked(x, z, heading, length, width, colliders, circles, span = null) {
  return blockerFor(x, z, heading, length, width, colliders, circles, span) !== null;
}

// The collider that stops the car, so a caller can tell a wall from a piece
// of street furniture it could throw out of the way instead of bouncing off.
export function vehicleBlockedBy(x, z, heading, length, width, colliders, circles, span = null) {
  const blocker = blockerFor(x, z, heading, length, width, colliders, circles, span);
  return blocker === REGION ? null : blocker;
}

export function blocked(x, z, radius, colliders, span = null) {
  const r2 = radius * radius;
  const list = nearby(colliders, x, z, radius);
  let hasRegion = false;
  let inRegion = false;
  for (let i = 0; i < list.length; i++) {
    const c = list[i];
    if (c.keepInside) {
      hasRegion = true;
      if (!inRegion && insidePolygon(x, z, c.keepInside)) inRegion = true;
      continue;
    }
    // The lip of a raised piece of ground, for a body on foot. A person standing
    // on the hill is standing on the ground the lip reaches, and walks over it;
    // one standing on the street is at the foot of the cliff, and the lip is a
    // wall.
    //
    // Read from the ground under the body, not from where its feet are: a body
    // in the middle of a jump has its feet most of a metre up in the air, and the
    // low ends of the hill's edge are shorter than that. Read by the feet, a hop
    // at the foot of the hill carried the body over the lip and put it down on
    // ground a metre and a half higher than the jump could reach.
    if (c.ledge && span) {
      if (span.over) continue;
      const at = groundAt(span, x, z);
      if (at === undefined) {
        // No ground to ask about: fall back to the body's own height, which is
        // what a caller that only knows where it is can offer.
        if (span.min >= c.maxY) continue;
      } else if (at >= c.maxY - LEDGE_GIVE) {
        // Already up on the hill: the lip is the ground it stands on.
        continue;
      } else if (span.reach !== undefined && c.maxY <= span.reach) {
        // At the foot of the lip, and the lip is no higher than this body can
        // get its feet - a kerb a jump clears, a low bank it hops onto. The top
        // of the lip is the ground on the other side, so climbing it is climbing
        // onto ground it can reach; that is not the case a jump was getting
        // through sideways before, which was a metre-high lip with four metres
        // of hill behind it.
        continue;
      } else {
        return true;
      }
    }
    // A car is not a wall of one height: its bonnet is about a metre up and its
    // roof half a metre above that. A body's feet are compared with the height
    // of the car at the spot it is going to, which is what makes the bonnet
    // something a jump reaches and the roof something it does not - unless the
    // body is standing on the bonnet already.
    //
    // Only a collider that answers with `topAt` is treated this way. Every other
    // wall keeps the single `maxY` it was built with, and a wall with no height
    // at all is still a wall of the world that stops anything.
    if (c.topAt && span) {
      const top = c.topAt(x, z);
      if (top !== null && top !== undefined && span.min >= top) continue;
    }
    // A wall that stands below the body, or above its head, is not in the
    // way: what is in the way is a wall the body would have to go through.
    if (span && c.minY !== undefined && !c.ledge && !c.topAt
      && (span.max <= c.minY || span.min >= c.maxY)) continue;
    if (c.circle) {
      const px = x - c.x;
      const pz = z - c.z;
      const reach = radius + c.radius;
      if (px * px + pz * pz < reach * reach) return true;
      continue;
    }
    if (c.obb) {
      if (obbHitsCircle(c.x, c.z, c.heading, c.halfL, c.halfW, x, z, radius)) return true;
      continue;
    }
    const cx = x < c.minX ? c.minX : x > c.maxX ? c.maxX : x;
    const cz = z < c.minZ ? c.minZ : z > c.maxZ ? c.maxZ : z;
    const dx = x - cx;
    const dz = z - cz;
    if (dx * dx + dz * dz < r2) return true;
  }
  return hasRegion && !inRegion;
}

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

// The height of the ground under a body, as a collider test needs it.
//
// A caller that knows the ground under the body as a function passes
// `groundAt`, and it is asked at the spot being tested - the spot the body is
// moving to, not the one it is leaving. One that only knows the height it is
// standing at passes `ground`, and that is used as it is.
function groundAt(span, x, z) {
  if (!span) return undefined;
  if (typeof span.groundAt === 'function') return span.groundAt(x, z);
  return span.ground;
}

// A circle against an axis aligned box, in the box's own frame. The centre
// can be inside the box, and then the way out is the nearest face.
function boxContact(x, z, radius, minX, maxX, minZ, maxZ) {
  const cx = clamp(x, minX, maxX);
  const cz = clamp(z, minZ, maxZ);
  const dx = x - cx;
  const dz = z - cz;
  const d2 = dx * dx + dz * dz;
  if (d2 > radius * radius) return null;
  if (d2 > 1e-9) {
    const d = Math.sqrt(d2);
    return { nx: dx / d, nz: dz / d, depth: radius - d };
  }
  const left = x - minX;
  const right = maxX - x;
  const near = z - minZ;
  const far = maxZ - z;
  const m = Math.min(left, right, near, far);
  if (m === left) return { nx: -1, nz: 0, depth: left + radius };
  if (m === right) return { nx: 1, nz: 0, depth: right + radius };
  if (m === near) return { nx: 0, nz: -1, depth: near + radius };
  return { nx: 0, nz: 1, depth: far + radius };
}

// How a circle touches a collider: the direction that pushes it clear and how
// far it has to move to get out. Null when the two do not touch.
export function circleContact(x, z, radius, c) {
  if (c.circle) {
    // Away from the middle of the circle, like a box: the normal says which
    // way the body has to go to get clear of it. Pointing it the other way -
    // at the middle - pushed the body further in, so walking into a lamp post
    // or a hydrant stopped the body dead instead of sliding round it.
    const dx = x - c.x;
    const dz = z - c.z;
    const d = Math.hypot(dx, dz);
    const reach = radius + c.radius;
    if (d >= reach) return null;
    if (d < 1e-6) return { nx: 1, nz: 0, depth: reach };
    return { nx: dx / d, nz: dz / d, depth: reach - d };
  }
  if (c.obb) {
    // Into the box's own frame: forward along the body, sideways across it.
    const fx = Math.sin(c.heading);
    const fz = Math.cos(c.heading);
    const rx = Math.cos(c.heading);
    const rz = -Math.sin(c.heading);
    const relX = x - c.x;
    const relZ = z - c.z;
    const hit = boxContact(
      relX * fx + relZ * fz,
      relX * rx + relZ * rz,
      radius,
      -c.halfL,
      c.halfL,
      -c.halfW,
      c.halfW,
    );
    if (!hit) return null;
    return {
      nx: hit.nx * fx + hit.nz * rx,
      nz: hit.nx * fz + hit.nz * rz,
      depth: hit.depth,
    };
  }
  return boxContact(x, z, radius, c.minX, c.maxX, c.minZ, c.maxZ);
}

// The deepest thing a circle is touching. That is the surface it has to
// slide along.
export function deepestContact(x, z, radius, colliders) {
  const list = nearby(colliders, x, z, radius);
  let best = null;
  for (let i = 0; i < list.length; i += 1) {
    const c = list[i];
    if (c.keepInside) continue;
    const hit = circleContact(x, z, radius, c);
    if (hit && (!best || hit.depth > best.depth)) best = hit;
  }
  return best;
}

export function moveCircle(x, z, dx, dz, radius, colliders, span = null) {
  const nx = x + dx;
  const nz = z + dz;
  if (!blocked(nx, nz, radius, colliders, span)) return { x: nx, z: nz };

  // The step went into something. Slide along the surface it hit instead of
  // stopping dead against it: step back out to the surface and keep the part
  // of the step that runs along it.
  const hit = deepestContact(nx, nz, radius, colliders);
  if (hit) {
    const sx = nx + hit.nx * hit.depth;
    const sz = nz + hit.nz * hit.depth;
    if (!blocked(sx, sz, radius, colliders, span)) return { x: sx, z: sz };
    // The slide put the body exactly where it touches, and a body that is
    // exactly touching is a body that is still touching - the last bit of the
    // step is lost to the arithmetic. Try again, a hair further out.
    const out = hit.depth + 1e-9;
    const ax = nx + hit.nx * out;
    const az = nz + hit.nz * out;
    if (!blocked(ax, az, radius, colliders, span)) return { x: ax, z: az };
  }

  // A corner, or a surface the slide cannot reach: take whichever axis is
  // still free.
  if (!blocked(nx, z, radius, colliders, span)) return { x: nx, z: z };
  if (!blocked(x, nz, radius, colliders, span)) return { x, z: nz };

  // Wedged inside something: climb out of it.
  const stuck = deepestContact(x, z, radius, colliders);
  if (stuck && stuck.depth > 0) {
    const ex = x + stuck.nx * stuck.depth;
    const ez = z + stuck.nz * stuck.depth;
    if (!blocked(ex, ez, radius, colliders)) return { x: ex, z: ez };
    const out = stuck.depth + 1e-9;
    const ax = x + stuck.nx * out;
    const az = z + stuck.nz * out;
    if (!blocked(ax, az, radius, colliders)) return { x: ax, z: az };
  }
  return { x, z };
}
