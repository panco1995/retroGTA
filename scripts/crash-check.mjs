// Checks what two cars do when they meet.
//
// A crash used to be a comparison of the two speeds along the line between
// their centres: nothing moved them apart, so they overlapped for as long as the
// code took to react, and nothing turned them, so a car hit on a corner
// pirouetted on the spot. What is here is a collision: the depth of the overlap
// pushes them apart, and an impulse at the point they met gives each car its
// share of the momentum and a turn.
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
const { obbContact } = await import('../src/collision.js');
const { settleOnGround } = await import('../src/terrain.js');

const city = buildCity();
const dt = 1 / 60;
const RESTITUTION = 0.12;
const MEMORY = 1;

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

  // And they are not all the same, which is the point of writing them down.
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

// The collision, as game.js does it.
function makeCollider() {
  const recent = new Map();
  let clock = 0;
  const key = (a, b) => (a.id < b.id ? `${a.id}:${b.id}` : `${b.id}:${a.id}`);
  function collide(a, b) {
    const c = obbContact(
      a.x, a.z, a.heading, a.length / 2, a.width / 2,
      b.x, b.z, b.heading, b.length / 2, b.width / 2,
      { nx: 0, nz: 0, depth: 0 },
    );
    if (!c) { recent.delete(key(a, b)); return; }
    const { nx, nz, depth } = c;
    const shareA = b.mass / (a.mass + b.mass);
    const shareB = a.mass / (a.mass + b.mass);
    a.x -= nx * depth * shareA;
    a.z -= nz * depth * shareA;
    b.x += nx * depth * shareB;
    b.z += nz * depth * shareB;

    const at = recent.get(key(a, b));
    if (at !== undefined && clock - at < MEMORY) return;
    recent.set(key(a, b), clock);

    const contactX = (a.x + b.x) / 2;
    const contactZ = (a.z + b.z) / 2;
    const leverA = (contactX - a.x) * nz - (contactZ - a.z) * nx;
    const leverB = (contactX - b.x) * nz - (contactZ - b.z) * nx;

    const avx = Math.sin(a.heading) * a.speed;
    const avz = Math.cos(a.heading) * a.speed;
    const bvx = Math.sin(b.heading) * b.speed;
    const bvz = Math.cos(b.heading) * b.speed;
    const closing = (avx - bvx) * nx + (avz - bvz) * nz;
    if (closing <= 0) return;

    const spinA = leverA * leverA / Math.max(0.2, a.inertia);
    const spinB = leverB * leverB / Math.max(0.2, b.inertia);
    const j = ((1 + RESTITUTION) * closing) / (1 / a.mass + 1 / b.mass + spinA + spinB);

    a.speed += (Math.sin(a.heading) * -nx + Math.cos(a.heading) * -nz) * (j / a.mass);
    b.speed += (Math.sin(b.heading) * nx + Math.cos(b.heading) * nz) * (j / b.mass);
    a.knockSpin = (a.knockSpin || 0) + leverA * j / Math.max(0.2, a.inertia);
    b.knockSpin = (b.knockSpin || 0) - leverB * j / Math.max(0.2, b.inertia);
  }
  return {
    tick: () => { clock += dt; },
    collide,
  };
}

function crash(typeA, typeB, speed, sideOffset) {
  const { tick, collide } = makeCollider();
  const a = createVehicle({ type: typeA, color: 0x222222, x: 0, z: 8 });
  a.heading = Math.PI;
  const b = createVehicle({ type: typeB, color: 0x888888, x: sideOffset, z: 0 });
  b.heading = 0;
  for (const v of [a, b]) { settleOnGround(city.terrain, v, 0); v.sync(); }
  a.speed = speed;
  let deepest = 0;
  for (let f = 0; f < 200; f += 1) {
    tick();
    a.z += Math.cos(a.heading) * a.speed * dt;
    a.heading += (a.knockSpin || 0) * dt;
    b.z += Math.cos(b.heading) * b.speed * dt;
    b.heading += (b.knockSpin || 0) * dt;
    const damp = Math.exp(-2.6 * dt);
    a.knockSpin = (a.knockSpin || 0) * damp;
    b.knockSpin = (b.knockSpin || 0) * damp;
    collide(a, b);
    const after = obbContact(
      a.x, a.z, a.heading, a.length / 2, a.width / 2,
      b.x, b.z, b.heading, b.length / 2, b.width / 2, null,
    );
    if (after) deepest = Math.max(deepest, after.depth);
  }
  const deg = (r) => (r * 180) / Math.PI;
  return {
    a, b, deepest,
    turnedA: Math.abs(deg(a.heading - Math.PI)),
    turnedB: Math.abs(deg(b.heading)),
  };
}

// --- two equal cars, head on ---------------------------------------------
{
  const r = crash('sedan', 'sedan', 14, 0);
  check('two cars that hit square on do not end up inside each other',
    r.deepest < 0.02, `${r.deepest.toFixed(3)} m at the deepest`);
  check('a head-on hit turns neither car',
    r.turnedA < 2 && r.turnedB < 2,
    `${r.turnedA.toFixed(1)} and ${r.turnedB.toFixed(1)} deg`);
  // Equal cars meeting square on share the closing speed, losing what the
  // restitution takes.
  check('a head-on hit sends both cars apart',
    r.a.speed < 14 * 0.6 && r.b.speed < -14 * 0.4,
    `a at ${r.a.speed.toFixed(2)}, b at ${r.b.speed.toFixed(2)}`);
}

// --- hit off centre: the car that was hit turns ---------------------------
{
  const r = crash('sedan', 'sedan', 14, 0.55);
  check('a hit off centre turns the car that was hit',
    r.turnedB > 15, `${r.turnedB.toFixed(1)} deg`);
  check('a hit off centre turns the car that hit it',
    r.turnedA > 15, `${r.turnedA.toFixed(1)} deg`);
  // Not a pirouette. A car spun by more than a full turn on one hit was the
  // shape of the old hand-written spin rate.
  check('a hit off centre does not spin either car right round',
    r.turnedA < 180 && r.turnedB < 180,
    `${r.turnedA.toFixed(0)} and ${r.turnedB.toFixed(0)} deg`);
  check('two cars that meet off centre do not end up inside each other',
    r.deepest < 0.02, `${r.deepest.toFixed(3)} m`);
}

// --- weight tells ------------------------------------------------------
{
  const r = crash('bus', 'hatchback', 12, 0);
  const bus = r.a;
  const car = r.b;
  check('a bus barely slows when it hits a hatchback',
    bus.speed > 12 * 0.7, `bus at ${bus.speed.toFixed(2)} from 12`);
  // They are sent apart, so the two speeds have opposite signs: what matters is
  // how fast each ends up going.
  check('a hatchback hit by a bus is thrown faster than the bus is slowed',
    Math.abs(car.speed) > 12 - bus.speed,
    `hatchback thrown at ${Math.abs(car.speed).toFixed(2)} m/s, `
    + `the bus lost ${(12 - bus.speed).toFixed(2)} m/s`);
}
{
  const r = crash('hatchback', 'bus', 15, 0);
  check('a hatchback that runs into a bus is stopped by it',
    Math.abs(r.a.speed) < 3, `hatchback at ${r.a.speed.toFixed(2)} from 15`);
  check('a bus is barely moved by a hatchback hitting it',
    Math.abs(r.b.speed) < 3, `bus at ${r.b.speed.toFixed(2)}`);
}

console.log(failures === 0 ? 'OK' : `${failures} failures`);
if (failures > 0) process.exit(1);
