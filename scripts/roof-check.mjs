// Checks that a car is something to stand on, in stages.
//
// A car is not one flat wall: its bonnet is about a metre up, its roof half a
// metre above that. What a person can get onto is decided by the height of each
// of those against a jump's own reach, so a jump from the street lands on a
// bonnet and a jump from the bonnet lands on the roof.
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

const { createVehicle, VEHICLE_TYPES } = await import('../src/vehicle.js');
const { buildCity } = await import('../src/city.js');
const { moveCircle } = await import('../src/collision.js');
const { placePerson } = await import('../src/footing.js');
const { settleOnGround } = await import('../src/terrain.js');

const city = buildCity();
const dt = 1 / 60;
const JUMP_SPEED = 7.4;
const JUMP_REACH = (JUMP_SPEED * JUMP_SPEED) / (2 * 24);
const BODY_SPAN = 1.8;
const WALK = 3.35;

let failures = 0;
function check(label, ok, detail = '') {
  if (!ok) failures += 1;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${detail ? ` ${detail}` : ''}`);
}

// A parked car, and the game's ground and span rules on top of it.
function rig(type) {
  const car = createVehicle({ type, color: 0x888888, x: 0, z: 0 });
  car.heading = 0;
  settleOnGround(city.terrain, car, 0);
  car.sync();
  const collider = car.collider();
  const groundUnder = (x, z) => {
    let best = city.terrain.heightAt(x, z);
    const deck = car.deckAt(x, z);
    if (deck !== null && deck !== undefined && deck > best) best = deck;
    return best;
  };
  const span = (p) => {
    const here = groundUnder(p.x, p.z);
    const reach = (p.takeoffY ?? here) + JUMP_REACH;
    const feet = Math.max(here, Math.min(p.y ?? here, reach));
    return { min: feet, max: feet + BODY_SPAN, reach, groundAt: groundUnder };
  };
  return { car, collider, groundUnder, span };
}

// Walk at the car from in front and jump once at a chosen distance from the
// nose. Report where the walker came down.
function hopOnto(type, jumpAt) {
  const { car, collider, groundUnder, span } = rig(type);
  const startZ = car.length / 2 + 6;
  const p = {
    x: 0,
    z: startZ,
    y: city.terrain.heightAt(0, startZ),
    vy: 0,
    airborne: false,
    radius: 0.38,
  };
  p.groundY = p.y;
  p.takeoffY = p.y;
  let jumped = false;
  let landed = null;
  for (let f = 0; f < 600; f += 1) {
    if (!jumped && p.z <= car.length / 2 + jumpAt) {
      p.airborne = true;
      p.vy = JUMP_SPEED;
      p.takeoffY = p.y;
      jumped = true;
    }
    const step = moveCircle(p.x, p.z, 0, -WALK * dt, p.radius, [collider], span(p));
    p.x = step.x;
    p.z = step.z;
    const wasAir = p.airborne;
    placePerson(p, groundUnder, dt);
    if (jumped && wasAir && !p.airborne && landed === null) landed = p.y;
    if (landed !== null) break;
  }
  return { y: landed ?? p.y, z: p.z, car };
}

// The car's own top on its own decks.
function deckAt(type, along) {
  const { car } = rig(type);
  return car.deckAt(0, along);
}

// --- a car's deck is a real height, not a wall of one height -----------------
{
  const roof = deckAt('sedan', 0);
  const bonnet = deckAt('sedan', 1.5);
  check('a car has a bonnet lower than its roof',
    bonnet !== null && roof !== null && roof > bonnet + 0.3,
    `bonnet ${Number(bonnet).toFixed(2)} m, roof ${Number(roof).toFixed(2)} m`);
  check('a car is something to stand on at all', roof !== null && roof > 1);

  // Off the car, no deck.
  const { car } = rig('sedan');
  check('nothing to stand on beside the car',
    car.deckAt(0, car.length) === null, `${car.deckAt(0, car.length)}`);
}

// --- a jump reaches the bonnet, and not the roof ----------------------------
{
  const bonnet = deckAt('sedan', 1.5);
  const roof = deckAt('sedan', 0);
  check('a jump from the street reaches a car bonnet',
    bonnet !== null && bonnet <= JUMP_REACH + 0.05,
    `bonnet ${Number(bonnet).toFixed(2)} m, a jump reaches ${JUMP_REACH.toFixed(2)} m`);
  check('a jump from the street does not reach the roof',
    roof !== null && roof > JUMP_REACH,
    `roof ${Number(roof).toFixed(2)} m, a jump reaches ${JUMP_REACH.toFixed(2)} m`);
}

// --- and the jump really lands on it --------------------------------------- 
{
  const r = hopOnto('sedan', 1.2);
  check('hopping at the nose puts a walker on the bonnet',
    r.y > 0.8 && r.y <= 1.2, `landed at ${r.y.toFixed(2)} m`);
  check('walking at a car without jumping does not get onto it',
    hopOnto('sedan', 0).y < 0.5, `landed at ${hopOnto('sedan', 0).y.toFixed(2)} m`);
}

// --- from the bonnet, a second jump reaches the roof -----------------------
{
  const { car, collider, groundUnder, span } = rig('sedan');
  const startZ = car.length / 2 + 6;
  const p = {
    x: 0, z: startZ, y: city.terrain.heightAt(0, startZ), vy: 0,
    airborne: false, radius: 0.38,
  };
  p.groundY = p.y;
  p.takeoffY = p.y;
  let phase = 1;
  for (let f = 0; f < 400; f += 1) {
    if (!p.airborne && phase === 1 && p.z <= car.length / 2 + 1.2) {
      p.airborne = true; p.vy = JUMP_SPEED; p.takeoffY = p.y;
    }
    const step = moveCircle(p.x, p.z, 0, -WALK * dt, p.radius, [collider], span(p));
    p.x = step.x; p.z = step.z;
    const wasAir = p.airborne;
    placePerson(p, groundUnder, dt);
    if (wasAir && !p.airborne && p.y > 0.8) { phase = 2; break; }
  }
  check('the first jump lands on the bonnet', phase === 2, `y ${p.y.toFixed(2)}`);

  let jumped2 = false;
  for (let f = 0; f < 400; f += 1) {
    if (!p.airborne && !jumped2 && p.z <= 1.05) {
      p.airborne = true; p.vy = JUMP_SPEED; p.takeoffY = p.y; jumped2 = true;
    }
    const step = moveCircle(p.x, p.z, 0, -WALK * dt, p.radius, [collider], span(p));
    p.x = step.x; p.z = step.z;
    placePerson(p, groundUnder, dt);
    if (jumped2 && !p.airborne) break;
  }
  const roof = deckAt('sedan', 0);
  check('a second jump from the bonnet reaches the roof',
    p.y >= roof - 0.1, `ended at ${p.y.toFixed(2)} m, the roof is ${Number(roof).toFixed(2)} m`);
}

// --- the tall ones are not climbable from the ground ----------------------
{
  for (const type of ['bus', 'truck', 'ambulance', 'firetruck']) {
    const { car } = rig(type);
    const lowest = Math.min(...car.decks.map((d) => d.y));
    check(`nothing on a ${type} is within a jump's reach`,
      lowest > JUMP_REACH, `the lowest is ${lowest.toFixed(2)} m`);
  }
}

// --- every car has somewhere to stand, with no gaps in it -----------------
{
  for (const type of VEHICLE_TYPES) {
    const { car } = rig(type);
    const decks = car.decks ?? [];
    if (decks.length === 0) {
      check(`${type} has something to stand on`, false, 'no decks');
      continue;
    }
    // Walk the length of the car and make sure every part of it answers.
    const step = 0.1;
    let holes = 0;
    for (let along = -car.length / 2 + 0.2; along <= car.length / 2 - 0.2; along += step) {
      if (car.deckAt(0, along) === null) holes += 1;
    }
    check(`a ${type} has a continuous surface to stand on`,
      holes === 0, `${holes} gaps along it`);
  }
}

console.log(failures === 0 ? 'OK' : `${failures} failures`);
if (failures > 0) process.exit(1);
