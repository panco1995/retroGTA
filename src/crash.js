// What happens when two cars meet.
//
// This lives on its own so that the game and the checks use the same code. It
// used to be a function inside the game loop, and the checks had a copy of it;
// the copy drifted, and twice it gave an answer the game did not.
//
// A car is a body with mass, a moment of inertia, and a velocity. A collision
// between two of them has three parts:
//
//   - the depth they overlap, which pushes them apart in proportion to how light
//     each one is, so neither is left inside the other;
//   - an impulse along the contact normal, which changes both their velocities;
//   - the point the impulse lands at, which is what turns them. A push through
//     the middle of a car does not turn it, and one at a corner does.
//
// The impulse is given once per contact, and a contact ends only when the two
// boxes stop overlapping - see `collideCars`.

import { obbContact } from './collision.js';

// How much of the closing speed comes back: a car crash is mostly two cars
// denting and stopping, not two billiard balls.
const RESTITUTION = 0.12;
// The most a car is spun by one hit, in radians per second. A corner hit at
// speed works out at over nine, which is real and reads as a car being flung
// round; the cap is what keeps one bad hit from sending it spinning like a top.
// At two and a half, with the damping a car on its tyres has, a hard corner hit
// turns it about a third of the way round before it settles.
const SPIN_CAP = 2.5;
// How much further apart a pair has to be than they were at their last impulse
// before it counts as a new contact. Enough to cover the drift of one step, so
// that the frame after a push does not read as a fresh collision.
const PARTED = 0.05;

const contact = { nx: 0, nz: 0, depth: 0, cx: 0, cz: 0 };

// What a body needs to be in a collision:
//
//   x, z, heading   where it is and which way it points
//   length, width   its footprint
//   mass, inertia   how heavy, and how hard to spin
//   knockVX, knockVZ  its velocity in world space, when it is not being driven
//   speed           what it travels along its nose, when it is
//
// `driven` says which of the two is the truth. A car the player or the traffic
// is driving only travels along its nose; a parked one that has been shoved
// carries a world-space velocity and can slide sideways.
export function velocityOf(body, driven) {
  if (!driven) return [body.knockVX || 0, body.knockVZ || 0];
  return [Math.sin(body.heading) * (body.speed || 0),
    Math.cos(body.heading) * (body.speed || 0)];
}

// Applies a velocity change, in whichever form the body keeps its motion.
function addVelocity(body, driven, ix, iz) {
  if (!driven) {
    body.knockVX = (body.knockVX || 0) + ix;
    body.knockVZ = (body.knockVZ || 0) + iz;
    return;
  }
  // A driven car can only take the part of the push along its nose; the rest is
  // the wheels' business and is left to the steering.
  const fx = Math.sin(body.heading);
  const fz = Math.cos(body.heading);
  body.speed = (body.speed || 0) + ix * fx + iz * fz;
}

// How two cars meet, or null if they do not. Exported for the checks: it is the
// geometry, without the impulse.
export function contactBetween(a, b) {
  return obbContact(
    a.x, a.z, a.heading, a.length / 2, a.width / 2,
    b.x, b.z, b.heading, b.length / 2, b.width / 2,
    contact,
  );
}

// Runs one collision between two cars.
//
// `aDriven` and `bDriven` say whether each car is being driven.
//
// Returns what happened, or null if they did not touch. The caller uses the
// normal and the depth for what is particular to its own cars - a traffic car
// turned back towards its lane, and so on.
//
// `state` is the caller's memory of recent contacts, so that the game and the
// checks can each keep their own.
export function collideCars(state, a, aDriven, b, bDriven) {
  if (!contactBetween(a, b)) return null;
  const { nx, nz, depth } = contact;

  // Out of each other first. This runs every frame of a contact, because it is
  // what keeps them apart; the impulse below runs once.
  const shareA = b.mass / (a.mass + b.mass);
  const shareB = a.mass / (a.mass + b.mass);
  a.x -= nx * depth * shareA;
  a.z -= nz * depth * shareA;
  b.x += nx * depth * shareB;
  b.z += nz * depth * shareB;

  // One impulse per contact, and a contact ends only when the pair come apart.
  //
  // A timer is the wrong test. Two cars pressed together overlap again the frame
  // after they are pushed apart - the depth that separates them is less than the
  // step the driven one takes - so a car held against the throttle exchanged an
  // impulse every tenth of a second and stopped dead instead of shoving the
  // other along.
  //
  // What is remembered is how far apart their centres were at the last impulse.
  // The push apart in one step is at most the overlap it was given, so if they
  // are further apart now than that, they must have been properly apart in
  // between and this is a new contact.
  const key = a.id < b.id ? `${a.id}:${b.id}` : `${b.id}:${a.id}`;
  const last = state.contacts.get(key);
  const gapNow = Math.hypot(b.x - a.x, b.z - a.z);
  if (last !== undefined && gapNow < last.gap + last.depth + PARTED) {
    return { nx, nz, depth, impulse: 0 };
  }
  state.contacts.set(key, { gap: gapNow, depth, at: state.time });
  // Forget the ones that have aged out while nobody was asking, so the map does
  // not keep every pair that has ever touched.
  if (state.contacts.size > 64) {
    for (const [k, entry] of state.contacts) {
      if (state.time - entry.at >= 8) state.contacts.delete(k);
    }
  }

  // Where the impulse lands: the point where the two skins meet. That offset
  // crossed with the normal is the lever that turns each car.
  const contactX = contact.cx;
  const contactZ = contact.cz;
  const leverA = (contactX - a.x) * nz - (contactZ - a.z) * nx;
  const leverB = (contactX - b.x) * nz - (contactZ - b.z) * nx;

  // The normal points from a towards b, so they are closing when a is moving
  // along it faster than b is.
  const [vax, vaz] = velocityOf(a, aDriven);
  const [vbx, vbz] = velocityOf(b, bDriven);
  const closing = (vax - vbx) * nx + (vaz - vbz) * nz;
  if (closing <= 0) return { nx, nz, depth, impulse: 0 };

  const spinA = leverA * leverA / Math.max(0.2, a.inertia);
  const spinB = leverB * leverB / Math.max(0.2, b.inertia);
  const j = ((1 + RESTITUTION) * closing)
    / (1 / a.mass + 1 / b.mass + spinA + spinB);

  addVelocity(a, aDriven, -nx * j / a.mass, -nz * j / a.mass);
  addVelocity(b, bDriven, nx * j / b.mass, nz * j / b.mass);

  // The turn each one takes: torque is `r x F`, and the force on a is `-j n`
  // where the force on b is `+j n`, so the two turn the same way about the
  // contact and opposite ways about their own centres.
  a.knockSpin = clampSpin((a.knockSpin || 0) - leverA * j / Math.max(0.2, a.inertia));
  b.knockSpin = clampSpin((b.knockSpin || 0) + leverB * j / Math.max(0.2, b.inertia));

  return { nx, nz, depth, impulse: j };
}

function clampSpin(v) {
  return v < -SPIN_CAP ? -SPIN_CAP : v > SPIN_CAP ? SPIN_CAP : v;
}

// A fresh memory for a run of collisions.
export function contactMemory() {
  return { contacts: new Map(), time: 0 };
}
