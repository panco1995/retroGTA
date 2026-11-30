// The shape of the land, and how it leans.
//
// The ground itself - how high it is and what it is made of - is the ground
// module's business: the land has a shape, and surfaces are laid on it, and
// the two together make the height a thing stands on. See ground.js.
//
// What is here is the lean: which way the ground tips at a point, worked out
// by sampling a little either side, so that a height that is a height field, a
// hand written hill or a mesh all answer the same. And how a car sits on it:
// from its four wheels rather than from one sample in the middle, because a
// car has four wheels that each touch the ground where they are.
//
// Everything is sampled at a fixed step rather than differentiated by hand:
// the step is the width of a wheel's worth of ground, which is the scale a
// vehicle actually leans over, and it smooths the seams where one piece of
// the map meets the next.

import { followGround } from './footing.js';

// How far the body dips for each metre per second it arrives at the ground
// with, and the most it can dip. A landing is felt in the springs, not in a
// bounce that lifts the car back into the air.
const LANDING_GIVE = 0.012;
const MAX_LANDING_DIP = 0.16;
// How far below the ground a car may fall before it is put back on it. This is
// a net, not a rule: the ground is read from the map and the map has an edge,
// so a car should never get here. A car falling for ever is worse than one
// landing somewhere unexpected.
const FALL_ESCAPE = 30;

// How long the body takes to settle onto the lean of the ground under it, in
// seconds. The springs are what this stands in for: a wheel running onto a
// steeper piece of ground pushes its corner up over a moment rather than in the
// frame the height changed, which is what stops a seam in the map from reading
// as the nose snapping down.
const LEAN_LAG = 0.09;
// How far a car with nothing under its wheels noses over, in radians, and how
// fast. A car in the air turns about its side axis slowly, and a nose-down car
// reads as hanging rather than falling; forty degrees is already more than a
// car has ever sat at on any road here, and past it the body is diving.
//
// This is what a thrown car does with its own pitch: it keeps the nose it left
// the ground with and drops it a little, rather than being levelled to the
// ground under it. A car in the air has no ground under it to be levelled to.
const AIR_NOSE_DROP = 0.55;
const AIR_PITCH_LIMIT = 0.7;
// How long a car that has come down on its nose takes to fall forward onto its
// wheels, in seconds, and how level it has to be for them to reach the ground.
const NOSE_SETTLE = 0.12;
const NOSE_SETTLED = 0.06;


// How far either side of a point the height is sampled to work out the lean,
// in metres. Roughly the half of a wheelbase, so the lean is the slope over
// the part of the ground the vehicle actually rests on, and small creases in
// the height do not show up as the car twitching.
const TAN_STEP = 1;
// Past this the ground is steeper than a road, and the wide step is reading
// across the edge of something rather than measuring the ground it stands on.
// The sample is taken again closer in, so a car on the flat beside a kerb
// stays flat instead of leaning over the edge it is next to. It is a gradient:
// 0.35 is about nineteen degrees, which is already steeper than any road here.
const STEEP = 0.35;
// The narrowest step that is still worth trusting, in metres. Below this the
// sample is measuring the height function's own noise.
const TAN_MIN = 0.15;

// What each kind of ground is like to drive on, and how high it sits above
// the land underneath it, lives with the ground itself: see ground.js.
//
// The terrain is the shape of the land and how it leans. The ground under it
// is what is laid on that shape - the roads, the pavements - so the height
// and the material both come from the ground, and all the terrain adds is the
// lean.

