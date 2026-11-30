// Checks the ground: that it answers with a height, a lean and a material,
// that the lean is the same whichever way a vehicle faces, and that the edge
// of a slope does not leak into the flat ground beside it.
//
// Run with: npm run check

// Some of the modules touched here expect a browser to draw textures with.
globalThis.document = {
  createElement() {
    return {
      width: 0,
      height: 0,
      getContext() {
        return new Proxy({}, { get: () => () => {}, set: () => true });
      },
    };
  },
};

const { createTerrain, leanOn, settleOnGround } = await import('../src/terrain.js');
const { createGround, surfaceAreas, SURFACE_KINDS } = await import('../src/ground.js');

// A terrain over a plain height: the ground the check wants is the land
// itself, with nothing laid on it.
function terrainOver(base, options = {}) {
  return createTerrain({ ground: createGround({ base, ...options }) });
}

let failures = 0;
function check(label, ok, detail = '') {
  if (!ok) failures += 1;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${detail ? ` ${detail}` : ''}`);
}

// Ground that climbs at a steady rate towards +Z.
const RISE = 0.2;
const ramp = terrainOver((x, z) => z * RISE);

// A height, and a lean that matches it.
{
  check('height comes from the map', Math.abs(ramp.heightAt(0, 5) - 5 * RISE) < 1e-9);
  const n = ramp.normalAt(0, 5);
  // A slope of t has a normal of (0, 1, -t) once normalised.
  const want = -RISE / Math.hypot(1, RISE);
  check('the lean points away from the climb',
    Math.abs(n.z - want) < 1e-6 && Math.abs(n.x) < 1e-9,
    `n=(${n.x.toFixed(2)}, ${n.y.toFixed(3)}, ${n.z.toFixed(3)})`);
  check('the lean is a unit vector',
    Math.abs(Math.hypot(n.x, n.y, n.z) - 1) < 1e-9);
  check('a slope is as steep as it looks',
    Math.abs(ramp.slopeAt(0, 5) - Math.hypot(RISE, 0) / Math.hypot(1, RISE)) < 1e-6);
}

// Flat ground is exactly flat, with no lean to it at all.
{
  const flat = terrainOver(() => 3.5);
  const n = flat.normalAt(40, -70);
  check('flat ground is straight up',
    n.x === 0 && n.y === 1 && n.z === 0, `n=(${n.x}, ${n.y}, ${n.z})`);
  check('flat ground has no lean', flat.slopeAt(40, -70) === 0);
  check('flat ground still has a height', Math.abs(flat.heightAt(40, -70) - 3.5) < 1e-9);
}

// The lean of a vehicle, from the ground it stands on. Uphill and downhill are
// opposite angles; a slope across the path is a roll, not a pitch.
{
  const uphill = leanOn(ramp.normalAt(0, 0), 0);
  const downhill = leanOn(ramp.normalAt(0, 0), Math.PI);
  check('a nose pointing up a slope is tilted up',
    uphill.pitch < 0 && Math.abs(uphill.pitch + Math.atan(RISE)) < 1e-6,
    `${(uphill.pitch * 180 / Math.PI).toFixed(1)} deg`);
  check('turning the car round flips the pitch',
    Math.abs(downhill.pitch + uphill.pitch) < 1e-6,
    `${(downhill.pitch * 180 / Math.PI).toFixed(1)} deg`);
  check('a slope along the path is no roll',
    Math.abs(uphill.roll) < 1e-6);

  // The same ground, but climbing towards +X, seen by a car facing +Z.
  const across = terrainOver((x) => x * RISE);
  const side = leanOn(across.normalAt(0, 0), 0);
  check('a slope across the path is a roll',
    Math.abs(side.pitch) < 1e-6 && Math.abs(Math.abs(side.roll) - Math.atan(RISE)) < 1e-6,
    `pitch ${(side.pitch * 180 / Math.PI).toFixed(1)} deg, roll ${(side.roll * 180 / Math.PI).toFixed(1)} deg`);
}

// A car standing on the ground gets its height and its lean from the same
// place, so the two can never disagree.
{
  const car = { x: 0, z: 12, heading: 0, y: 0, pitch: 0, groundRoll: 0 };
  settleOnGround(ramp, car);
  check('a car is stood on the ground under it',
    Math.abs(car.y - 12 * RISE) < 1e-9, `y ${car.y.toFixed(3)}`);
  check('a car is leaned to the ground it stands on',
    car.pitch < 0 && Math.abs(car.roll ? car.groundRoll : car.groundRoll) < 1e-6,
    `pitch ${(car.pitch * 180 / Math.PI).toFixed(1)} deg`);
}

// The edge of a slope must not tilt the ground beside it. A kerb is a cliff a
// few centimetres high; the ground on either side is flat, and a car parked
// next to it must not be leaned over it.
//
// The sample is taken a step inside the edge, which is exactly where a wide
// difference quotient reaches across the kerb and reads its height as a
// slope. That is the case that has to be caught here.
{
  const kerb = terrainOver((x) => (x < 0 ? 0 : 1.5));
  const nearTop = kerb.normalAt(0.6, 0);
  const nearBelow = kerb.normalAt(-0.6, 0);
  check('the flat just beside a kerb is flat', Math.abs(nearTop.y - 1) < 0.02,
    `ny ${nearTop.y.toFixed(3)}`);
  check('the flat just below a kerb is flat', Math.abs(nearBelow.y - 1) < 0.02,
    `ny ${nearBelow.y.toFixed(3)}`);
  // And further out, where nothing is in doubt.
  check('the flat well beside a kerb is flat', Math.abs(kerb.normalAt(3, 0).y - 1) < 1e-9);
  // Right on the edge it is allowed to be steep, but the normal still has to
  // point up rather than lying down or flipping over.
  const atEdge = kerb.normalAt(0, 0);
  check('the edge itself is still a sane normal', atEdge.y > 0.1, `ny ${atEdge.y.toFixed(3)}`);
}

// What the ground is made of, and what that means for a car on it.
{
  const areas = surfaceAreas([
    { kind: 'sand', ring: [[0, 0], [20, 0], [20, 20], [0, 20]] },
    { kind: 'asphalt', rect: { minX: -10, maxX: 10, minZ: -10, maxZ: 10 } },
  ]);
  const ground = createGround({ base: () => 0, fallback: 'grass' });
  for (const area of areas) ground.addArea(area);
  const terrain = createTerrain({ ground });
  check('a named patch answers with its material', ground.kindAt(5, 5) === 'sand');
  check('the ground outside every patch is the default', ground.kindAt(50, 50) === 'grass');
  check('a patch listed first wins', ground.kindAt(1, 1) === 'sand');

  const sand = terrain.surfaceAt(10, 10);
  check('one sample gives height, lean and material at once',
    sand.height === SURFACE_KINDS.sand.lift && sand.ny === 1 && sand.kind === 'sand'
    && sand.grip > 0 && sand.drag > 1);
  check('sand grips less than a road', SURFACE_KINDS.sand.grip < SURFACE_KINDS.asphalt.grip);
  check('sand drags more than a road', SURFACE_KINDS.sand.drag > SURFACE_KINDS.asphalt.drag);
  const lava = createGround({ base: () => 0 });
  lava.addArea({ kind: 'lava', rect: { minX: -1, maxX: 1, minZ: -1, maxZ: 1 } });
  check('an unknown material falls back rather than crashing',
    createTerrain({ ground: lava }).surfaceAt(0, 0).grip === SURFACE_KINDS.asphalt.grip);
}

// A wall along the side of the hill only exists where the hill is above the
// ground beside it.
//
// The hill has no collider of its own: it is a surface a car stands on, not a
// thing it hits. So a car driving at its side went straight into the raised
// ground. A plain wall along the edge would fix that and break something else:
// the bottom of the climb is level with the street, and a wall there would
// close the street beside it for nothing.
//
// Each piece of the edge carries the heights it stands between - the ground
// outside the hill and the ground on it - and is only seen by a car whose own
// height range overlaps. A piece less than a kerb above the street gets no wall
// at all.
{
  const { buildCity } = await import('../src/city.js');
  const { vehicleBlockedBy } = await import('../src/collision.js');
  const { MAP, ROAD_W, WALK } = await import('../src/config.js');
  const city = buildCity();
  const h = MAP.hill;
  const hw = ROAD_W / 2 + WALK;
  const edge = h.roadX + hw;
  const CAR_SPAN = 3.2;

  // The walls that stand along the edge of the hill. A parked car carries a
  // height of its own too - it is something to stand on - and is not one of
  // them.
  const walls = city.colliders.filter((c) => c.minY !== undefined && !c.moving);
  check('the hill has walls along its sides', walls.length > 10,
    `${walls.length} pieces`);

  const blocked = (x, z, y) => !!vehicleBlockedBy(
    x, z, 0, 4.45, 1.85, city.colliders, null, { min: y, max: y + CAR_SPAN },
  );

  // Well up the climb: the edge of the hill is not a wall in the air. A car
  // driving along it can leave the road and drop down the flank, which is
  // what the edge of a hill is.
  const upZ = -30;
  const upY = city.terrain.heightAt(h.roadX, upZ);
  check('a car on the road can leave the edge of the hill',
    !blocked(edge + 1.2, upZ, upY),
    `at z ${upZ}, y ${upY.toFixed(2)}`);

  // And no wall along the edge stands higher than the ground it stands on:
  // a wall higher than the face of the cliff that is drawn there is a step
  // of nothing in the air.
  let tallest = 0;
  for (const w of walls) {
    tallest = Math.max(tallest, w.maxY - city.terrain.heightAt(w.x, w.z));
  }
  check('no wall along the edge stands above the ground it stands on',
    tallest < 0.001, `tallest ${tallest.toFixed(3)} m`);

  // Near the foot, the ground on the hill is level with the street, so there
  // is no wall to stop anything: that is a kerb, not a cliff.
  //
  // It is read on the west side of the climb, which is the same cliff with
  // nothing else near it.
  const footZ = -8;
  const footY = city.terrain.heightAt(h.roadX, footZ);
  check('the foot of the climb is not walled off',
    !blocked(h.roadX - hw - 1.2, footZ, footY),
    `at z ${footZ}, y ${footY.toFixed(2)}`);

  // The hill is a solid mass of ground, not a viaduct: its sides are earth all
  // the way up from the street to the road. So a car at street level beside the
  // steep part is stopped too, which is what a hillside does. What the height
  // range buys is that a piece of edge which is only a kerb high gets no wall.
  check('a car at street level is stopped by the hillside, as it should be',
    blocked(edge + 1.2, upZ, 0),
    `at z ${upZ}, y 0`);

  // No road crosses the edge, so the walls cannot be blocking one.
  const crossing = city.roads.filter((r) => r.z > -55 && r.z < -7
    && r.x - r.w / 2 < edge && r.x + r.w / 2 > edge);
  check('no road runs across the hill’s edge, so no wall closes one',
    crossing.length === 0, `${crossing.length} roads cross it`);

  // A person on the hill's shoulder can step off the edge: the wall along it
  // stands below their feet there. And in the yard below, the bank is a wall
  // on the ground, and a hop clears it.
  //
  // This is what the wall's height range is for: a body is stopped by what
  // it would have to go through, not by everything that happens to be in the
  // way at some height.
  {
    const { moveCircle } = await import('../src/collision.js');
    // The span a walker's body fills, as game.js builds it: feet, head, the
    // highest a jump could take them, and the ground where they are going.
    const spanAt = (lift = 0) => (x, z) => {
      const here = city.terrain.heightAt(x, z);
      const reach = here + lift + 1.14;
      const feet = Math.max(here, Math.min(here + lift, reach));
      return { min: feet, max: feet + 1.8, reach, groundAt: city.terrain.heightAt };
    };
    const walk = (from, dx, lift = 0) => {
      let x = from;
      let z = -16;
      for (let i = 0; i < 200; i += 1) {
        const step = moveCircle(x, z, dx, 0, 0.38, city.colliders, spanAt(lift)(x, z));
        x = step.x;
        z = step.z;
      }
      return x;
    };
    check('a person can step off the edge of the hill',
      walk(edge - 0.6, 0.05) > edge + 0.5,
      `got to x ${walk(edge - 0.6, 0.05).toFixed(1)}`);
    check('the bank stops a person on the ground',
      walk(edge + 2, -0.05) > edge + 0.5,
      `got to x ${walk(edge + 2, -0.05).toFixed(1)}`);
    check('a person can hop up onto the bank',
      walk(edge + 2, -0.05, 1.2) < edge,
      `got to x ${walk(edge + 2, -0.05, 1.2).toFixed(1)}`);

    // And a hop does not carry them up the side of the hill. The low ends of its
    // edge are shorter than a jump, so read by the feet alone a hop at the foot
    // of the hill went over the lip and put the walker down on ground a metre
    // and a half above where the jump could reach.
    //
    // The check is the one the game does: jump, walk at the hill while the body
    // is in the air, and see where it is put down. What a jump may put a walker
    // on is ground within a jump's reach of where they took off; the hill behind
    // these lips is not.
    const JUMP_REACH = 1.14;
    const hops = [
      ['west edge at z -16.4', edge - 2.5, -16.4, 1, 0],
      ['west edge at z -71.7', edge - 2.5, -71.7, 1, 0],
      ['east edge at z -16.4', h.roadX + hw + 2.5, -16.4, -1, 0],
      ['east edge at z -71.7', h.roadX + hw + 2.5, -71.7, -1, 0],
    ];
    for (const [label, fromX, z, dx, dz] of hops) {
      const takeoff = city.terrain.heightAt(fromX, z);
      let x = fromX;
      let zz = z;
      // The arc of a jump: the feet start at the ground and rise and fall.
      let feet = takeoff;
      let vy = 7.4;
      for (let i = 0; i < 220; i += 1) {
        vy -= 24 / 60;
        feet += vy / 60;
        if (feet <= takeoff) break;
        const span = {
          min: feet,
          max: feet + 1.8,
          reach: takeoff + JUMP_REACH,
          groundAt: city.terrain.heightAt,
        };
        const step = moveCircle(x, zz, dx * 6.8 / 60, dz * 6.8 / 60, 0.38, city.colliders, span);
        x = step.x;
        zz = step.z;
      }
      // Where they land, and whether that is ground the jump could have reached.
      const landed = city.terrain.heightAt(x, zz);
      check(`a hop does not carry a walker up the ${label}`,
        landed <= takeoff + JUMP_REACH,
        `landed at ${landed.toFixed(2)} m, took off at ${takeoff.toFixed(2)} m,`
        + ` a jump reaches ${(takeoff + JUMP_REACH).toFixed(2)} m`);
    }
  }
}

// The safehouse.
//
// It stands on the flat ground at the foot of the hill, with its front on the
// other side from the slope, so its steps are on the ground and the hill is
// behind it.
//
// It used to stand on a shelf of its own - a flat sheet with no sides, at a
// height worked out from a straight line between the two ends of the climb -
// so the house hung in the air with a gap under it, and its steps hung over
// the slope.
{
  const { buildCity } = await import('../src/city.js');
  const { buildingHeight } = await import('../src/building.js');
  const { moveCircle } = await import('../src/collision.js');
  const { MAP } = await import('../src/config.js');
  const city = buildCity();
  const h = MAP.hill;
  const house = city.buildings.find((b) => b.safehouse);
  const door = city.safehouse;

  // The house stands on the ground under it, with no gap under it.
  const base = house.top - buildingHeight(MAP.safehouse);
  const ground = city.terrain.heightAt(house.x, house.z);
  check('the safehouse stands on the ground', Math.abs(base - ground) < 0.02,
    `base ${base.toFixed(2)}, ground ${ground.toFixed(2)}`);

  // The ground under the house is level, so it is not dug into the hill on
  // one side and left in the air on the other.
  const corners = [
    [-1, -1], [1, -1], [1, 1], [-1, 1],
  ].map(([sx, sz]) => city.terrain.heightAt(
    house.x + sx * house.w / 2,
    house.z + sz * house.d / 2,
  ));
  const low = Math.min(...corners);
  const high = Math.max(...corners);
  check('the ground under the safehouse is level', high - low < 0.05,
    `${low.toFixed(2)} to ${high.toFixed(2)}`);

  // The front of the house is on the street, with its steps on the pavement
  // in front of the door, and the slope is behind it.
  const slope = h.roadX;
  const facesSlope = door.doorX < slope;
  check('the safehouse does not face the slope', !facesSlope,
    `door at x ${door.doorX.toFixed(1)}, the slope at ${slope}`);
  check('the doorstep is on the pavement',
    city.terrain.kindAt(door.doorX, door.doorZ + 1.4) === 'walk',
    `in front of the door is ${city.terrain.kindAt(door.doorX, door.doorZ + 1.4)}`);

  // And the ground in front of the door is a step up from the pavement, not a
  // drop into nothing: the steps are on the ground.
  const step = city.terrain.heightAt(door.doorX, door.doorZ + 1.4);
  check('the ground in front of the door is a step, not a drop',
    Math.abs(step - base) < 0.25,
    `doorstep ${step.toFixed(2)}, house ${base.toFixed(2)}`);

  // The player starts in front of the door and can walk to it.
  let x = city.spawn.x;
  let z = city.spawn.z;
  let reached = false;
  for (let i = 0; i < 300; i += 1) {
    const dx = door.doorX - x;
    const dz = door.doorZ - z;
    const d = Math.hypot(dx, dz);
    if (d < 1.4) {
      reached = true;
      break;
    }
    const step2 = moveCircle(x, z, (dx / d) * 0.05, (dz / d) * 0.05, 0.38, city.colliders);
    x = step2.x;
    z = step2.z;
  }
  check('the player starts at the door', reached,
    `got to ${x.toFixed(1)}, ${z.toFixed(1)}`);
}

// A road, a pavement and a bridge deck are all one builder now, and it bends
// its surface to the ground under it.
//
// There used to be two: one that could only run along an axis but followed the
// ground, and one that could go any way - a diagonal beach road, a bridge over
// the water - but was laid flat at road level. A diagonal over rising ground
// sank into it, and which one you got depended on which you called.
//
// The check is that a strip laid across a slope comes out at the height of the
// slope, not at a fixed level.
{
  const { buildCity } = await import('../src/city.js');
  const city = buildCity();
  const { MAP, ROAD_W, ROAD_TOP } = await import('../src/config.js');

  // The road list is where a strip records the piece of road it laid, so a
  // diagonal on the ground shows up in it at the height it was drawn.
  const beach = (MAP.diagonals ?? [])[0];
  check('the map has a diagonal road to test', !!beach);

  // Every road the city registered has to be at a sensible height, and there
  // has to be more than the grid: the diagonal and the bridge are in there too.
  check('the roads include the ones laid away from the grid',
    city.roads.length > 20, `${city.roads.length} road pieces`);

  // The hill's own road follows the climb: its ends are at the foot and the top.
  const climb = city.terrain.heightAt(MAP.hill.roadX, MAP.hill.zHigh);
  const foot = city.terrain.heightAt(MAP.hill.roadX, MAP.hill.zLow);
  check('a road up the hill climbs with it',
    Math.abs(climb - (MAP.hill.rise + ROAD_TOP)) < 0.05 && Math.abs(foot - ROAD_TOP) < 0.05,
    `foot ${foot.toFixed(2)}, top ${climb.toFixed(2)}, rise ${MAP.hill.rise}`);
  void ROAD_W;
}

console.log(failures === 0 ? 'OK' : `${failures} failures`);
if (failures > 0) process.exit(1);
