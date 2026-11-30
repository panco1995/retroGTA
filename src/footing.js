// How a thing that stands on the ground follows it.
//
// There used to be a rule for cars and a different one for people. A car was
// glued to the ground until the grade changed sharply enough to be counted as a
// crest, and a person was simply put on the ground wherever the ground was, so
// stepping off a bank put them at the bottom of it in one frame.
//
// Both are one rule now, and it is the rule a falling thing obeys. A body keeps
// its own height and its own vertical speed. On the ground the ground carries
// it, and its vertical speed is the ground's own; it leaves the ground when
// staying on it would ask for more downward acceleration than gravity can give.
//
// That last test is the whole of it, and it is written in terms of the ground's
// shape rather than in terms of numbers per second, so that it does not depend
// on how fast the body is going or on how long the step was. What a wheel feels
// at a crest is the ground curving down away from it: at speed `v` over ground
// whose slope changes by `k` per metre, the height under the wheel falls away
// at `v*k` in the instant after the wheel passes, which asks the wheel to be
// pulled down at `v^2*k`. Gravity is about 9.8 m/s^2 of that, and whatever is
// left is what throws the car.
//
// So a crest is ground the body cannot be pulled down fast enough to follow,
// and the faster the body goes the lower the crest has to be before it leaves
// the ground - which is the way a hill works. The edge of a cliff is the same
// bend with no limit at all, so it launches the body however slowly it is
// crossed.

import { GRAVITY } from './physics.js';

const G = GRAVITY;

// How far below the ground a body may be carried in one step and still count as
// standing on it, in metres. Zero means the ground is the only thing holding
// the body up, which is right for a car: a wheel that runs off a kerb is off
// the kerb, and the drop is a drop.
//
// A walker uses a small number instead. A person's feet are placed by the walk,
// not by a wheel, and a step down a kerb is a step: only a drop bigger than a
// step is a fall.
export const STEP_DOWN = 0;
export const PERSON_STEP = 0.45;

// How far either side of the body the ground is sampled to find how sharply it
// bends, in metres, and the least speed at which the bend is worth reading at
// all. The sample reaches about a wheelbase, which is the stretch of ground a
// car's wheels cross in a moment: enough to see a crest coming, and wide enough
// not to read the noise of the height function as one.
const CURVE_STEP = 0.9;
const CURVE_FROM = 0.12;
const CURVE_MIN_SPEED = 0.05;

// Follows the ground under a body for one step.
//
// `body` carries its own height (`y`), its own vertical speed (`vy`) and
// whether it is in the air (`airborne`). `groundY` is the height the ground
// carries it at; `bend` is the height under the middle of the body, which is
// what the ground's own bending is measured from (a car's `groundY` is the
// average of four wheels, and that average rounds off a crest before the car
// reaches it).
//
// `opts.heightAt` is the ground, so the curvature can be sampled either side of
// the body. `opts.speed` is how fast the body is crossing the ground, in metres
// per second; `opts.stepDown` is how far below the body the ground may be and
// still be stepped down onto rather than fallen to.
//
// `impact` is left on the body when it lands: the downward speed it arrived
// with, for a thing that wants to feel the landing.
//
// `dt` of zero puts the body on the ground and leaves it there, which is what
// laying out a map or respawning wants.
export function followGround(body, groundY, dt, opts = {}) {
  const stepDown = opts.stepDown ?? STEP_DOWN;
  const bendY = opts.bend ?? groundY;
  const speed = Math.abs(opts.speed ?? 0);

  const prevGround = body.groundY ?? groundY;
  const y0 = body.y ?? groundY;
  const vy0 = body.vy ?? 0;
  const wasAirborne = !!body.airborne;
  body.groundY = groundY;
  body.impact = 0;

  if (!dt) {
    body.y = groundY;
    body.vy = 0;
    body.groundVy = 0;
    body.airborne = false;
    return body.y;
  }

  // The speed the ground itself is moving under the body. This is not how a
  // crest is found - it is only what the body is given while it is carried -
  // but it is what the springs feel and what a landing is measured against.
  const groundVy = (groundY - prevGround) / dt;
  body.groundVy = groundVy;

  if (wasAirborne) {
    const vy = vy0 - G * dt;
    const y = y0 + vy * dt;
    // It has come down. The test is against the ground this step, with the
    // body's own speed taken out of it: a body that is barely moving and a
    // ground that drops away under it are both "at the ground" to a plain
    // comparison, and a body that is at the ground is landed - which is the
    // shape of the hop the car used to make along an edge, leaving and landing
    // every other frame while the ground slid away under it.
    //
    // A landing needs the body to be at or below the ground by more than the
    // step it would take next frame.
    if (y <= groundY + Math.max(0, -vy) * dt * 0.5) {
      body.y = groundY;
      body.vy = groundVy;
      body.airborne = false;
      body.impact = Math.max(0, groundVy - vy);
      return body.y;
    }
    body.y = y;
    body.vy = vy;
    return body.y;
  }

  // On the ground. It is kept there unless the ground bends away faster than
  // gravity could pull the body down to follow it: at speed `v` over ground
  // whose slope changes by `k` per metre, following the ground asks for `v*v*k`
  // of downward acceleration, and gravity can only give `G`.
  //
  // That is exact, and it does not depend on the length of the step or on how
  // fast the body is going: a steady slope has no `k` at all, so the body stays
  // on it however fast it is going down it; a crest has `k` in the right sign
  // and enough of it, and the body is thrown; a dip has `k` in the other sign
  // and presses the body into its springs.
  const launch = Math.max(0, speed * speed * curveOf(opts.heightAt, body, bendY, speed) - G);
  // A step is ground that drops away by less than a step - a kerb, a doorstep.
  // Ground that drops away further than that is a bank, which is fallen down
  // rather than walked down, however gently the ground beyond it leans: a
  // person stepping off a two-metre bank falls to the bottom of it.
  const drop = y0 - groundY;
  const stepping = stepDown > 0 && drop > 0 && drop <= stepDown;
  const bank = stepDown > 0 && drop > stepDown;
  if (stepping || (launch <= 0 && !bank)) {
    body.y = groundY;
    body.vy = groundVy;
    body.airborne = false;
    return body.y;
  }

  // Off the ground. The body carries on with the vertical speed it had, which
  // is what the ground had been giving it: on a crest that is the speed it was
  // climbing at, and at the edge of a cliff it is nothing. Gravity takes it from
  // there.
  //
  // It is never given more than the climb the ground behind it could account
  // for. On a face steeper than a car can be driven up, the ground under the
  // body reads as nearly vertical and `slope * speed` would throw the car higher
  // than the hill it hit; the car was already held back by that ground coming
  // up under it, so the speed it actually had is the one it leaves with.
  const climb = climbOf(opts.heightAt, body, bendY, speed);
  const vy = Math.max(0, Math.min(Math.max(vy0, 0), Math.max(climb, 0)));
  body.y = y0 + vy * dt;
  body.vy = vy;
  body.airborne = true;
  return body.y;
}