export function createTerrain({ ground }) {
  // How high the ground is at a point: the shape of the land, plus whatever
  // surface is laid on it.
  function heightAt(x, z) {
    return ground.heightAt(x, z);
  }

  // What the ground is made of at a point.
  function kindAt(x, z) {
    return ground.kindAt(x, z);
  }

  // Which way the ground leans, as a unit normal. A flat piece of ground is
  // straight up, which is the common case and the one worth being cheap.
  const normal = { x: 0, y: 1, z: 0 };
  function normalAt(x, z, out = normal) {
    // The wide step first: it is the ground a wheel spans, and it is what the
    // car should lean on.
    let e = TAN_STEP;
    let dx;
    let dz;
    let len;
    for (;;) {
      dx = heightAt(x + e, z) - heightAt(x - e, z);
      dz = heightAt(x, z + e) - heightAt(x, z - e);
      len = Math.hypot(dx, 2 * e, dz);
      // The gradient, which is the steepness as a fraction: 0 is flat and 1 is
      // a wall. Steeper than a road means the sample has caught the edge of
      // something, so it is taken again closer in.
      const rise = Math.hypot(dx, dz);
      if (rise / (2 * e) <= STEEP || e <= TAN_MIN) break;
      e *= 0.5;
    }
    if (dx === 0 && dz === 0) {
      out.x = 0;
      out.y = 1;
      out.z = 0;
      return out;
    }
    out.x = -dx / len;
    out.y = (2 * e) / len;
    out.z = -dz / len;
    return out;
  }

  // Height, lean and material, at once, so that a caller that needs all three
  // only samples the ground once each way.
  function surfaceAt(x, z, out = {}) {
    ground.surfaceAt(x, z, out);
    normalAt(x, z, normal);
    out.nx = normal.x;
    out.ny = normal.y;
    out.nz = normal.z;
    return out;
  }

  // How steep the ground is at a point, as the sine of the angle from the
  // vertical: 0 is flat and 1 is a cliff.
  function slopeAt(x, z) {
    normalAt(x, z, normal);
    return Math.sqrt(1 - normal.y * normal.y);
  }

  return { heightAt, normalAt, surfaceAt, kindAt, slopeAt, ground };
}

// The lean of a vehicle standing on the ground, as the two angles the mesh
// wants: `pitch` about its own side axis, and `roll` about its own forward
// axis. Both come from the ground normal, turned into the vehicle's frame, so
// the answer is right whichever way the vehicle is facing and whatever it is
// long.
//
// Doing it this way rather than by sampling one point ahead of the nose is
// what makes a slope work: a bus and a hatchback get the same lean over the
// same ground, a car on a slope across its path leans the way it should, and a
// slope that is barely a slope does not twitch, because the lean is read off
// the ground rather than differenced over a fixed distance.
export function leanOn(normal, heading, out = { pitch: 0, roll: 0 }) {
  // The ground normal in the vehicle's own frame. The vehicle faces down
  // (sin h, cos h) and its right is (cos h, -sin h).
  const fx = Math.sin(heading);
  const fz = Math.cos(heading);
  const rx = Math.cos(heading);
  const rz = -Math.sin(heading);
  const along = normal.x * fx + normal.z * fz;
  const across = normal.x * rx + normal.z * rz;
  // The normal tips away from the rising ground, so a slope that climbs ahead
  // gives a negative `along`: the nose goes up, which is a negative pitch, and
  // that is the sign the car mesh was already built around.
  out.pitch = Math.atan2(along, normal.y);
  out.roll = Math.atan2(across, normal.y);
  return out;
}

// How a car sits on the ground, worked out from its four wheels rather than
// from one sample in the middle.
//
// One sample in the middle and a normal is what a plank of wood on a slope
// does: it lies flat against the slope. A car does not, because it has four
// wheels that each touch the ground where they are, and a spring at each
// corner: going over a crest it rests on the middle of the ground and its
// wheels reach for the ends, and a wheel that runs up a kerb lifts that corner
// of the body alone.
//
// The wheels' heights fit a plane, and the plane gives the pitch and the roll.
// The springs give the body a little travel on top of that, so a wheel that is
// pressed further than the others pushes its corner up.
//
// Everything here is done in the car's own frame: the wheels are laid out along
// its nose and its side, so the fit does not care which way it is pointing.

// The four corners of the car, in its own frame: [forward, side]. The order is
// front-left, front-right, back-left, back-right, which is the order the wheels
// are built in.
const WHEEL_CORNERS = [
  [1, -1],
  [1, 1],
  [-1, -1],
  [-1, 1],
];

// How much of a wheel's push the body takes, in metres of travel per metre the
// wheel is pressed, and the most it can move. A car with a quarter of a metre of
// travel is a soft one; a bus has less.
function springTravel(vehicle) {
  return Math.min(0.22, Math.max(0.1, (vehicle.width ?? 1.8) * 0.07));
}

// How far below the other wheels a wheel's patch of ground may be and still
// count as a wheel the car is standing on, in metres. It has to be well past
// what a slope can do over a wheelbase and well short of what an edge does: a
// 45% hill over a 2.8 m wheelbase drops a wheel 1.3 m, and the edge of the hill
// drops one five. One and a half metres is over the back of a slope and under
// the bottom of a cliff.
const WHEEL_REACH = 1.5;

