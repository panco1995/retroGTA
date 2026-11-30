// Checks what two cars do when they meet.
//
// A crash used to be a comparison of the two speeds along the line between
// their centres: nothing moved them apart, so they overlapped for as long as
// the code took to react, and nothing turned them, so a car hit on a corner
// pirouetted on the spot.
//
// The collision itself is `src/crash.js`, which the game runs as well, so what
// is tested here is what the game does.
//
// Run with: npm run check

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

const { createVehicle, VEHICLE_TYPES, vehicleProperties } = await import('../src/vehicle.js');
const { buildCity } = await import('../src/city.js');
const { collideCars, contactMemory, contactBetween } = await import('../src/crash.js');
const { vehicleBlockedBy, obbHitsObb } = await import('../src/collision.js');
const { settleOnGround } = await import('../src/terrain.js');

const city = buildCity();
const dt = 1 / 60;

let failures = 0;
function check(label, ok, detail = '') {
  if (!ok) failures += 1;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${detail ? ` ${detail}` : ''}`);
}

// --- every car says what it weighs and how it drives ----------------------
{
  const missing = [];
  for (const type of VEHICLE_TYPES) {
    const v = createVehicle({ type, color: 0x888888, x: 0, z: 0 });
    for (const key of ['mass', 'accel', 'maxSpeed', 'reverse', 'brake', 'turn', 'inertia']) {
      if (typeof v[key] !== 'number' || !Number.isFinite(v[key])) missing.push(`${type}.${key}`);
    }
  }
  check('every car has a mass, an engine, a top speed and an inertia of its own',
    missing.length === 0, missing.join(', '));

  const speeds = new Set(VEHICLE_TYPES.map((t) => vehicleProperties(t).maxSpeed));
  const accels = new Set(VEHICLE_TYPES.map((t) => vehicleProperties(t).accel));
  const masses = new Set(VEHICLE_TYPES.map((t) => vehicleProperties(t).mass));
  check('cars do not all drive the same', speeds.size > 3 && accels.size > 3,
    `${speeds.size} top speeds, ${accels.size} accelerations`);
  check('cars do not all weigh the same', masses.size > 3, `${masses.size} masses`);

  const bus = vehicleProperties('bus');
  const sports = vehicleProperties('sports');
  check('a bus is much heavier than a sports car', bus.mass > sports.mass * 5,
    `${bus.mass} t against ${sports.mass} t`);
  check('a sports car accelerates much harder than a bus', sports.accel > bus.accel * 2,
    `${sports.accel} against ${bus.accel} m/s2`);
  check('a sports car goes faster than a bus', sports.maxSpeed > bus.maxSpeed,
    `${sports.maxSpeed} against ${bus.maxSpeed} m/s`);
}

// One crash, run through the game's own collision.
//
// `bHeading` is which way the car that gets hit is pointing. Zero means it is
// pointing away from the striker - the usual rear-end shunt. A quarter turn
// means it is broadside, lying across the road, so the striker hits it in the
// flank: that is where the front door and the back door become different places.
function crash(typeA, typeB, speed, offsetX = 0, bHeading = 0, frames = 200) {
  const state = contactMemory();
  const a = createVehicle({ type: typeA, color: 0x222222, x: 0, z: 8 });
  a.heading = Math.PI;
  const b = createVehicle({ type: typeB, color: 0x888888, x: offsetX, z: 0 });
  b.heading = bHeading;
  for (const v of [a, b]) {
    settleOnGround(city.terrain, v, 0);
    v.sync();
    v.knockVX = 0;
    v.knockVZ = 0;
    v.knockSpin = 0;
  }
  a.speed = speed;

  let deepest = 0;
  let impulses = 0;
  let peakB = 0;
  for (let f = 0; f < frames; f += 1) {
    state.time += dt;
    // The striker is being driven: it goes where its nose points.
    a.x += Math.sin(a.heading) * a.speed * dt;
    a.z += Math.cos(a.heading) * a.speed * dt;
    a.heading += (a.knockSpin || 0) * dt;
    // The car that was hit is not: it slides on its tyres.
    b.x += b.knockVX * dt;
    b.z += b.knockVZ * dt;
    b.heading += (b.knockSpin || 0) * dt;

    const hit = collideCars(state, a, true, b, false);
    if (hit && hit.impulse > 0) impulses += 1;

    const damp = Math.exp(-2.6 * dt);
    a.knockSpin = (a.knockSpin || 0) * damp;
    b.knockSpin = (b.knockSpin || 0) * damp;
    peakB = Math.max(peakB, Math.hypot(b.knockVX, b.knockVZ));
    const rub = Math.exp(-(0.9 + b.mass * 0.05) * dt);
    b.knockVX *= rub;
    b.knockVZ *= rub;

    if (contactBetween(a, b)) {
      // How deep they still are once the collision has pushed them apart.
      const c = contactBetween(a, b);
      deepest = Math.max(deepest, c.depth);
    }
  }

  const deg = (r) => (r * 180) / Math.PI;
  return {
    a, b, deepest, impulses,
    turnedA: deg(a.heading - Math.PI),
    turnedB: deg(b.heading - bHeading),
    speedA: Math.abs(a.speed),
    speedB: peakB,
  };
}

// --- two equal cars, head on ---------------------------------------------
{
  const r = crash('sedan', 'sedan', 14);
  check('two cars that hit square on do not end up inside each other',
    r.deepest < 0.02, `${r.deepest.toFixed(3)} m at the deepest`);
  check('a head-on hit turns neither car',
    Math.abs(r.turnedA) < 2 && Math.abs(r.turnedB) < 2,
    `${r.turnedA.toFixed(1)} and ${r.turnedB.toFixed(1)} deg`);
  check('a head-on hit slows the car that hit and sends the other away',
    r.speedA < 14 * 0.75 && r.speedB > 3,
    `striker ${r.speedA.toFixed(2)} from 14, hit car ${r.speedB.toFixed(2)} m/s`);
  check('a head-on crash exchanges one impulse, not one a frame',
    r.impulses <= 3, `${r.impulses} impulses`);
}

// --- hit off centre: both cars turn --------------------------------------
{
  const r = crash('sedan', 'sedan', 14, 0.55);
  check('a hit off centre turns the car that was hit',
    Math.abs(r.turnedB) > 15, `${r.turnedB.toFixed(1)} deg`);
  check('a hit off centre turns the car that hit it',
    Math.abs(r.turnedA) > 5, `${r.turnedA.toFixed(1)} deg`);
  check('a hit off centre does not spin either car right round',
    Math.abs(r.turnedA) < 180 && Math.abs(r.turnedB) < 180,
    `${r.turnedA.toFixed(0)} and ${r.turnedB.toFixed(0)} deg`);
  check('two cars that meet off centre do not end up inside each other',
    r.deepest < 0.02, `${r.deepest.toFixed(3)} m`);
}

// --- where on the car you hit it decides what happens --------------------
{
  const quarter = Math.PI / 2;

  // Square on the flank, in the middle: the push runs through the target's
  // centre, so it is shoved and not turned.
  const centre = crash('sedan', 'sedan', 14, 0, quarter);
  check('a hit square in the middle of a flank does not turn the car',
    Math.abs(centre.turnedB) < 3, `${centre.turnedB.toFixed(1)} deg`);
  check('a hit square in the middle of a flank still shoves it',
    centre.speedB > 1, `pushed to ${centre.speedB.toFixed(2)} m/s`);

  // On the front door and on the back door: the same push at opposite ends.
  const front = crash('sedan', 'sedan', 14, 1.2, quarter);
  const back = crash('sedan', 'sedan', 14, -1.2, quarter);
  check('a hit on one end of the flank turns the car',
    Math.abs(front.turnedB) > 15, `${front.turnedB.toFixed(1)} deg`);
  check('a hit on the other end turns it the other way',
    Math.abs(back.turnedB) > 15, `${back.turnedB.toFixed(1)} deg`);
  check('the two ends of the same car turn it opposite ways',
    Math.sign(front.turnedB) !== Math.sign(back.turnedB)
    && Math.abs(front.turnedB - back.turnedB) > 30,
    `${front.turnedB.toFixed(0)} deg against ${back.turnedB.toFixed(0)} deg`);

  // Two things turning about the same contact turn the same way about it, and
  // so the same way on the page: the car that hit and the car that was hit both
  // swing round the point they met at.
  check('both cars swing the same way round the point they met',
    Math.sign(front.turnedA) === Math.sign(front.turnedB),
    `striker ${front.turnedA.toFixed(0)} deg, hit car ${front.turnedB.toFixed(0)} deg`);

  // And a hit at the corner throws the car less far than one in the middle,
  // because some of the impulse goes into spinning it. That is the trade a
  // corner hit makes, and it is why being hit on the corner feels different
  // from being hit square on.
  const corner = crash('sedan', 'sedan', 14, 2.0, quarter);
  check('a hit at the corner turns the car and a hit on the door does too',
    Math.abs(corner.turnedB) > 30 && Math.abs(front.turnedB) > 30,
    `corner ${corner.turnedB.toFixed(0)} deg, door ${front.turnedB.toFixed(0)} deg`);
}

// --- where a car is hit is the difference between a shove and a spin ------
{
  const quarter = Math.PI / 2;
  const middle = crash('sedan', 'sedan', 14, 0, quarter);
  const door = crash('sedan', 'sedan', 14, 1.2, quarter);
  const corner = crash('sedan', 'sedan', 14, 2.0, quarter);
  // Struck in the middle it is shoved along and barely turned; struck at the
  // end it is set spinning and goes nowhere near as far.
  check('a hit in the middle shoves a car further than a hit at the corner',
    middle.speedB > corner.speedB * 1.3,
    `${middle.speedB.toFixed(1)} m/s in the middle against `
    + `${corner.speedB.toFixed(1)} m/s at the corner`);
  check('a hit at the corner spins a car and a hit in the middle does not',
    (Math.abs(corner.turnedB) > 40) && (Math.abs(middle.turnedB) < 3),
    `corner ${corner.turnedB.toFixed(0)} deg, middle ${middle.turnedB.toFixed(0)} deg`);
}

// --- weight tells ------------------------------------------------------
{
  const r = crash('bus', 'hatchback', 12);
  check('a bus barely slows when it hits a hatchback',
    r.speedA > 12 * 0.7, `bus at ${r.speedA.toFixed(2)} from 12`);
  check('a hatchback hit by a bus is thrown faster than the bus is slowed',
    r.speedB > 12 - r.speedA,
    `hatchback thrown at ${r.speedB.toFixed(2)} m/s, `
    + `the bus lost ${(12 - r.speedA).toFixed(2)} m/s`);
}
{
  const r = crash('hatchback', 'bus', 15);
  check('a hatchback that runs into a bus is stopped by it',
    r.speedA < 3, `hatchback at ${r.speedA.toFixed(2)} from 15`);
  check('a bus is barely moved by a hatchback hitting it',
    r.speedB < 3, `bus at ${r.speedB.toFixed(2)}`);
}

// --- a car in the way is met, not treated as a wall ----------------------
//
// The car's own move runs a wall test before it asks about cars. A wall stops a
// car where it is, and that is right for a wall; a car in the way stopped it
// too, and then the two never overlapped, so the collision never ran. Driving
// into another car simply stopped the hero dead against it, again and again,
// with the other car not moving at all: the shove that was supposed to happen
// never had anything to act on.
{
  const state = contactMemory();
  const hero = createVehicle({ type: 'sedan', color: 0x222222, x: 0, z: 10 });
  hero.heading = Math.PI;
  const other = createVehicle({ type: 'sedan', color: 0x888888, x: 0, z: 0 });
  other.heading = 0;
  for (const v of [hero, other]) {
    settleOnGround(city.terrain, v, 0);
    v.sync();
    v.knockVX = 0;
    v.knockVZ = 0;
    v.knockSpin = 0;
  }
  hero.speed = 14;
  const startZ = hero.z;

  for (let f = 0; f < 120; f += 1) {
    state.time += dt;
    hero.speed += hero.accel * dt;
    const nz = hero.z + Math.cos(hero.heading) * hero.speed * dt;
    // A car in the way is found first and driven into; only a wall stops the
    // car short of it.
    const ahead = obbHitsObb(
      hero.x, nz, hero.heading, hero.length / 2, hero.width / 2,
      other.x, other.z, other.heading, other.length / 2, other.width / 2,
    );
    if (ahead) {
      hero.z = nz;
    } else {
      const block = vehicleBlockedBy(
        hero.x, nz, hero.heading, hero.length, hero.width,
        { near: () => [other.collider()] }, null,
      );
      if (block) hero.speed *= -0.22;
      else hero.z = nz;
    }
    hero.heading += (hero.knockSpin || 0) * dt;
    other.x += other.knockVX * dt;
    other.z += other.knockVZ * dt;
    other.heading += (other.knockSpin || 0) * dt;
    hero.collider();
    other.collider();
    collideCars(state, hero, true, other, false);
    const damp = Math.exp(-2.6 * dt);
    hero.knockSpin = (hero.knockSpin || 0) * damp;
    other.knockSpin = (other.knockSpin || 0) * damp;
  }

  check('a car driven into another is shoved, not stopped dead by it',
    Math.abs(other.z) > 2,
    `the car that was hit ended up ${Math.abs(other.z).toFixed(1)} m away`);
  check('the car that hit it keeps going rather than bouncing off',
    hero.z < startZ - 2,
    `the hero ended at z ${hero.z.toFixed(1)} from ${startZ}, at ${hero.speed.toFixed(1)} m/s`);
}

console.log(failures === 0 ? 'OK' : `${failures} failures`);
if (failures > 0) process.exit(1);