// How far either side of a body the ground is read at its speed: about a
// wheelbase at walking pace, and the ground it crosses in a tenth of a second
// when it is going fast.
function spanOf(speed) {
  return Math.max(CURVE_STEP, speed * CURVE_FROM);
}

// The steepest slope the ground may give a body upward speed over, as a
// fraction. One is forty-five degrees, which is steeper than any road here and
// about as steep as a car can be driven up at all. Past that the ground is a
// face rather than a slope, and a car driven at it should be stopped by it, not
// fired off it: reading the ground at a fixed step on a near-vertical face gives
// a slope that is close to vertical, and `slope * speed` would throw the car
// higher than the hill it hit.
const CLIMB_LIMIT = 1;

// The vertical speed the ground was giving a body before it left it, from the
// slope behind it. Positive climbing.
function climbOf(heightAt, body, bendY, speed) {
  if (!heightAt || speed < CURVE_MIN_SPEED) return 0;
  const h = spanOf(speed);
  const fx = Math.sin(body.heading ?? 0);
  const fz = Math.cos(body.heading ?? 0);
  const back = (bendY - heightAt(body.x - fx * h, body.z - fz * h)) / h;
  // The slope behind is the climb per metre travelled, so the speed along it
  // is the climb per second. Capped: the most a slope can give is the speed the
  // body arrived with, which is what a forty-five degree climb would do.
  return THREE_clamp(back, -CLIMB_LIMIT, CLIMB_LIMIT) * speed;
}

function THREE_clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

// How sharply the ground falls away under a body, as the change of slope per
// metre, positive where it bends down. Sampled either side of the body over the
// ground it is about to cross.
function curveOf(heightAt, body, bendY, speed) {
  if (!heightAt || speed < CURVE_MIN_SPEED) return 0;
  const h = spanOf(speed);
  const fx = Math.sin(body.heading ?? 0);
  const fz = Math.cos(body.heading ?? 0);
  const back = (bendY - heightAt(body.x - fx * h, body.z - fz * h)) / h;
  const ahead = (heightAt(body.x + fx * h, body.z + fz * h) - bendY) / h;
  // A slope that falls away ahead is a crest; one that rises ahead is a dip,
  // and a dip presses the body into its springs instead of throwing it.
  return Math.max(0, back - ahead) * 0.5;
}

// Where a person's feet belong, given the ground under them.
//
// A person used to be put on the ground under them every frame, with a jump
// measured *above* that ground. Two things followed, and both were wrong:
// stepping off a bank moved them to the bottom of it in one frame, because the
// height they were placed at changed by the height of the bank; and a jump could
// never carry them off an edge, because the ground was subtracted again before
// they came down.
//
// Feet are a height of their own now, in the same units as everything else, and
// they follow the ground by the rule above. A jump is a vertical speed: it goes
// up, gravity takes it down, and it lands wherever the ground is when it gets
// there - so a jump off a bank lands at the bottom of the bank, in the air for
// as long as the fall takes.
export function placePerson(body, ground, dt) {
  const groundY = ground(body.x, body.z);
  if (!dt) {
    body.y = groundY;
    body.vy = 0;
    body.groundVy = 0;
    body.airborne = false;
    body.groundY = groundY;
    return groundY;
  }
  // How fast they are walking, so a fast walker is thrown off a crest and a
  // slow one is not. A step down is a step for a person, so the ground may drop
  // away under them by up to `PERSON_STEP` without being a fall.
  const moved = Math.hypot(body.x - (body._px ?? body.x), body.z - (body._pz ?? body.z));
  body._px = body.x;
  body._pz = body.z;
  followGround(body, groundY, dt, {
    stepDown: PERSON_STEP,
    heightAt: ground,
    speed: dt > 0 ? moved / dt : 0,
  });
  return body.y;
}