export function sitOnWheels(terrain, vehicle, out) {
  const fx = Math.sin(vehicle.heading);
  const fz = Math.cos(vehicle.heading);
  const rx = Math.cos(vehicle.heading);
  const rz = -Math.sin(vehicle.heading);

  const wheels = vehicle.wheels && vehicle.wheels.length === 4 ? vehicle.wheels : null;
  const halfL = (vehicle.length ?? 4.2) / 2;
  const halfW = (vehicle.width ?? 1.8) / 2;

  // The ground under each wheel, and where each wheel is. The wheel's own mount
  // point is the authority on where it is, because a bus and a hatchback do not
  // put their wheels in the same place.
  const heights = [];
  let frontH = 0;
  let backH = 0;
  let leftH = 0;
  let rightH = 0;
  let trackSum = 0;
  let baseSum = 0;
  for (let i = 0; i < 4; i += 1) {
    const [along, across] = WHEEL_CORNERS[i];
    const at = wheels ? wheels[i].at : null;
    const localF = at ? at.z : along * halfL;
    const localR = at ? at.x : across * halfW;
    const wx = vehicle.x + fx * localF + rx * localR;
    const wz = vehicle.z + fz * localF + rz * localR;
    const h = terrain.heightAt(wx, wz);
    heights.push(h);
    if (along > 0) frontH += h;
    else backH += h;
    if (across < 0) leftH += h;
    else rightH += h;
    trackSum += Math.abs(localR);
    baseSum += Math.abs(localF);
  }
  frontH /= 2;
  backH /= 2;
  leftH /= 2;
  rightH /= 2;
  // The real wheelbase and track, from where the wheels actually are.
  const wheelBase = baseSum / 2;
  const track = trackSum / 2;

  // The body sits at the average of what is under its wheels. The pitch and the
  // roll then tip it so that each corner follows its own patch of ground; using
  // the highest wheel instead would lift the whole car by the drop across it,
  // which on a hill is more than a metre.
  //
  // The height is the ground's, not the ground plus a sag: the car's own model
  // already has the wheels under it, at `wheelY` above its origin, so the
  // origin belongs on the ground. The springs show as the wheels moving up
  // into their arches, not as the whole body sinking.
  const average = heights.reduce((a, b) => a + b, 0) / 4;
  const travel = springTravel(vehicle);
  out.y = average;

  // Which wheels are really carrying the car.
  //
  // Over the edge of a hill the four wheels are not on one piece of ground: the
  // pair still on the hill is metres above the pair beyond it, and those two
  // heights are the ground at the bottom of the drop, not ground any wheel is
  // resting on. A plane fitted through all four is a plane through the cliff
  // face, and a car that took it on drove off an edge already pitched over by
  // forty degrees - which is the nose that then went through the bank.
  //
  // A wheel is dropped from the fit when it is a long way below the others. The
  // long way is what separates a cliff from a kerb: a kerb is a wheel pressed
  // into its spring, and it does lift that corner.
  const carried = [];
  for (let i = 0; i < 4; i += 1) {
    const others = heights.filter((_, j) => j !== i);
    const rest = others.reduce((a, b) => a + b, 0) / others.length;
    carried.push(heights[i] >= rest - WHEEL_REACH);
  }
  const onGround = carried.filter(Boolean).length;

  // The lean, fitted through one patch of ground per side that has a wheel on
  // it. With a wheel hanging over an edge, that side follows the wheel that is
  // still down.
  //
  // `side` picks the front pair or the back pair, and the pair of each half;
  // the height of a side is the average of the wheels on it that are down, or
  // the one that is down if only one is.
  function sideHeight(pairs, fallbacks) {
    const down = pairs
      .filter(([i, j]) => carried[i] || carried[j])
      .map(([i, j]) => {
        if (carried[i] && carried[j]) return (heights[i] + heights[j]) / 2;
        return carried[i] ? heights[i] : heights[j];
      });
    if (down.length === 0) return fallbacks;
    return down.length === 1 ? [down[0], down[0]] : [down[0], down[1]];
  }

  const [front, back] = sideHeight([[0, 1], [2, 3]], [frontH, backH]);
  const [left, right] = sideHeight([[0, 2], [1, 3]], [leftH, rightH]);
  const alongRise = front - back;
  const acrossRise = right - left;
  // A rise at the front means the nose is up, which is a negative pitch in the
  // car's own frame, the same convention the rest of the game uses.
  out.pitch = -Math.atan2(alongRise, wheelBase);
  out.roll = Math.atan2(acrossRise, track);

  // With fewer than three wheels on ground there is no plane to fit, and the
  // caller keeps the lean it had rather than inventing one from the cliff.
  out.fitted = onGround >= 3;

  // Each wheel's spring: how far it is pressed up into the body, given where
  // the body ended up. A wheel over higher ground is pressed further.
  if (wheels) {
    for (let i = 0; i < 4; i += 1) {
      const at = wheels[i].at;
      const restBottom = out.y + at.y - wheels[i].radius;
      const press = heights[i] - restBottom;
      wheels[i].travel = Math.max(0, Math.min(travel, press));
      wheels[i].grounded = press > -travel * 1.5;
    }
  }
  return out;
}
//
// The height is not taken straight from the ground. A car carries its own
// vertical speed, so that driving off the top of the hill carries it into the
// air and it comes down again with a shove into the springs, instead of the
// body being placed on whatever the ground is doing that frame. The ground is
// what it lands on, not what it is glued to.
//
// The rules are the ones a car obeys:
//
//   - On the ground and the ground rising under it, the car is carried up with
//     the ground. Driving up a slope does not launch you.
//   - On the ground and the ground falling away faster than gravity would take
//     the car, it leaves the ground: the crest of a hill, the edge of a ramp,
//     the top of a cliff.
//   - In the air, gravity pulls it down until the ground is under it again.
//   - Landing costs the springs: the body dips by the speed it arrived with.
//
// The test for leaving the ground is not a threshold on the grade and not a
// comparison of speeds: it is whether the ground bends away faster than gravity
// could pull the car down to follow it. `footing.js` holds that rule, and the
// same one moves a person.
//
// The lean is not taken straight from the ground either. On the ground it
// follows the ground with a short lag, which is the springs: a wheel running
// onto a steeper piece of ground lifts its corner over a moment, so a seam in
// the map is not the nose snapping down in one frame. In the air there is
// nothing to push the nose round, so it keeps the pitch it left with and noses
// slowly over to follow its own fall, the way a thrown car does.
//
// `dt` of zero means "put it on the ground and leave it", which is what laying
// out the map and resetting the game want.
const _sit = { pitch: 0, roll: 0, y: 0 };
export function settleOnGround(terrain, vehicle, dt = 0) {
  // Where the car sits, from its four wheels rather than from the ground under
  // its middle. `ground` is the height the body would be at if its wheels were
  // all on level ground; the pitch and the roll come from how far apart the
  // wheels' own patches of ground are.
  sitOnWheels(terrain, vehicle, _sit);
  const ground = _sit.y;
  if (!dt) {
    vehicle.y = ground;
    vehicle.groundY = ground;
    vehicle.vy = 0;
    vehicle.groundVy = 0;
    vehicle.airborne = false;
    vehicle.impact = 0;
    vehicle.pitch = _sit.pitch;
    vehicle.groundRoll = _sit.roll;
    vehicle.leanPitch = _sit.pitch;
    vehicle.leanRoll = _sit.roll;
    return vehicle.y;
  }

  const wasAirborne = !!vehicle.airborne;
  // The ground under the middle of the car: what the crest is read from, and
  // what decides when the car has left the hill and when it lands. It is not
  // rounded off by the average of four wheels, and it is not in mid air when
  // the car straddles an edge.
  //
  // The average of the four wheels is where the body sits when all four are on
  // ground. Over the lip of a hill it is not: two wheels are on the hill and two
  // are beyond it, and their average is a height in clear air that nothing
  // stands on. A car taken to that height is a car that has landed in mid air,
  // and each frame it did, the ground's own lean - read across the edge, with
  // one wheel up and three down - was taken on as its pitch.
  const bend = terrain.heightAt(vehicle.x, vehicle.z);
  // How fast the car is crossing the ground. A crest thrown a stationary car
  // would be a crest under a car standing still, which does not exist.
  const speed = Math.hypot(vehicle.x - (vehicle.lastX ?? vehicle.x), vehicle.z - (vehicle.lastZ ?? vehicle.z));
  vehicle.lastX = vehicle.x;
  vehicle.lastZ = vehicle.z;
  followGround(vehicle, bend, dt, {
    bend,
    heightAt: terrain.heightAt,
    speed: dt > 0 ? speed / dt : 0,
  });

  if (vehicle.y < ground - FALL_ESCAPE) {
    // A car that has fallen far below the ground it should be on is put back on
    // it. Nothing should be able to do this - the ground is read from the map
    // and the map has an edge the car cannot cross - but a car falling for ever
    // is a worse failure than a car that lands somewhere it did not expect, and
    // it is the kind of thing a new piece of map can introduce.
    vehicle.y = ground;
    vehicle.vy = 0;
    vehicle.airborne = false;
    vehicle.airTime = 0;
    vehicle.impact = 0;
  }

  // The springs take the landing, and the body dips.
  if (vehicle.impact > 0) {
    const thump = Math.min(MAX_LANDING_DIP, vehicle.impact * LANDING_GIVE);
    if (thump > 0) vehicle.bounce = Math.min((vehicle.bounce || 0) - thump, 0);
    vehicle.impact = 0;
  }
  vehicle.airTime = vehicle.airborne ? (vehicle.airTime ?? 0) + 1 : 0;

  // The lean.
  //
  // On the ground it is the ground's own, taken on over the springs' travel, so
  // a seam in the map is not the nose snapping down.
  //
  // In the air it is not the ground's at all. A car thrown off the side of a
  // hill keeps the nose it left with; gravity does not spin it round to lie
  // along the cliff it is falling past. What turns it over slowly is its own
  // weight: a car with nothing under its wheels nose-drops, and the drop is a
  // turn about its side axis at a rate set by where its weight sits - which is
  // the same for every car, so it is one number here.
  //
  // Read from the ground instead, the air pitch was following the slope of the
  // cliff the car had just left, and a car flying out over a hillside pitched
  // its nose down forty degrees in a fraction of a second. That nose was then
  // inside the hill it was flying out of, and the car looked buried in the
  // bank it had just driven off.
  const landing = wasAirborne && !vehicle.airborne;
  if (vehicle.airborne) {
    // The moment it leaves the ground it keeps the nose it had while its wheels
    // were still on it. `leanPitch` is that: it is what the car looked like a
    // frame ago, before this frame's four wheel samples took in ground on the
    // far side of the cliff. Seeded from `_sit.pitch` - which on the leaving
    // frame is measured across an edge with one wheel up and three down - the
    // car started its flight already pitched over.
    if (!wasAirborne) {
      vehicle.airPitch = vehicle.leanPitch ?? vehicle.pitch ?? 0;
    }
    // A car with nothing under its wheels noses over slowly, and stops where a
    // car would: hanging nose down is not the same as diving. Once its nose has
    // reached the ground it stops nosing over altogether - the ground is what
    // stops it, not a timer.
    vehicle.airPitch = vehicle.noseDown
      ? (vehicle.airPitch ?? 0)
      : Math.min(AIR_PITCH_LIMIT, (vehicle.airPitch ?? 0) + AIR_NOSE_DROP * dt);
    vehicle.pitch = vehicle.airPitch;
    // Across the car, the springs keep whatever roll they had; there is no
    // ground across a cliff to lean it on.
    vehicle.leanRoll = vehicle.leanRoll ?? _sit.roll;
    vehicle.groundRoll = vehicle.leanRoll;

    // A nose-down car reaches the ground with its nose before its wheels do.
    //
    // The nose rests on the ground rather than the whole body being put on it: a
    // car landing on its nose still has its wheels in the air, and dropping the
    // body to where the nose touched was the last half metre in one frame, which
    // is what the camera went down with. What happens instead is what a car
    // does: it comes down on its nose, the nose stops, and the body falls
    // forward onto its wheels over the next moments.
    const over = bodyLift(terrain, vehicle);
    if (over > 0 && vehicle.y - bend < 1.5) {
      vehicle.y += over;
      vehicle.vy = 0;
      // The nose is down, and it stays where it is: the body levels off on it
      // while the wheels come down. Left to keep nosing over, the car would be
      // lifted by its own nose every frame and never come down.
      vehicle.noseDown = true;
    }
    if (vehicle.noseDown) {
      // Resting on its nose. The body falls forward onto its wheels over the
      // next moments, and the height it has is where its nose is holding it.
      const hold = bodyLift(terrain, vehicle);
      if (hold > 0) vehicle.y += hold;
      vehicle.vy = 0;
      vehicle.pitch *= Math.exp(-dt / NOSE_SETTLE);
      vehicle.airPitch = vehicle.pitch;
      // Level enough for the wheels to reach the ground. The car is let go of
      // the nose from here and falls the rest of the way on its own: putting it
      // straight down on the ground instead was the last half metre in one
      // frame, which is the dip the camera took.
      if (Math.abs(vehicle.pitch) < NOSE_SETTLED) {
        vehicle.pitch = 0;
        vehicle.airPitch = 0;
        vehicle.noseDown = false;
        // Let go of the nose: it falls the rest of the way like anything else
        // in the air, and the ground catches it when it gets there.
        vehicle.airborne = vehicle.y > bend + 0.02;
        vehicle.vy = 0;
      }
    }
    return vehicle.y;
  }

  const lag = landing ? LEAN_LAG * 0.5 : LEAN_LAG;
  const k = 1 - Math.exp(-dt / lag);
  if (!_sit.fitted && !landing) {
    // Straddling the edge of a hill, so there is no plane under the four wheels
    // to lean on. The car keeps the lean it had: it is one wheel away from being
    // in the air anyway, and the angle of the cliff face is not the angle it is
    // driving at.
    vehicle.pitch = vehicle.leanPitch ?? vehicle.pitch ?? 0;
    vehicle.groundRoll = vehicle.leanRoll ?? vehicle.groundRoll ?? 0;
    vehicle.airPitch = vehicle.pitch;
    return keepBodyAboveGround(terrain, vehicle);
  }
  vehicle.leanPitch = (vehicle.leanPitch ?? _sit.pitch) + (_sit.pitch - (vehicle.leanPitch ?? _sit.pitch)) * k;
  vehicle.leanRoll = (vehicle.leanRoll ?? _sit.roll) + (_sit.roll - (vehicle.leanRoll ?? _sit.roll)) * k;
  vehicle.pitch = vehicle.leanPitch;
  vehicle.groundRoll = vehicle.leanRoll;
  // The wheels are on the ground again and the car's own nose is what it lands
  // on: the air pitch is done.
  vehicle.airPitch = vehicle.pitch;

  return keepBodyAboveGround(terrain, vehicle);
}

