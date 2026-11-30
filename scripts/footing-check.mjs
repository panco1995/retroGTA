// Checks how a body follows the ground: the rule that replaced "put it on the
// ground every frame".
//
// The two failures this is written against are the ones it is easy to bring
// back. A person who is placed on the ground wherever the ground is teleports
// down a bank; a car that is glued to the ground until the grade changes
// sharply enough pitches its nose down in one frame at the edge of a hill and
// then sits in the dirt at the bottom instead of flying.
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

const { createGround } = await import('../src/ground.js');
const { createTerrain, settleOnGround } = await import('../src/terrain.js');
const { placePerson } = await import('../src/footing.js');
const { createVehicle } = await import('../src/vehicle.js');
const { GRAVITY } = await import('../src/physics.js');

const dt = 1 / 60;

let failures = 0;
function check(label, ok, detail = '') {
  if (!ok) failures += 1;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${detail ? ` ${detail}` : ''}`);
}

function terrainOver(base) {
  return createTerrain({ ground: createGround({ base }) });
}

// A person stepped off a two-metre bank falls to the bottom of it, and is in the
// air for as long as the fall takes. The height the old code was placed at
// changed by the height of the bank in one frame, which is the teleport.
{
  const ground = terrainOver((x, z) => (z < 0 ? 2 : 0)).heightAt;
  const p = { x: 0, z: -0.4 };
  placePerson(p, ground, 0);
  let air = 0;
  let biggestDrop = 0;
  let prev = p.y;
  for (let i = 0; i < 120; i += 1) {
    p.z += 3.35 * dt;
    placePerson(p, ground, dt);
    biggestDrop = Math.max(biggestDrop, prev - p.y);
    prev = p.y;
    if (p.airborne) air += 1;
    else if (air > 0) break;
  }
  // Free fall over two metres at the game's gravity.
  const want = Math.sqrt((2 * 2) / GRAVITY) * 60;
  check('a person stepped off a bank is in the air while they fall',
    air > want * 0.7, `${air} frames, free fall is ${want.toFixed(0)}`);
  check('a person is never put down a bank in one frame',
    biggestDrop < 0.4, `biggest one-frame drop ${biggestDrop.toFixed(2)} m`);
  check('a person who fell off a bank ends up at the bottom of it',
    Math.abs(p.y - 0) < 0.01, `y ${p.y.toFixed(3)}`);
}

// A jump is a vertical speed, not a height above the ground: it goes up, comes
// down, and obeys gravity on the way.
{
  const ground = terrainOver(() => 0).heightAt;
  const p = { x: 0, z: 0, vy: 7.4, airborne: true };
  placePerson(p, ground, 0);
  p.vy = 7.4;
  p.airborne = true;
  let peak = 0;
  let air = 0;
  for (let i = 0; i < 200; i += 1) {
    placePerson(p, ground, dt);
    peak = Math.max(peak, p.y);
    if (p.airborne) air += 1;
    else break;
  }
  const want = (7.4 * 7.4) / (2 * GRAVITY);
  check('a jump goes as high as its speed and gravity say',
    Math.abs(peak - want) < want * 0.15, `${peak.toFixed(2)} m against ${want.toFixed(2)}`);
  check('a jump lands again at the same height', Math.abs(p.y) < 0.01);
}

// A jump off the top of a bank lands at the bottom of it, not on top of the
// ground under the jump.
{
  const ground = terrainOver((x, z) => (z < 0 ? 2 : 0)).heightAt;
  const p = { x: 0, z: -0.5 };
  placePerson(p, ground, 0);
  p.vy = 7.4;
  p.airborne = true;
  let landed = false;
  for (let i = 0; i < 300; i += 1) {
    p.z += 4 * dt;
    placePerson(p, ground, dt);
    if (!p.airborne && p.z > 0) {
      landed = true;
      break;
    }
  }
  check('a jump off a bank lands at the bottom of it',
    landed && Math.abs(p.y) < 0.01, `y ${p.y.toFixed(3)} at z ${p.z.toFixed(2)}`);
}

// Walking down a slope is not a series of falls, and walking up one is not a
// series of throwings.
for (const [name, base] of [
  ['down', (x, z) => -z * 0.25],
  ['up', (x, z) => z * 0.25],
]) {
  const ground = terrainOver(base).heightAt;
  const p = { x: 0, z: 0 };
  placePerson(p, ground, 0);
  let air = 0;
  let gap = 0;
  for (let i = 0; i < 300; i += 1) {
    p.z += 3.35 * dt;
    placePerson(p, ground, dt);
    if (p.airborne) air += 1;
    gap = Math.max(gap, Math.abs(p.y - ground(p.x, p.z)));
  }
  check(`walking ${name} a slope keeps both feet on it`, air === 0,
    `${air} frames in the air, biggest gap ${gap.toFixed(3)} m`);
}

// A car going down a steady slope stays on it at any speed: a slope is not a
// crest, however fast it is crossed.
for (const speed of [4, 12, 20]) {
  const terrain = terrainOver((x, z) => (z < 40 ? -z * 0.25 : -10));
  const car = createVehicle({ type: 'sedan', color: 0x888888, x: 0, z: 0 });
  car.heading = 0;
  settleOnGround(terrain, car, 0);
  let air = 0;
  let pitchStep = 0;
  let prev = car.pitch;
  for (let i = 0; i < 150; i += 1) {
    car.z += speed * dt;
    settleOnGround(terrain, car, dt);
    if (car.airborne) air += 1;
    pitchStep = Math.max(pitchStep, Math.abs(car.pitch - prev) * 180 / Math.PI);
    prev = car.pitch;
  }
  check(`a car at ${speed} m/s stays on a slope`,
    air === 0 && pitchStep < 4, `${air} frames in the air, ${pitchStep.toFixed(1)} deg per frame`);
}

// A car driven off the edge of a plateau flies, and is in the air for the whole
// of the drop rather than being stepped down it.
{
  const ground = (x, z) => (x < 0 ? 5 : 0);
  const terrain = terrainOver(ground);
  const car = createVehicle({ type: 'sedan', color: 0x888888, x: -6, z: 0 });
  car.heading = Math.PI / 2;
  car.speed = 14;
  settleOnGround(terrain, car, 0);
  let air = 0;
  let pitchStep = 0;
  let prev = car.pitch;
  let maxPitch = 0;
  for (let i = 0; i < 60; i += 1) {
    car.x += 14 * dt;
    settleOnGround(terrain, car, dt);
    if (car.airborne) air += 1;
    pitchStep = Math.max(pitchStep, Math.abs(car.pitch - prev) * 180 / Math.PI);
    maxPitch = Math.max(maxPitch, Math.abs(car.pitch) * 180 / Math.PI);
    prev = car.pitch;
  }
  // Five metres at the game's gravity is a little under a second. The car's
  // middle leaves the edge a little after its nose does, so it is a little
  // shorter than a point dropped from the edge.
  check('a car driven off the edge of a plateau is in the air',
    air > 30, `${air} frames (${(air / 60).toFixed(2)} s)`);
  check('a car in the air does not snap its nose down in one frame',
    pitchStep < 4, `${pitchStep.toFixed(1)} deg in the worst frame`);
  check('a car in the air does nose over to follow its fall',
    maxPitch > 5, `${maxPitch.toFixed(1)} deg at the most`);
  // A car thrown off a hill keeps the nose it left with and drops it slowly.
  // Reading the air pitch from the ground under it made it follow the slope of
  // the cliff it had just left, and forty degrees of nose-down is not a car
  // flying, it is a car that has already crashed.
  check('a car in the air does not pitch over to lie along the hill',
    maxPitch < 35, `${maxPitch.toFixed(1)} deg at the most`);
}

// A car flying off the hill does not go through the hill. Its bumper is the
// lowest part of it, and a car that is pitched is a car whose nose or tail is
// below the height it is placed at.
{
  const { buildCity } = await import('../src/city.js');
  const city = buildCity();
  const ground = city.terrain.heightAt;
  const BODY_BOTTOM = 0.34;
  const REACH = 2.3;

  // How deep the lowest corner of the body is under the ground beneath it.
  function deepest(car) {
    const fx = Math.sin(car.heading);
    const fz = Math.cos(car.heading);
    const rx = Math.cos(car.heading);
    const rz = -Math.sin(car.heading);
    let worst = 0;
    for (const af of [REACH, -REACH]) {
      for (const ac of [0.85, -0.85]) {
        const cx = car.x + fx * af + rx * ac;
        const cz = car.z + fz * af + rz * ac;
        const cy = car.y + BODY_BOTTOM - Math.sin(car.pitch) * af - Math.sin(car.groundRoll ?? 0) * ac;
        worst = Math.max(worst, ground(cx, cz) - cy);
      }
    }
    return worst;
  }

  // The fast case: a car driven off the side of the plateau at speed, which is
  // the one that had it buried a metre deep in the cliff it was leaving.
  for (const [heading, name] of [
    [-Math.PI / 2, 'west'], [(-3 * Math.PI) / 4, 'south-west'],
    [-Math.PI / 4, 'north-west'], [Math.PI / 2, 'east'],
  ]) {
    const car = createVehicle({ type: 'sedan', color: 0x888888, x: -112, z: -48 });
    car.heading = heading;
    settleOnGround(city.terrain, car, 0);
    let worst = 0;
    for (let i = 0; i < 130; i += 1) {
      car.x += Math.sin(heading) * 14 * dt;
      car.z += Math.cos(heading) * 14 * dt;
      settleOnGround(city.terrain, car, dt);
      worst = Math.max(worst, deepest(car));
    }
    check(`a car thrown off the ${name} side does not go through the hill`,
      worst < 0.15, `${worst.toFixed(2)} m at the deepest`);
  }

  // And the height it falls through is continuous: no frame may move the body
  // more than it could have fallen. A car put down where its nose touched
  // instead of falling onto it dropped the last half metre in one frame, and the
  // camera went down with it - which is the drift seen on the way off a hill.
  {
    const heading = -Math.PI / 2;
    const car = createVehicle({ type: 'sedan', color: 0x888888, x: -112, z: -48 });
    car.heading = heading;
    settleOnGround(city.terrain, car, 0);
    // More than free fall from rest could cover in a step, with room for the
    // speed the car already had.
    const most = 16 * dt + 0.02;
    let jump = 0;
    let at = -1;
    let prev = car.y;
    for (let i = 0; i < 160; i += 1) {
      car.x += Math.sin(heading) * 14 * dt;
      car.z += Math.cos(heading) * 14 * dt;
      settleOnGround(city.terrain, car, dt);
      const d = Math.abs(car.y - prev);
      if (d > jump) { jump = d; at = i; }
      prev = car.y;
    }
    check('a car flying off the hill falls without jumping', jump <= most,
      `${jump.toFixed(2)} m in the worst frame at ${at}, a step allows ${most.toFixed(2)}`);
  }
}

// Over the crest of a hill: the car leaves the ground going up, and a faster car
// is thrown further. This is the case the grade threshold used to decide, and it
// has to keep working without one.
{
  const hill = (x, z) => {
    if (z >= 0) return 0;
    if (z > -10) return -z * 0.4;
    if (z > -20) return 4 + (z + 10) * 0.4;
    return 0;
  };
  const terrain = terrainOver(hill);
  function over(speed) {
    const car = createVehicle({ type: 'sedan', color: 0x888888, x: 0, z: 6 });
    car.heading = Math.PI;
    settleOnGround(terrain, car, 0);
    let air = 0;
    let takeoff = 0;
    for (let i = 0; i < 240; i += 1) {
      car.z -= speed * dt;
      const before = car.airborne;
      settleOnGround(terrain, car, dt);
      if (!before && car.airborne) takeoff = car.vy;
      if (car.airborne) air += 1;
    }
    return { air, takeoff };
  }
  const slow = over(6);
  const fast = over(20);
  check('a car over a crest leaves the ground', fast.air > 30, `${(fast.air / 60).toFixed(2)} s`);
  check('a faster car is thrown further over a crest', fast.air > slow.air * 2,
    `${(fast.air / 60).toFixed(2)} s against ${(slow.air / 60).toFixed(2)} s`);
  check('a car leaves a crest with the climb it had in it', fast.takeoff > 2,
    `${fast.takeoff.toFixed(1)} m/s up`);
}

// On flat ground a car that is not being driven does not drift, hover or fall.
{
  const terrain = terrainOver(() => 2);
  const car = createVehicle({ type: 'sedan', color: 0x888888, x: 0, z: 0 });
  settleOnGround(terrain, car, 0);
  let worst = 0;
  for (let i = 0; i < 300; i += 1) {
    settleOnGround(terrain, car, dt);
    worst = Math.max(worst, Math.abs(car.y - 2));
  }
  check('a car parked on flat ground stays on it',
    worst < 1e-6 && !car.airborne, `worst ${worst.toExponential(1)} m`);
}

// The lip of the hill is solid from the street below up to the ground on top,
// so a car at the foot of the cliff is stopped by it; but a car standing on the
// hill above drives off it. The two are told apart by the ground under the car,
// not by the car's own height, because on a slope the ground under a car can be
// anywhere between the foot and the top of the piece of edge.
//
// This is the case that was wrong: the edge of the hill read as a wall to a car
// standing on it, and the car stopped dead before it could drive off.
{
  const { buildCity } = await import('../src/city.js');
  const { vehicleBlockedBy } = await import('../src/collision.js');
  const city = buildCity();
  const ground = city.terrain.heightAt;
  const CAR_SPAN = 3.2;

  // The game's own test of what is in a car's way.
  function blocker(vehicle, x, z) {
    const here = ground(x, z);
    const low = vehicle.y ?? here;
    return vehicleBlockedBy(
      x, z, vehicle.heading, vehicle.length, vehicle.width, city.colliders, null,
      { min: low, max: low + CAR_SPAN, ground: here, over: !!vehicle.airborne },
    );
  }

  // How far a car gets when driven outward from a spot on the hill: it has to
  // be able to leave the hill, and it has to end up below the ground it started
  // on rather than stopping at the top of the drop.
  function driveOff(x0, z0, heading, speed = 13, frames = 120) {
    const car = createVehicle({ type: 'sedan', color: 0x888888, x: x0, z: z0 });
    car.heading = heading;
    settleOnGround(city.terrain, car, 0);
    const startY = car.y;
    for (let i = 0; i < frames; i += 1) {
      const nx = car.x + Math.sin(heading) * speed * dt;
      const nz = car.z + Math.cos(heading) * speed * dt;
      if (!blocker(car, nx, car.z)) car.x = nx;
      if (!blocker(car, car.x, nz)) car.z = nz;
      car.collider();
      settleOnGround(city.terrain, car, dt);
    }
    return { car, startY, moved: Math.hypot(car.x - x0, car.z - z0) };
  }

  const directions = [
    [0, 'south'], [Math.PI / 2, 'east'], [-Math.PI / 2, 'west'], [Math.PI, 'north'],
    [Math.PI / 4, 'south-east'], [-Math.PI / 4, 'south-west'],
    [(3 * Math.PI) / 4, 'north-east'], [(-3 * Math.PI) / 4, 'north-west'],
  ];
  for (const [heading, name] of directions) {
    const r = driveOff(-110, -48, heading);
    check(`a car on the hill can drive off the ${name} edge`,
      r.moved > 12 && r.car.y < r.startY - 0.5,
      `moved ${r.moved.toFixed(1)} m, from ${r.startY.toFixed(1)} m down to ${r.car.y.toFixed(2)} m`);
  }

  // And from the street below, the face of the hill is still a wall: a car
  // driven at it must not end up standing on the hill.
  for (const [z, name] of [[-30, 'the climb'], [-60, 'the far slope']]) {
    const r = driveOff(-134, z, Math.PI / 2, 9, 150);
    const gh = ground(r.car.x, r.car.z);
    check(`the face of the hill stops a car on the street at ${name}`,
      Math.abs(gh - r.car.y) < 0.35,
      `ended at ${r.car.x.toFixed(1)}, ${r.car.z.toFixed(1)}: y ${r.car.y.toFixed(2)} on ground ${gh.toFixed(2)}`);
  }
}

console.log(failures === 0 ? 'OK' : `${failures} failures`);
if (failures > 0) process.exit(1);