// A car's height is the average of what is under its four wheels, which is the
// height of its origin when the body is level. A body that is pitched is not
// level, and its nose and tail hang below that origin: a car coming down with
// its nose over sits with its tail on the ground and its nose through it.
//
// This lifts the body until no part of it is under the ground beneath it, and it
// only ever lifts: a car that is flying high above the hill is left alone. The
// corners read are the bumpers, which are the lowest and longest part of the
// body, so a nose-down car is lifted by its nose and a tail-down one by its tail.
const BODY_REACH = 2.3;
const BODY_BOTTOM = 0.34;
// The most the body is ever lifted to keep its bumpers out of the ground. Past
// this the ground under a bumper is the face of the hill beside the car, not
// the road under it.
const BODY_LIFT_MAX = 0.5;

// How far the body would have to rise for none of its corners to be under the
// ground beneath it. Zero or less means it is clear.
export function bodyLift(terrain, vehicle) {
  const fx = Math.sin(vehicle.heading);
  const fz = Math.cos(vehicle.heading);
  const rx = Math.cos(vehicle.heading);
  const rz = -Math.sin(vehicle.heading);
  const sinPitch = Math.sin(vehicle.pitch ?? 0);
  const sinRoll = Math.sin(vehicle.groundRoll ?? 0);
  let lift = 0;
  for (const af of [BODY_REACH, -BODY_REACH]) {
    for (const ac of [0.85, -0.85]) {
      const cx = vehicle.x + fx * af + rx * ac;
      const cz = vehicle.z + fz * af + rz * ac;
      // The height of this corner of the body: a point `af` forward drops by
      // `sin(pitch) * af`, and a point `ac` to the side drops by the roll.
      const cy = vehicle.y + BODY_BOTTOM - sinPitch * af - sinRoll * ac;
      lift = Math.max(lift, terrain.heightAt(cx, cz) - cy);
    }
  }
  return lift;
}

export function keepBodyAboveGround(terrain, vehicle) {
  const lift = bodyLift(terrain, vehicle);
  // Only a small lift. A car whose bumper is a hand's width under the street it
  // has just landed on is a car that needs its nose held up; a car whose bumper
  // is a metre under the ground is a car whose side is against the face of the
  // hill, and lifting it would carry it up the cliff it is meant to be beside.
  // Half a metre is about the ride height plus the drop a pitch can put on the
  // bumper, which is the whole of the case this is for.
  if (lift > 0 && lift <= BODY_LIFT_MAX) vehicle.y += lift;
  return vehicle.y;
}
