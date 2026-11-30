import * as THREE from 'three';
import { brickTexture } from './materials.js';
import { createInput } from './input.js';
import { createTouchPad, isTouch, onTouchPadChange, requestLandscape } from './touch.js';
import {
  blocked,
  circleExitsFromObb,
  moveCircle,
  nearby,
  obbContact,
  obbHitsCircle,
  obbHitsObb,
  vehicleBlockedBy,
} from './collision.js';
import { ATTACK_TIME, animateActor, createActor, setPose } from './actor.js';
import { buildCity } from './city.js';
import { createMinimap } from './minimap.js';
import { createPedestrianCrowd } from './npc.js';
import { createPropPhysics } from './prop-physics.js';
import { settleOnGround } from './terrain.js';
import { placePerson } from './footing.js';
import { GRAVITY } from './physics.js';
import { releaseRagdoll, startRagdoll, stepPhysics, stepRagdolls } from './ragdoll.js';
import { createTraffic } from './traffic.js';
import { onLangChange, t } from './i18n.js';
import { onBindingsChange } from './bindings.js';
import { backPage, currentPage, onPageChange, openMainMenu, showPage, showPauseHome } from './menu.js';
import { VEHICLE_COLORS, VEHICLE_TYPES, vehicleFootprint } from './vehicle.js';
import { createBlood } from './blood.js';
import { createShocks } from './shocks.js';

const VIEW_ORDER = ['follow', 'first', 'top', 'iso'];
const VIEW_LABELS = {
  follow: 'viewFollow',
  first: 'viewFirst',
  top: 'viewTop',
  iso: 'viewIso',
};
// Views that use the mouse and pointer lock.
const LOOK_VIEWS = new Set(['follow', 'first']);

const ENTER_RANGE = 20;
const JUMP_SPEED = 7.4;
// How high a jump of that speed carries the feet, in metres: `v^2 / 2g`. Read
// from the same gravity the rest of the game falls at, so the height a wall has
// to be for a jump to clear it and the height the jump actually reaches cannot
// disagree.
const JUMP_REACH = (JUMP_SPEED * JUMP_SPEED) / (2 * GRAVITY);
// A moving car is much heavier than a person: touches below BUMP_SPEED just
// nudge them aside, faster hits go through the momentum model and scale the
// knockdown (and death) chance by the impact and the car's mass.
const BUMP_SPEED = 1.6;
const DOWN_SPEED = 4;
const KILL_SPEED = 13;
const PERSON_MASS = 1;
// People are a narrower target than the painted body, so grazing the door
// does not count as a hit.
const PERSON_HIT_INSET = 0.12;
const ATTACK_RANGE = 1.9;
// How tall a car is taken to be, for the walls that only stand part way up a
// slope. Generous: a bus is under four metres, and the point is not to clip a
// wing mirror, it is to tell a wall the car is above from one it is behind.
const CAR_SPAN = 3.2;
// How tall a person is taken to be, for the same reason: a wall below their
// feet is a wall they can step off, and one above their head is one they walk
// under.
const BODY_SPAN = 1.8;

export function createGame(canvas) {
  // A phone has a fraction of a desktop's fill rate, so the backing store is
  // capped lower there, and the shadow map is half the size: at arm's length
  // on a small screen the softer shadow is hard to tell from the sharp one.
  const pixelCap = isTouch ? 1.35 : 1.75;
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: !isTouch });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, pixelCap));
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;
  brickTexture.anisotropy = renderer.capabilities.getMaxAnisotropy();

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x8b97a1);
  scene.fog = new THREE.Fog(0x8b97a1, 70, 520);

  const camera = new THREE.PerspectiveCamera(58, window.innerWidth / window.innerHeight, 0.1, 900);

  const hemi = new THREE.HemisphereLight(0xd5e0e8, 0x4a4036, 0.95);
  scene.add(hemi);
  const sun = new THREE.DirectionalLight(0xfff1dc, 2.6);
  sun.position.set(48, 72, 36);
  sun.target.position.set(10, 0, -8);
  sun.castShadow = true;
  sun.shadow.mapSize.set(isTouch ? 1024 : 2048, isTouch ? 1024 : 2048);
  sun.shadow.camera.left = -48;
  sun.shadow.camera.right = 48;
  sun.shadow.camera.top = 48;
  sun.shadow.camera.bottom = -48;
  sun.shadow.camera.near = 8;
  sun.shadow.camera.far = 160;
  sun.shadow.bias = -0.00035;
  sun.shadow.normalBias = 0.04;
  scene.add(sun, sun.target);
  const fill = new THREE.DirectionalLight(0xc5d4e0, 0.55);
  fill.position.set(-36, 28, -24);
  scene.add(fill);

  // Sunlight never reaches the driver's seat, so the first person driving
  // view gets its own short range lamp in the cabin. It is parked at the
  // player's car only while that view is on.
  const cabinLight = new THREE.PointLight(0xffe6c8, 0, 2.4, 2);
  scene.add(cabinLight);

  const world = buildCity();
  scene.add(world.group);

  // The street furniture a car can throw out of the way. A post that has been
  // knocked down is still live, so the sparks start when it comes to rest.
  const shocks = createShocks(scene);
  const props = createPropPhysics({
    colliders: world.colliders,
    ground: world.ground,
    onLand: (entry) => {
      if (entry.spec.headAt && entry.light && entry.mesh) shocks.add(entry);
    },
  });
  for (const entry of world.knockables) props.register(entry);

  const spawn = world.spawn;
  const player = createActor({
    x: spawn.x,
    z: spawn.z,
    heading: spawn.heading,
    shirt: 0x1a1c22,
    pants: 0x2a3648,
    hair: 0x16110e,
  });
  player.x = spawn.x;
  player.z = spawn.z;
  player.heading = spawn.heading;
  player.y = world.ground(spawn.x, spawn.z);
  player.vy = 0;
  player.airborne = false;
  player.attack = 0;
  player.group.position.set(spawn.x, player.y, spawn.z);
  player.group.rotation.y = spawn.heading;
  scene.add(player.group);

  // People pinned in the map file by hand: they always exist and walk their
  // own path, unlike the crowd that streams around the player.
  const peds = world.pedestrians.map((spec) => {
    const actor = createActor(spec);
    actor.x = spec.x;
    actor.z = spec.z;
    actor.heading = spec.heading;
    actor.speed = spec.speed;
    actor.path = spec.path;
    actor.index = 0;
    actor.dir = 1;
    actor.y = world.ground(spec.x, spec.z);
    actor.vy = 0;
    actor.airborne = false;
    actor.groundY = actor.y;
    actor.group.position.set(spec.x, actor.y, spec.z);
    actor.group.rotation.y = spec.heading;
    scene.add(actor.group);
    return actor;
  });

  let hero = world.vehicles.find((v) => v.driveable);
  const vehicleHome = world.vehicles.map((vehicle) => ({
    vehicle,
    x: vehicle.x,
    z: vehicle.z,
    heading: vehicle.heading,
    y: vehicle.y,
    pitch: vehicle.pitch,
    driveable: vehicle.driveable,
  }));
  const pedHome = peds.map((ped) => ({ x: ped.x, z: ped.z, heading: ped.heading }));
  const input = createInput(canvas);
  const minimap = createMinimap(document.getElementById('map'), world);
  let started = false;
  let paused = false;
  let suppressEsc = false;
  // Tracks whether the map was opened straight from gameplay with its hotkey,
  // so closing it resumes the game instead of landing on the pause menu.
  let mapFromGame = false;
  let mode = 'foot';
  let view = 'follow';
  let approach = null;
  let flash = null;
  let yaw = Math.PI;
  let pitch = 0.32;

  // Touch devices get a stick and buttons instead of a keyboard and mouse. The
  // look drag is the same as the mouse: it feeds the same yaw and pitch.
  const touchPad = isTouch
    ? createTouchPad({
        input,
        onLook: (dx, dy) => lookBy(dx, dy),
        onPause: () => openPause(),
      })
    : null;
  const rotateEl = isTouch ? document.getElementById('rotate') : null;
  const scratch = [];
  // The rectangle a prop is being thrown out of the way of. It is one object
  // so the throw does not allocate on every contact.
  const _mover = { x: 0, z: 0, y: 0, heading: 0, length: 0, width: 0, vehicle: null };

  // The camera follows the finger the same way it follows the mouse: a drag
  // to the right turns the view right. The ranges match the pointer lock
  // handler below, so both inputs feel the same.
  function lookBy(dx, dy) {
    if (!started || paused || !LOOK_VIEWS.has(view)) return;
    yaw -= dx;
    pitch += dy;
    pitch = THREE.MathUtils.clamp(pitch, view === 'first' ? -1.2 : -0.15, 1.05);
  }

  // A phone held upright cannot run the game: the pad would cover the whole
  // screen. The prompt covers the game until it is turned; with fullscreen the
  // page can also lock the orientation itself.
  const standing = window.matchMedia('(orientation: portrait)');
  let portraitBlocked = false;
  function syncOrientation() {
    if (!rotateEl) return;
    portraitBlocked = started && !paused && standing.matches;
    rotateEl.classList.toggle('hidden', !portraitBlocked);
    if (!touchPad) return;
    if (portraitBlocked || paused || !started) touchPad.hide();
    else touchPad.show();
  }

  // Where the car that threw a prop is now, given the prop. The game owns the
  // cars, so it is the one that knows. A prop with no car any more returns
  // null.
  function propCar(entry) {
    const vehicle = entry.mover;
    if (!vehicle) return null;
    _mover.x = vehicle.x;
    _mover.z = vehicle.z;
    _mover.y = vehicle.y ?? 0;
    _mover.heading = vehicle.heading;
    return _mover;
  }

  // What the ground under the car is like to drive on.
  const _surface = { height: 0, nx: 0, ny: 1, nz: 0, kind: '', grip: 1, drag: 1 };
  function surfaceFeel(x, z) {
    return world.terrain.surfaceAt(x, z, _surface);
  }

  // The static obstacles: everything in the world that is not a vehicle. It is
  // a view, so each body only sees the obstacles around it.
  const staticCols = {
    near(x, z, radius) {
      const out = [];
      const base = nearby(world.colliders, x, z, radius);
      for (let i = 0; i < base.length; i += 1) {
        if (!base[i].obb) out.push(base[i]);
      }
      return out;
    },
  };
  const blood = createBlood(scene);
  const look = new THREE.Vector3();
  const desired = new THREE.Vector3();
  let camReady = false;
  const crowd = createPedestrianCrowd({
    scene,
    world,
    camera,
    getFocus: () => (mode === 'drive' ? hero : player),
    avoid: () => peds,
    getExtraColliders: () => (mode === 'drive' && hero ? [hero.collider()] : null),
    getNeighbors: () => neighborBodies(),
  });
  const traffic = createTraffic({
    scene,
    world,
    camera,
    getFocus: () => (mode === 'drive' ? hero : player),
    getTarget: () => approach?.vehicle ?? null,
    onImpact: (a, b, dt) => bounceVehicles(a, b, dt),
    // An ambient car runs into the street furniture as well.
    onHitProp: (vehicle, prop, dt) => {
      const [vx, vz] = vehicleVelocity(vehicle);
      return props.knock(prop, vx, vz, vehicle, dt);
    },
  });

  const speedEl = document.getElementById('speed');
  const toastEl = document.getElementById('toast');
  const menuEl = document.getElementById('menu');
  const hudEl = document.getElementById('hud');
  const pauseEl = document.getElementById('pause');
  const cheatSelect = document.getElementById('cheat-vehicle-type');
  const cheatStatus = document.getElementById('cheat-status');
  const mapPanel = document.getElementById('pause-map-panel');
  const mapCanvas = document.getElementById('pause-map-canvas');
  const viewOptionsEl = document.getElementById('view-options');

  function syncViewOptions() {
    viewOptionsEl.querySelectorAll('[data-view]').forEach((el) => {
      el.textContent = t(VIEW_LABELS[el.dataset.view]);
      el.setAttribute('aria-pressed', el.dataset.view === view ? 'true' : 'false');
    });
  }

  function setView(next) {
    view = next;
    if (next === 'first' && mode === 'drive' && hero) {
      yaw = hero.heading;
      pitch = 0.06;
    } else if (next !== 'first') {
      pitch = THREE.MathUtils.clamp(pitch, -0.15, 1.05);
    }
    syncViewOptions();
  }

  function mountViewOptions() {
    viewOptionsEl.replaceChildren();
    for (const name of VIEW_ORDER) {
      const button = document.createElement('button');
      button.type = 'button';
      button.dataset.view = name;
      button.addEventListener('click', () => {
        setView(name);
        if (!LOOK_VIEWS.has(name)) document.exitPointerLock();
      });
      viewOptionsEl.append(button);
    }
    syncViewOptions();
  }

  function placeOnFoot(actor, x, z, heading) {
    actor.x = x;
    actor.z = z;
    actor.heading = heading;
    // A person put somewhere stands on the ground there, and is not falling.
    actor.y = world.ground(x, z);
    actor.vy = 0;
    actor.airborne = false;
    actor.groundY = actor.y;
    // The step just taken is not a step: the feet are put on the ground, so the
    // walk this frame starts from here and does not read the move as speed.
    actor._px = x;
    actor._pz = z;
    actor.group.position.set(x, actor.y, z);
    actor.group.rotation.set(0, heading, 0);
  }

  function vehicleLabel(type) {
    return t(`vehicle_${type}`);
  }

  // Distance from a point to the body of a vehicle (0 when inside it).
  function vehicleDistance(vehicle, x, z) {
    const box = vehicle.collider();
    const cx = x < box.minX ? box.minX : x > box.maxX ? box.maxX : x;
    const cz = z < box.minZ ? box.minZ : z > box.maxZ ? box.maxZ : z;
    return Math.hypot(x - cx, z - cz);
  }

  // Every vehicle can be driven, so the only filter is the pick up range.
  function findEnterableVehicle(x, z, range = ENTER_RANGE) {
    let best = null;
    let bestDist = range;
    for (const vehicle of world.vehicles) {
      if (vehicle.inUse) continue;
      const dist = vehicleDistance(vehicle, x, z);
      if (dist < bestDist) {
        bestDist = dist;
        best = vehicle;
      }
    }
    return best;
  }

  // A spot beside the vehicle, outside the body. side -1 and 1 are the two flanks.
  function sideSpot(vehicle, side) {
    const h = vehicle.heading;
    const lateral = vehicle.width / 2 + player.radius + 0.32;
    return {
      side,
      x: vehicle.x + side * Math.cos(h) * lateral,
      z: vehicle.z - side * Math.sin(h) * lateral,
    };
  }

  // The nearer flank that is not inside a wall. prefer keeps the walk from
  // flipping sides when both are almost the same distance.
  function approachSpot(vehicle, prefer) {
    const spots = [sideSpot(vehicle, -1), sideSpot(vehicle, 1)];
    const open = spots.filter((spot) => !blocked(spot.x, spot.z, player.radius, world.colliders));
    const pool = open.length > 0 ? open : spots;
    const dist = (spot) => Math.hypot(spot.x - player.x, spot.z - player.z);
    if (prefer === -1 || prefer === 1) {
      const kept = pool.find((spot) => spot.side === prefer);
      const other = pool.find((spot) => spot.side !== prefer);
      if (kept && (!other || dist(kept) <= dist(other) + 0.8)) return kept;
      if (other) return other;
    }
    pool.sort((a, b) => dist(a) - dist(b));
    return pool[0];
  }

  function addVehicleCollider(vehicle) {
    const box = vehicle.collider();
    if (!world.colliders.includes(box)) world.colliders.push(box);
  }

  function removeVehicleCollider(vehicle) {
    const box = vehicle.collider();
    const index = world.colliders.indexOf(box);
    if (index >= 0) world.colliders.splice(index, 1);
  }

  function clearKnock(vehicle) {
    if (!vehicle) return;
    vehicle.knockVX = 0;
    vehicle.knockVZ = 0;
    vehicle.knockSpin = 0;
    vehicle.shoveX = 0;
    vehicle.shoveZ = 0;
    vehicle.shoveYaw = 0;
  }

  function activateHero(next) {
    if (!next) return;
    const previous = hero;
    if (previous && previous !== next) {
      previous.inUse = false;
      previous.speed = 0;
      previous.braking = false;
      clearKnock(previous);
      addVehicleCollider(previous);
    }
    removeVehicleCollider(next);
    clearKnock(next);
    next.inUse = true;
    hero = next;
  }

  function findSpawnSpot(origin, facing, radius) {
    const cols = {
      near(x, z, r) {
        const out = [];
        const base = nearby(world.colliders, x, z, r);
        for (let i = 0; i < base.length; i += 1) out.push(base[i]);
        out.push(hero.collider());
        return out;
      },
    };
    const angles = [
      0, Math.PI / 2, -Math.PI / 2, Math.PI,
      Math.PI / 4, -Math.PI / 4, Math.PI * 0.75, -Math.PI * 0.75,
    ];
    const distances = [radius + 2.5, radius + 5, radius + 8, radius + 12];
    for (const distance of distances) {
      for (const angle of angles) {
        const heading = facing + angle;
        const x = origin.x + Math.sin(heading) * distance;
        const z = origin.z + Math.cos(heading) * distance;
        if (!blocked(x, z, radius, cols)) return { x, z };
      }
    }
    return null;
  }

  function removeCheatVehicles() {
    for (let i = world.vehicles.length - 1; i >= 0; i -= 1) {
      const vehicle = world.vehicles[i];
      if (!vehicle.cheat) continue;
      const index = world.colliders.indexOf(vehicle._aabb);
      if (index >= 0) world.colliders.splice(index, 1);
      vehicle.group.removeFromParent();
      vehicle.group.traverse((obj) => {
        if (obj.geometry) obj.geometry.dispose();
      });
      world.vehicles.splice(i, 1);
    }
    for (let i = vehicleHome.length - 1; i >= 0; i -= 1) {
      if (vehicleHome[i].vehicle.cheat) vehicleHome.splice(i, 1);
    }
  }

  function syncVehicleColliders() {
    for (const home of vehicleHome) removeVehicleCollider(home.vehicle);
    for (const home of vehicleHome) addVehicleCollider(home.vehicle);
  }

  function spawnCheatVehicle(type) {
    const origin = mode === 'drive' ? hero : player;
    const facing = mode === 'drive' ? hero.heading : player.heading;
    const size = vehicleFootprint(type);
    const radius = Math.max(size.length, size.width) / 2 + 0.4;
    const spot = findSpawnSpot(origin, facing, radius);
    if (!spot) {
      cheatStatus.textContent = t('cheatNoRoom');
      return;
    }
    const vehicle = world.spawnVehicle({
      x: spot.x,
      z: spot.z,
      heading: facing,
      type,
      color: VEHICLE_COLORS[type] ?? 0x8a8f92,
      driveable: true,
    });
    vehicle.cheat = true;
    addVehicleCollider(vehicle);
    vehicleHome.push({
      vehicle,
      x: vehicle.x,
      z: vehicle.z,
      heading: vehicle.heading,
      y: vehicle.y,
      pitch: vehicle.pitch,
      driveable: true,
    });
    cheatStatus.textContent = t('cheatSpawned', { vehicle: vehicleLabel(type) });
  }

  function fillCheatVehicles() {
    const selected = cheatSelect.value;
    cheatSelect.replaceChildren();
    for (const type of VEHICLE_TYPES) {
      const option = document.createElement('option');
      option.value = type;
      option.textContent = vehicleLabel(type);
      cheatSelect.append(option);
    }
    if (selected) cheatSelect.value = selected;
    cheatStatus.textContent = '';
  }

  function resetSession() {
    if (mode === 'drive') {
      scene.attach(player.group);
      setPose(player, 'stand');
      player.parts.leftLeg.visible = true;
      player.parts.rightLeg.visible = true;
    }
    mode = 'foot';
    setView('follow');
    approach = null;
    player.airborne = false;
    player.attack = 0;
    player.down = 0;
    player.dead = false;
    player.bleed = 0;
    player.hitVX = 0;
    player.hitVZ = 0;
    player.hitCool = 0;
    setPose(player, 'stand');
    blood.reset();
    removeCheatVehicles();
    // A car taken from traffic is not in vehicleHome; leave it parked where it
    // was instead of keeping it marked as driven with no collider.
    if (hero && !hero.cheat && !vehicleHome.some((home) => home.vehicle === hero)) {
      hero.traffic = false;
      hero.trafficIndex = undefined;
      hero.inUse = false;
      hero.speed = 0;
      hero.braking = false;
      clearKnock(hero);
      addVehicleCollider(hero);
    }
    for (const home of vehicleHome) {
      home.vehicle.inUse = false;
    }
    hero = vehicleHome.find((home) => home.driveable)?.vehicle ?? hero;
    placeOnFoot(player, spawn.x, spawn.z, spawn.heading);
    yaw = spawn.heading;
    pitch = 0.3;
    camReady = false;
    for (const home of vehicleHome) {
      home.vehicle.x = home.x;
      home.vehicle.z = home.z;
      home.vehicle.heading = home.heading;
      home.vehicle.y = home.y;
      home.vehicle.pitch = home.pitch;
      home.vehicle.speed = 0;
      home.vehicle.steer = 0;
      home.vehicle.braking = false;
      clearKnock(home.vehicle);
      home.vehicle.sync();
      home.vehicle.collider();
    }
    syncVehicleColliders();
    peds.forEach((ped, index) => {
      const home = pedHome[index];
      ped.index = 0;
      ped.dir = 1;
      ped.stun = 0;
      ped.down = 0;
      ped.dead = false;
      ped.bleed = 0;
      ped.hitVX = 0;
      ped.hitVZ = 0;
      ped.hitCool = 0;
      placeOnFoot(ped, home.x, home.z, home.heading);
      setPose(ped, 'stand');
    });
    crowd.reset();
    traffic.reset();
    props.reset();
    shocks.reset();
    input.release();
  }

  function openPause() {
    if (!started || paused) return;
    showPauseHome();
    paused = true;
    suppressEsc = true;
    document.exitPointerLock();
    pauseEl.classList.remove('hidden');
    // The menu takes the screen back: the pad goes, and the rotate prompt has
    // nothing to hide because the game is not running anyway.
    syncOrientation();
    input.release();
    setTimeout(() => {
      suppressEsc = false;
    }, 250);
  }

  function closePause() {
    if (!paused) return;
    paused = false;
    mapFromGame = false;
    pauseEl.classList.add('hidden');
    input.release();
    if (touchPad) {
      syncOrientation();
    } else if (LOOK_VIEWS.has(view)) {
      input.lock();
    }
  }

  function closeMap() {
    if (mapFromGame) closePause();
    else showPauseHome();
  }

  // The map hotkey works during play and while the map is up; elsewhere in the
  // pause menu it stays out of the way.
  function toggleMap() {
    if (!started || suppressEsc) return;
    if (!paused) {
      openPause();
      mapFromGame = true;
      showPage('pause', 'map');
      return;
    }
    if (currentPage().page === 'map') closeMap();
  }

  // The collider that would stop the car at this spot, if anything would.
  function carBlocker(vehicle, x, z) {
    // The height the car occupies, so a wall that only stands part way up a
    // slope can be ignored where the car passes below it. The car's own height
    // is not stored, so it is taken as the height of a tall van over the ground
    // it stands on, which covers every vehicle here.
    //
    // `ground` is the ground under the spot the car is moving to, and it is what
    // tells the lip of the hill from a wall: a car still on the hill has ground
    // under it as high as the lip, and drives off it; a car out over the drop
    // has only the street below, and the face of the cliff stops it reversing
    // back into the earth.
    //
    // The body's lowest point is where it is, not the ground under it: a car in
    // the air over the street below is above the cliff's face, not standing on
    // the street. Read as the lower of the two, a car flying out over the drop
    // was taken to fill the air from the street up, and the face of the cliff
    // stopped it in mid air.
    const here = world.terrain.heightAt(x, z);
    const low = vehicle.y ?? here;
    const span = {
      min: low,
      max: low + CAR_SPAN,
      ground: here,
      groundAt: world.terrain.heightAt,
      // Off the ground: the car is flying, and the face of the hill is under it
      // rather than in front of it.
      over: !!vehicle.airborne,
    };
    return vehicleBlockedBy(
      x,
      z,
      vehicle.heading,
      vehicle.length,
      vehicle.width,
      world.colliders,
      null,
      span,
    );
  }

  // A car that runs into street furniture does not bounce off it: the rubbish
  // bags, the hydrant and the dumpster are thrown out of the way instead. A
  // car that catches up with one that is still on the move shoves it along
  // rather than driving through it.
  //
  // `atX` and `atZ` are the place the car has driven to, which is where the
  // prop was found: the prop is put out of the way of that rectangle, not of
  // the one the car was in before it stepped.
  // Returns the share of the car's speed that is left, or null when there was
  // nothing to throw.
  function smashProp(vehicle, blocker, dt, atX, atZ) {
    if (!blocker || !blocker.prop) return null;
    const [vx, vz] = vehicleVelocity(vehicle);
    _mover.x = atX;
    _mover.z = atZ;
    _mover.y = vehicle.y ?? 0;
    _mover.heading = vehicle.heading;
    _mover.length = vehicle.length;
    _mover.width = vehicle.width;
    _mover.vehicle = vehicle;
    return props.knock(blocker.prop, vx, vz, _mover, dt);
  }

  function hitVehicleAt(vehicle, x, z) {
    const halfL = vehicle.length / 2;
    const halfW = vehicle.width / 2;
    for (const other of world.vehicles) {
      if (other === vehicle || other.group.visible === false) continue;
      if (obbHitsObb(
        x, z, vehicle.heading, halfL, halfW,
        other.x, other.z, other.heading, other.length / 2, other.width / 2,
      )) return other;
    }
    return null;
  }

  // Momentum transfer when the player's car runs into another car: the hit car
  // is shoved by the closing speed and mass ratio, and the player's car loses
  // speed in proportion to how heavy the other car is.
  // A car the player has run into. It is the same collision as any other two
  // cars, so it goes through the same code: push apart, exchange an impulse at
  // the corner they met at, turn both. What is particular to the player is that
  // their speed belongs to the wheel, so `applyBounce` and `spinVehicle` give
  // them their share as a change of speed and a nudge of the nose.
  function impactVehicle(other, dt) {
    bounceVehicles(hero, other, dt);
  }

  function vehicleVelocity(vehicle) {
    if (vehicle.traffic || (vehicle === hero && mode === 'drive')) {
      return [
        Math.sin(vehicle.heading) * (vehicle.speed || 0),
        Math.cos(vehicle.heading) * (vehicle.speed || 0),
      ];
    }
    return [vehicle.knockVX || 0, vehicle.knockVZ || 0];
  }

  // Apply a velocity change to any kind of car: the hero and traffic only
  // travel along their heading, free cars keep a world-space knock velocity.
  function applyBounce(vehicle, ix, iz) {
    const fx = Math.sin(vehicle.heading);
    const fz = Math.cos(vehicle.heading);
    const along = ix * fx + iz * fz;
    if (vehicle === hero && mode === 'drive') {
      vehicle.speed += along;
    } else if (vehicle.traffic) {
      vehicle.speed = THREE.MathUtils.clamp(vehicle.speed + along, 0, 14);
      vehicle.shoveX = THREE.MathUtils.clamp(
        vehicle.shoveX + (ix - fx * along) * 0.12, -1.2, 1.2,
      );
      vehicle.shoveZ = THREE.MathUtils.clamp(
        vehicle.shoveZ + (iz - fz * along) * 0.12, -1.2, 1.2,
      );
    } else {
      vehicle.knockVX += ix;
      vehicle.knockVZ += iz;
    }
    const jolt = Math.hypot(ix, iz) * 0.018;
    if (jolt > 0.01) {
      vehicle.bounce = Math.max(vehicle.bounce, Math.min(0.18, jolt));
    }
  }

  // Two cars that touch: push them apart, and exchange momentum where they met.
  //
  // This used to compare the two speeds along the line between their centres and
  // add a share of the closing speed to each. Three things were wrong with that,
  // and all three showed up as soon as two cars met:
  //
  //   - nothing moved them apart, so for the frame or two the code took to react
  //     they were inside each other, and a car pushed into a parked one could
  //     end up several tenths of a metre through it;
  //   - the line between the centres is not the line of contact. Two cars
  //     meeting corner to corner were pushed along a line neither of their sides
  //     lay on;
  //   - nothing turned them. A car hit on its corner should swing round it, and
  //     instead it was given a spin rate by hand, so it pirouetted on the spot.
  //
  // What is here is a collision between two bodies that have mass and a moment
  // of inertia. The contact gives a normal and a depth; the depth pushes them
  // apart in proportion to how light each one is, and the normal carries an
  // impulse that changes both their speeds and, because it is applied at the
  // point they met rather than at their middles, turns them both.
  //
  // The impulse is given once per contact, not once per frame. Two cars still
  // touching the frame after they met are separating, and an impulse every frame
  // of a long scrape spun them round and round - a car with its nose against
  // another's flank went round by more than a full turn.
  const RESTITUTION = 0.12;
  const contact = { nx: 0, nz: 0, depth: 0 };
  function bounceVehicles(a, b, dt) {
    if (!obbContact(
      a.x, a.z, a.heading, a.length / 2, a.width / 2,
      b.x, b.z, b.heading, b.length / 2, b.width / 2,
      contact,
    )) {
      // Apart again: the next touch is a new one and gets its own impulse.
      releaseContact(a, b);
      return;
    }

    const { nx, nz, depth } = contact;

    // Out of each other first, so that neither is left inside the other while
    // the impulse is worked out. A heavier car gives less ground. This runs
    // every frame of a contact, because it is what keeps them apart.
    const shareA = b.mass / (a.mass + b.mass);
    const shareB = a.mass / (a.mass + b.mass);
    moveApart(a, -nx * depth * shareA, -nz * depth * shareA);
    moveApart(b, nx * depth * shareB, nz * depth * shareB);

    if (touching(a, b)) return;
    rememberContact(a, b);

    // Where the impulse lands, as an offset from each car's own centre. That
    // offset crossed with the normal is the lever that turns the car: a force
    // through the middle of a car does not turn it, and one landing on a corner
    // does.
    const contactX = (a.x + b.x) / 2;
    const contactZ = (a.z + b.z) / 2;
    const leverA = (contactX - a.x) * nz - (contactZ - a.z) * nx;
    const leverB = (contactX - b.x) * nz - (contactZ - b.z) * nx;

    const [avx, avz] = vehicleVelocity(a);
    const [bvx, bvz] = vehicleVelocity(b);
    // The normal points from a towards b, so the two are closing when a is
    // moving along it faster than b is.
    const closing = (avx - bvx) * nx + (avz - bvz) * nz;
    if (closing <= 0) return;

    // The impulse two bodies exchange along a normal, with each one's resistance
    // to being spun by a force off its centre: `1/m + (r x n)^2 / I`.
    const spinA = leverA * leverA / Math.max(0.2, a.inertia);
    const spinB = leverB * leverB / Math.max(0.2, b.inertia);
    const j = ((1 + RESTITUTION) * closing)
      / (1 / a.mass + 1 / b.mass + spinA + spinB);

    // a is pushed back along the normal, b forward along it; `applyBounce` puts
    // it into whichever kind of body each car is.
    applyBounce(a, -nx * j / a.mass, -nz * j / a.mass);
    applyBounce(b, nx * j / b.mass, nz * j / b.mass);

    // And the turn, which is the impulse working about each car's own centre.
    spinVehicle(a, leverA * j / Math.max(0.2, a.inertia), dt);
    spinVehicle(b, -leverB * j / Math.max(0.2, b.inertia), dt);
  }

  // The pairs that have already exchanged an impulse and have not yet come
  // apart. A pair is remembered for a second at most, so a scrape that lasts
  // longer than that gets a second impulse rather than none at all.
  const recentContacts = new Map();
  const CONTACT_MEMORY = 1;
  function pairKey(a, b) {
    return a.id < b.id ? `${a.id}:${b.id}` : `${b.id}:${a.id}`;
  }
  function touching(a, b) {
    const at = recentContacts.get(pairKey(a, b));
    return at !== undefined && elapsed - at < CONTACT_MEMORY;
  }
  function rememberContact(a, b) {
    recentContacts.set(pairKey(a, b), elapsed);
  }
  function releaseContact(a, b) {
    recentContacts.delete(pairKey(a, b));
  }

  // Shoves a car a little, without changing where it is pointing, and leaves the
  // rest to the ground and the walls. The driven car is put back on the road it
  // is on; a parked one slides; a traffic car keeps to its lane and takes the
  // shove as an offset it eases out of.
  function moveApart(vehicle, ix, iz) {
    if (vehicle === hero && mode === 'drive') {
      vehicle.x += ix;
      vehicle.z += iz;
      vehicle.collider();
      return;
    }
    if (vehicle.traffic) {
      vehicle.shoveX = THREE.MathUtils.clamp(vehicle.shoveX + ix, -1.2, 1.2);
      vehicle.shoveZ = THREE.MathUtils.clamp(vehicle.shoveZ + iz, -1.2, 1.2);
      return;
    }
    vehicle.x += ix;
    vehicle.z += iz;
    vehicle.collider();
  }

  // Turns a car about its own centre, at a rate in radians per second.
  //
  // A car the player is driving is not turned by a crash: the wheel is theirs,
  // and a hit that spun it would take the steering away. It gets a nudge instead,
  // which the wheel steers back out of - enough to feel, not enough to fight.
  function spinVehicle(vehicle, rate, dt) {
    if (!rate) return;
    if (vehicle === hero && mode === 'drive') {
      vehicle.heading += rate * dt * 0.35;
      return;
    }
    if (vehicle.traffic) {
      vehicle.shoveYaw = THREE.MathUtils.clamp(vehicle.shoveYaw + rate * dt * 0.3, -0.28, 0.28);
      return;
    }
    vehicle.knockSpin = THREE.MathUtils.clamp((vehicle.knockSpin || 0) + rate, -3.5, 3.5);
  }

  // Parked and free cars slide from an impact, slowing on friction and
  // stopping against walls or other cars.
  // What a knocked car slides into: the world around it, without the car
  // itself. The driven car is not in the world list, so it is added back.
  const knockCols = {
    vehicle: null,
    near(x, z, radius) {
      const out = [];
      const base = nearby(world.colliders, x, z, radius);
      for (let i = 0; i < base.length; i += 1) {
        if (base[i] !== this.vehicle) out.push(base[i]);
      }
      if (hero && hero !== this.vehicle) out.push(hero.collider());
      return out;
    },
  };
  function knockCars(dt) {
    for (const vehicle of world.vehicles) {
      if (vehicle.traffic || (vehicle === hero && mode === 'drive')) continue;
      const vx = vehicle.knockVX;
      const vz = vehicle.knockVZ;
      const spin = vehicle.knockSpin;
      if (Math.abs(vx) < 0.01 && Math.abs(vz) < 0.01 && Math.abs(spin) < 0.01) {
        if (vehicle.speed !== 0) vehicle.speed = 0;
        continue;
      }
      knockCols.vehicle = vehicle;
      // Turn first, then move, so that a car swinging its tail out runs into
      // what the tail swings into rather than sliding through it.
      vehicle.heading += spin * dt;

      // The move is one axis at a time, so a car that is stopped by something
      // slides along it rather than stopping dead. Each axis that is blocked is
      // then separated, so nothing is left overlapping.
      const steps = [[vx * dt, 0], [0, vz * dt]];
      for (const [sx, sz] of steps) {
        if (sx === 0 && sz === 0) continue;
        const nx = vehicle.x + sx;
        const nz = vehicle.z + sz;
        const block = vehicleBlockedBy(
          nx, nz, vehicle.heading, vehicle.length, vehicle.width, knockCols, null,
        );
        if (!block) {
          vehicle.x = nx;
          vehicle.z = nz;
          continue;
        }
        const other = hitVehicleAt(vehicle, nx, nz);
        if (other) {
          bounceVehicles(vehicle, other, dt);
        } else {
          const keep = smashProp(vehicle, block, dt, nx, nz);
          if (keep === null) {
            if (sx) vehicle.knockVX = -vx * 0.25;
            if (sz) vehicle.knockVZ = -vz * 0.25;
            vehicle.bounce = Math.max(vehicle.bounce, 0.06);
          } else {
            vehicle.x = nx;
            vehicle.z = nz;
            if (sx) vehicle.knockVX *= keep;
            if (sz) vehicle.knockVZ *= keep;
          }
        }
      }

      // Sliding on its own tyres, not on ice. The friction that stops a knocked
      // car is the ground's, and a heavy one stops sooner: the same shove moves
      // a hatchback much further than a bus.
      const rub = Math.exp(-(1.9 + vehicle.mass * 0.16) * dt);
      vehicle.knockVX *= rub;
      vehicle.knockVZ *= rub;
      vehicle.knockSpin *= Math.exp(-2.6 * dt);
      if (Math.hypot(vehicle.knockVX, vehicle.knockVZ) < 0.05) {
        vehicle.knockVX = 0;
        vehicle.knockVZ = 0;
      }
      if (Math.abs(vehicle.knockSpin) < 0.03) vehicle.knockSpin = 0;
      const along = Math.sin(vehicle.heading) * vehicle.knockVX
        + Math.cos(vehicle.heading) * vehicle.knockVZ;
      vehicle.speed = Math.abs(along) > 0.15 ? along : 0;
      settleOnGround(world.terrain, vehicle, dt);
      vehicle.collider();
    }
  }

  // A car that has already overlapped someone keeps them inside, because
  // moveCircle refuses every step that is still blocked. Push them out to the
  // nearest edge, unless that edge is a wall.
  function separatePeople() {
    const ignore = mode === 'foot' ? (approach?.vehicle ?? null) : null;
    // A body the engine is holding stays where the engine put it.
    if (mode === 'foot' && !player.ragdoll) separateBody(player, player.radius, ignore);
    for (let i = 0; i < peds.length; i++) {
      if (peds[i].ragdoll) continue;
      separateBody(peds[i], peds[i].radius, null);
    }
    const slots = crowd.positions();
    for (let i = 0; i < slots.length; i++) {
      const slot = slots[i];
      if (slot.actor?.ragdoll) continue;
      if (!separateBody(slot, slot.radius || 0.36, null) || !slot.actor) continue;
      // Shoved out of a car sideways only: their feet stay where the ground
      // and gravity put them.
      slot.actor.x = slot.x;
      slot.actor.z = slot.z;
      slot.actor.group.position.set(slot.x, slot.actor.group.position.y, slot.z);
    }
  }

  function separateBody(body, radius, ignore) {
    let x = body.x;
    let z = body.z;
    let changed = false;
    for (let pass = 0; pass < 3; pass += 1) {
      for (let i = 0; i < world.vehicles.length; i++) {
        const vehicle = world.vehicles[i];
        if (vehicle === ignore || vehicle.group.visible === false) continue;
        const [vvx, vvz] = vehicleVelocity(vehicle);
        if (Math.hypot(vvx, vvz) >= BUMP_SPEED) continue;
        const exits = circleExitsFromObb(
          x,
          z,
          radius,
          vehicle.x,
          vehicle.z,
          vehicle.heading,
          vehicle.length / 2,
          vehicle.width / 2,
        );
        if (!exits) continue;
        let freed = null;
        for (let edge = 0; edge < exits.length; edge += 1) {
          const candidate = exits[edge];
          if (!blocked(candidate.x, candidate.z, radius, staticCols)) {
            freed = candidate;
            break;
          }
        }
        if (!freed) continue;
        x = freed.x;
        z = freed.z;
        changed = true;
      }
    }
    if (!changed) return false;
    body.x = x;
    body.z = z;
    if (body.group) {
      // Shoved sideways, not lifted or dropped: the feet keep the height they
      // had, and the next step of the ground under them decides it.
      body.group.position.set(x, body.group.position.y, z);
    }
    return true;
  }

  function eachPerson() {
    const list = [];
    if (mode === 'foot') list.push({ body: player, actor: player, radius: player.radius });
    for (let i = 0; i < peds.length; i++) {
      list.push({ body: peds[i], actor: peds[i], radius: peds[i].radius });
    }
    const slots = crowd.positions();
    for (let i = 0; i < slots.length; i++) {
      const slot = slots[i];
      if (!slot.actor) continue;
      list.push({ body: slot, actor: slot.actor, radius: slot.radius || 0.36 });
    }
    return list;
  }

  function syncPerson(body, actor) {
    actor.x = body.x;
    actor.z = body.z;
    actor.heading = body.heading;
    // `y` is where the feet are, in the same units as the ground: a person who
    // has jumped or stepped off a bank is above it until they come down.
    actor.y = body.y ?? world.ground(body.x, body.z);
    actor.airborne = !!body.airborne;
    if (actor.group) {
      actor.group.position.set(body.x, actor.y, body.z);
      actor.group.rotation.y = body.heading;
    }
  }

  // The car a person is standing on, if any: the one whose deck is what their
  // feet are resting on.
  //
  // A car that drives off carries whoever is on its roof. The ground under a
  // walker is read from where the cars are now, so without this the walker would
  // be left standing on the roof's old position and step down onto the street as
  // the car pulled away. What is carried is the car's own movement since the last
  // frame, added to the walker's position: they keep their footing on it, and
  // keep it while it turns.
  //
  // `body.onCar` is where the car was when it was last carried, so the next
  // frame knows how far it has moved. A walker who steps off is simply not on a
  // deck any more, and the record is dropped.
  function carryOnCar(body) {
    let on = null;
    let best = 0;
    for (const vehicle of world.vehicles) {
      if (vehicle.group.visible === false) continue;
      const deck = vehicle.deckAt(body.x, body.z);
      if (deck === null || deck === undefined) continue;
      if (body.y === undefined || body.y < deck - 0.35) continue;
      if (deck > best) { best = deck; on = vehicle; }
    }
    if (!on) {
      body.onCar = null;
      return;
    }
    const last = body.onCar && body.onCar.vehicle === on ? body.onCar : null;
    if (last) {
      // Where the car has moved to, in the walker's own frame.
      const movedX = on.x - last.x;
      const movedZ = on.z - last.z;
      const turn = on.heading - last.heading;
      if (movedX || movedZ || turn) {
        const cos = Math.cos(turn);
        const sin = Math.sin(turn);
        const rx = body.x - last.x;
        const rz = body.z - last.z;
        body.x = on.x + rx * cos + rz * sin;
        body.z = on.z + (rz * cos - rx * sin);
        body.heading += turn;
      }
    }
    body.onCar = { vehicle: on, x: on.x, z: on.z, heading: on.heading };
  }

  // Follows the ground under one person: the fall off a bank, the arc of a
  // jump, the step down a kerb, and the top of a car they are standing on.
  // Every person goes through here, so nobody is put on the ground by hand and
  // nobody teleports down a hillside.
  //
  // The engine owns a body that has been knocked down, so a person who is a
  // ragdoll is left to it.
  function settlePerson(body, actor, dt) {
    if (actor?.ragdoll) return;
    carryOnCar(body);
    placePerson(body, groundUnder, dt);
    syncPerson(body, actor ?? body);
  }

  function respawnPlayer() {
    player.dead = false;
    player.down = 0;
    player.bleed = 0;
    player.airborne = false;
    player.hitVX = 0;
    player.hitVZ = 0;
    player.hitCool = 0;
    approach = null;
    releaseRagdoll(player);
    setPose(player, 'stand');
    placeOnFoot(player, spawn.x, spawn.z, spawn.heading);
    flash = { text: t('wasted'), timer: 2.4 };
  }

  function endChat(body) {
    if (!body.chatPartner) return;
    const partner = body.chatPartner;
    body.chatPartner = null;
    body.idle = 0;
    if (partner.chatPartner === body) partner.chatPartner = null;
  }

  // A car transfers momentum to whoever it touches: the person is launched
  // along the car's travel direction by the closing speed, and the outcome
  // (nudge, knockdown or death) scales with the impact and the car's mass.
  function crushPeople(dt) {
    const people = eachPerson();
    for (let v = 0; v < world.vehicles.length; v += 1) {
      const vehicle = world.vehicles[v];
      if (vehicle.group.visible === false) continue;
      const [vx, vz] = vehicleVelocity(vehicle);
      const carSpeed = Math.hypot(vx, vz);
      if (carSpeed < BUMP_SPEED) continue;
      const dirX = vx / carSpeed;
      const dirZ = vz / carSpeed;
      const halfL = Math.max(0.6, vehicle.length / 2 - PERSON_HIT_INSET);
      const halfW = Math.max(0.6, vehicle.width / 2 - PERSON_HIT_INSET);
      let slowed = false;
      for (let p = 0; p < people.length; p += 1) {
        const { body, actor, radius } = people[p];
        if ((body.hitCool || 0) > 0) continue;
        if (!obbHitsCircle(vehicle.x, vehicle.z, vehicle.heading, halfL, halfW, body.x, body.z, radius)) {
          continue;
        }
        const dx = body.x - vehicle.x;
        const dz = body.z - vehicle.z;
        const dist = Math.hypot(dx, dz) || 1;
        // Glancing hits still move the person, just less than head-on ones.
        const along = Math.max(0.4, (dx / dist) * dirX + (dz / dist) * dirZ);
        const impact = carSpeed * along;
        if (impact < BUMP_SPEED) continue;
        // How hard the body was hit, scaled by what hit it: a bus at walking
        // pace is a great deal worse than a hatchback at the same speed. The
        // divisor is the weight of an ordinary car, so a sedan hitting at a
        // given speed is the case the thresholds were tuned on.
        const severity = impact * Math.sqrt(vehicle.mass / 1.9);
        const impulse = impact * (vehicle.mass / (vehicle.mass + PERSON_MASS)) * 0.7;
        body.hitVX = dirX * Math.min(12, impulse / PERSON_MASS);
        body.hitVZ = dirZ * Math.min(12, impulse / PERSON_MASS);
        body.hitCool = 0.35;
        body.heading = Math.atan2(dirX, dirZ);
        if (body === player) {
          body.vy = 0;
          body.airborne = false;
        }
        if (severity >= DOWN_SPEED) {
          // Fling them off the ground; a fast car throws them much farther.
          // The body is given a vertical speed and left to gravity, so it comes
          // down wherever the ground under it has got to - which off the edge
          // of the hill is not where it was hit.
          body.vy = Math.min(9, impact * 0.6);
          body.airborne = body.vy > 0;
        }
        // The car rocks as it runs over the body.
        const sideHit = (dx * Math.cos(vehicle.heading)
          - dz * Math.sin(vehicle.heading)) / dist;
        vehicle.bounce = Math.max(
          vehicle.bounce, Math.min(0.2, 0.02 + impact * 0.01),
        );
        vehicle.roll = Math.max(
          -0.1, Math.min(0.1, vehicle.roll - sideHit * 0.07),
        );
        if (!slowed) {
          slowed = true;
          const loss = severity >= KILL_SPEED ? 0.85 : 0.94;
          if (vehicle.traffic || (vehicle === hero && mode === 'drive')) {
            vehicle.speed *= loss;
          } else {
            vehicle.knockVX *= loss;
            vehicle.knockVZ *= loss;
          }
        }
        const y = world.ground(body.x, body.z);
        if (body.dead) {
          if ((body.bleed || 0) <= 0) {
            blood.spill(body.x, body.z, y, true);
            body.bleed = 0.45;
          }
        } else {
          if (severity >= KILL_SPEED) {
            body.dead = true;
            body.down = body === player ? 3.6 : 1;
          } else if (severity >= DOWN_SPEED) {
            body.dead = false;
            body.down = 6.5;
          }
          if (severity >= DOWN_SPEED) {
            // The body goes down for real: the engine takes it from here.
            if (!actor.ragdoll) {
              startRagdoll(actor, {
                x: body.x,
                z: body.z,
                groundY: world.ground(body.x, body.z),
                // The ground the body falls onto is the ground everything
                // else stands on, tilted the way the ground leans there.
                normal: world.terrain.normalAt(body.x, body.z),
                vx: body.hitVX,
                vy: body.vy,
                vz: body.hitVZ,
                colliders: world.colliders,
              });
            }
            endChat(body);
            blood.spill(body.x, body.z, y, severity >= KILL_SPEED);
            body.bleed = severity >= KILL_SPEED ? 0.3 : 0.65;
            if (body === player) approach = null;
          }
        }
        syncPerson(body, actor);
      }
    }
  }

  function unclipPeople() {
    const people = eachPerson();
    for (let pass = 0; pass < 2; pass += 1) {
      for (let i = 0; i < people.length; i += 1) {
        for (let j = i + 1; j < people.length; j += 1) {
          const a = people[i];
          const b = people[j];
          // The engine decides where a body that is on the ground lies.
          if (a.actor.ragdoll || b.actor.ragdoll) continue;
          let dx = b.body.x - a.body.x;
          let dz = b.body.z - a.body.z;
          const min = a.radius + b.radius;
          let dist = Math.hypot(dx, dz);
          if (dist >= min) continue;
          if (dist < 0.0001) {
            dx = 1;
            dz = 0;
            dist = 1;
          }
          const push = (min - dist) / 2;
          const nx = dx / dist;
          const nz = dz / dist;
          const ax = a.body.x - nx * push;
          const az = a.body.z - nz * push;
          const bx = b.body.x + nx * push;
          const bz = b.body.z + nz * push;
          if (!blocked(ax, az, a.radius, staticCols)) {
            a.body.x = ax;
            a.body.z = az;
          }
          if (!blocked(bx, bz, b.radius, staticCols)) {
            b.body.x = bx;
            b.body.z = bz;
          }
        }
      }
    }
    for (let i = 0; i < people.length; i += 1) {
      const { body, actor } = people[i];
      // Pushed apart sideways only: where their feet are is decided by the
      // ground and by gravity, not by the shove.
      actor.x = body.x;
      actor.z = body.z;
      if (actor.group) actor.group.position.set(body.x, actor.group.position.y, body.z);
    }
  }

  function tickBodies(dt) {
    const people = eachPerson();
    for (let i = 0; i < people.length; i += 1) {
      const { body, actor } = people[i];
      if (body.hitCool > 0) body.hitCool = Math.max(0, body.hitCool - dt);
      // While the engine has the body, it owns where the person is: the flat
      // sliding below would fight it.
      const ragg = actor.ragdoll;
      if (ragg) {
        body.x = ragg.x;
        body.z = ragg.z;
        body.hitVX = 0;
        body.hitVZ = 0;
        syncPerson(body, actor);
      }
      const hvx = body.hitVX || 0;
      const hvz = body.hitVZ || 0;
      if (Math.abs(hvx) > 0.05 || Math.abs(hvz) > 0.05) {
        const next = moveCircle(
          body.x, body.z, hvx * dt, hvz * dt,
          body.radius || 0.36, staticCols,
        );
        body.x = next.x;
        body.z = next.z;
        const damp = Math.exp(-3.4 * dt);
        body.hitVX = hvx * damp;
        body.hitVZ = hvz * damp;
        if (Math.hypot(body.hitVX, body.hitVZ) < 0.12) {
          body.hitVX = 0;
          body.hitVZ = 0;
        }
      }
      // Where the feet are. Everyone who is not in the engine's hands is put
      // through the same rule once a frame, after they have walked, been
      // shoved or been thrown: gravity takes them down, the ground catches
      // them, and only the ground falling away faster than they could fall
      // leaves them in the air.
      settlePerson(body, actor, dt);
      if (!body.dead && !(body.down > 0)) continue;
      if (body.bleed > 0) body.bleed -= dt;
      else {
        blood.drip(body.x, body.z, world.ground(body.x, body.z));
        body.bleed = body.dead ? 0.42 : 0.85;
      }
      if (body.dead) {
        if (body === player) {
          body.down -= dt;
          if (body.down <= 0) respawnPlayer();
        }
        continue;
      }
      body.down -= dt;
      if (body.down <= 0) {
        body.down = 0;
        body.bleed = 0;
        // The body may still be falling: let it land before it gets up.
        releaseRagdoll(actor);
        setPose(actor, 'getup');
      }
    }
  }

  function personHit(person) {
    let hit = person.hit;
    if (!hit) {
      hit = { circle: true, x: 0, z: 0, radius: 0.36 };
      person.hit = hit;
    }
    hit.x = person.x;
    hit.z = person.z;
    hit.radius = person.radius || 0.36;
    return hit;
  }

  function neighborBodies() {
    scratch.length = 0;
    if (mode === 'foot') scratch.push(player);
    for (let i = 0; i < peds.length; i++) scratch.push(peds[i]);
    return scratch;
  }

  // The height a person's feet stand at, which is the ground or the top of a
  // car, whichever is higher.
  //
  // A car is something to stand on as well as something to walk round. Its
  // bonnet is about a metre up and its roof about one and three quarters, so a
  // jump from the street reaches the bonnet and a jump from the bonnet reaches
  // the roof. What makes that work is that the car's top is read as *ground*:
  // the walker's own footing puts them on it, they step off it when they walk
  // past the edge, and the step down is a step rather than a fall.
  function groundUnder(x, z) {
    let best = world.ground(x, z);
    for (const vehicle of world.vehicles) {
      if (vehicle.group.visible === false) continue;
      const deck = vehicle.deckAt(x, z);
      if (deck !== null && deck !== undefined && deck > best) best = deck;
    }
    return best;
  }

  // The colliders one body has to avoid: the world around it, the driven car
  // and the people it should not walk through. The answer is per point, so a
  // body only ever looks at the colliders near where it stands.
  function collidersFor(includeHero, ignore, ignorePerson) {
    const skip = ignore ? ignore._aabb : null;
    return {
      near(x, z, radius) {
        const out = [];
        const base = nearby(world.colliders, x, z, radius);
        for (let i = 0; i < base.length; i += 1) {
          if (base[i] !== skip) out.push(base[i]);
        }
        if (includeHero && hero && hero !== ignore && !world.colliders.includes(hero._aabb)) {
          out.push(hero.collider());
        }
        if (mode === 'foot' && player !== ignorePerson) out.push(personHit(player));
        for (let i = 0; i < peds.length; i++) {
          if (peds[i] !== ignorePerson) out.push(personHit(peds[i]));
        }
        const slots = crowd.positions();
        for (let i = 0; i < slots.length; i++) {
          if (slots[i] !== ignorePerson) out.push(personHit(slots[i]));
        }
        return out;
      },
    };
  }

  function enterCar() {
    mode = 'drive';
    player.airborne = false;
    player.vy = 0;
    player.attack = 0;
    hero.group.attach(player.group);
    // The NPC who was behind the wheel gives up the seat to the player.
    if (hero.driver) hero.driver.visible = false;
    // The character takes the seat of whichever vehicle it gets into, so it
    // sits on the cushion of that vehicle instead of in mid air.
    player.group.position.set(hero.seat.hip.x, hero.seat.hip.y, hero.seat.hip.z);
    player.group.rotation.set(0, 0, 0);
    setPose(player, 'sit');
    // The legs are inside the car bodywork, where the floor would cut them
    // off, so they are left out while the character drives.
    player.parts.leftLeg.visible = false;
    player.parts.rightLeg.visible = false;
    hero.speed = 0;
    if (view === 'first') {
      yaw = hero.heading;
      pitch = 0.06;
    }
    input.release();
  }

  function beginEnter(vehicle) {
    approach = null;
    activateHero(vehicle);
    enterCar();
  }

  function exitCar() {
    const vehicle = hero;
    const spots = [
      sideSpot(vehicle, -1),
      sideSpot(vehicle, 1),
      {
        x: vehicle.x - Math.sin(vehicle.heading) * (vehicle.sideExtent() + player.radius + 0.35),
        z: vehicle.z - Math.cos(vehicle.heading) * (vehicle.sideExtent() + player.radius + 0.35),
      },
    ];
    const cols = world.colliders;
    let spot = spots[0];
    for (const candidate of spots) {
      if (!blocked(candidate.x, candidate.z, player.radius, cols)) {
        spot = candidate;
        break;
      }
    }
    scene.attach(player.group);
    mode = 'foot';
    player.airborne = false;
    player.vy = 0;
    player.attack = 0;
    player.x = spot.x;
    player.z = spot.z;
    player.heading = Math.atan2(vehicle.x - spot.x, vehicle.z - spot.z);
    // Stepping out of a car puts the feet on the ground beside it, and does not
    // drop the character from the height of the seat: the car may be on a
    // slope, and the ground under the door is what the feet stand on.
    player.y = world.ground(spot.x, spot.z);
    player.groundY = player.y;
    player.vy = 0;
    player._px = spot.x;
    player._pz = spot.z;
    player.group.position.set(spot.x, player.y, spot.z);
    player.group.rotation.set(0, player.heading, 0);
    setPose(player, 'stand');
    player.parts.leftLeg.visible = true;
    player.parts.rightLeg.visible = true;
    vehicle.speed = 0;
    vehicle.braking = false;
    // The parked car becomes solid again once the character is out.
    addVehicleCollider(vehicle);
    vehicle.inUse = false;
    input.release();
  }

  function moveYaw() {
    if (view === 'top') return Math.PI;
    if (view === 'iso') return Math.PI * 0.75;
    return yaw;
  }

  // The player's body, as the height range it fills: from their feet to the top
  // of their head.
  //
  // This is what lets them step off a bank and hop up onto one: a wall that
  // stands below their feet is a wall they are already above, and a wall they
  // have jumped above is one they can pass.
  //
  // The feet are where they are, but only as high as the jump they are on could
  // have lifted them. Read at face value, a jump raised the feet a metre and a
  // bit, and every wall lower than the arc stopped counting the moment the arc
  // passed it: the player went through sideways and came down on the far side,
  // which on the hill is ground metres above the street they jumped from.
  //
  // `groundAt` is the ground where the body is going, not where it is: a lip is
  // a wall to somebody coming at it from the street and is the ground under
  // somebody already on the hill, and which of those they are is decided by the
  // spot being tested.
  function playerSpan() {
    const here = groundUnder(player.x, player.z);
    // The highest the feet can get from here: the ground this jump started from
    // plus what a jump reaches. Standing still, that is a jump's height above
    // where they are, which is what lets them hop onto a kerb or a car's bonnet;
    // mid jump it is the same number, because the jump started from the same
    // ground.
    const reach = (player.takeoffY ?? here) + JUMP_REACH;
    const feet = Math.max(here, Math.min(player.y ?? here, reach));
    return { min: feet, max: feet + BODY_SPAN, reach, groundAt: groundUnder };
  }

  function updateJump(dt) {
    // A jump is a vertical speed given to the feet, not a height carried above
    // the ground: the ground is left behind, so a jump off a bank lands at the
    // bottom of the bank and not on top of the ground under the jump.
    if (input.consume('brake') && !player.airborne) {
      player.airborne = true;
      player.vy = JUMP_SPEED;
      // The ground it was made from. What the jump can carry the player over is
      // measured from here, not from wherever the arc happens to be.
      player.takeoffY = groundUnder(player.x, player.z);
    }
  }

  function strike() {
    crowd.hit(player.x, player.z, player.heading, ATTACK_RANGE);
    const fx = Math.sin(player.heading);
    const fz = Math.cos(player.heading);
    for (const ped of peds) {
      const dx = ped.x - player.x;
      const dz = ped.z - player.z;
      const dist = Math.hypot(dx, dz);
      if (dist > ATTACK_RANGE) continue;
      if (dist > 0.01 && (dx * fx + dz * fz) / dist < 0.2) continue;
      ped.stun = 1.1;
      const len = dist || 1;
      ped.stunX = dx / len;
      ped.stunZ = dz / len;
    }
  }

  function updateWalk(dt, time) {
    const face = moveYaw();
    const fx = Math.sin(face);
    const fz = Math.cos(face);
    const rx = -Math.cos(face);
    const rz = Math.sin(face);
    // Both sources are read in the camera's frame: forward is the stick's up
    // and W, right is its right and D. A key is a steady walk, a full push of
    // the stick is a run, and a half push walks at the pace of the thumb.
    const stickMag = Math.min(1, Math.hypot(input.stickX, input.stickY));
    const forward = input.keysY + input.stickY;
    const right = input.keysX + input.stickX;
    const len = Math.hypot(forward, right);
    let speed = 0;
    let ix = 0;
    let iz = 0;
    if (len > 0.05) {
      ix = (fx * forward + rx * right) / len;
      iz = (fz * forward + rz * right) / len;
      if (input.keysX !== 0 || input.keysY !== 0) speed = input.run ? 6.8 : 3.35;
      if (stickMag > 0.02) {
        speed = Math.max(speed, 3.35 + (6.8 - 3.35) * Math.pow(stickMag, 1.6));
      }
      const target = Math.atan2(ix, iz);
      let delta = target - player.heading;
      while (delta > Math.PI) delta -= Math.PI * 2;
      while (delta < -Math.PI) delta += Math.PI * 2;
      player.heading += delta * (1 - Math.pow(0.0008, dt));
      player.group.rotation.y = player.heading;
    }
    const step = moveCircle(
      player.x, player.z, ix * speed * dt, iz * speed * dt,
      player.radius, collidersFor(true, null, player), playerSpan(),
    );
    player.x = step.x;
    player.z = step.z;
    animateActor(player, speed, time, dt);
  }

  // Walks to the nearer side of the vehicle. The body stays solid, so the
  // character goes around it instead of through it.
  function updateApproach(dt, time) {
    const target = approach;
    const spot = approachSpot(target.vehicle, target.side);
    target.side = spot.side;
    target.x = spot.x;
    target.z = spot.z;
    const dx = target.x - player.x;
    const dz = target.z - player.z;
    const dist = Math.hypot(dx, dz);
    if (dist < 0.55) {
      beginEnter(target.vehicle);
      return;
    }
    const speed = 4.4;
    const step = moveCircle(
      player.x,
      player.z,
      (dx / dist) * speed * dt,
      (dz / dist) * speed * dt,
      player.radius,
      collidersFor(true, null, player),
      playerSpan(),
    );
    player.x = step.x;
    player.z = step.z;
    player.heading = Math.atan2(dx, dz);
    player.group.rotation.y = player.heading;
    animateActor(player, speed, time, dt);
    target.timer += dt;
    if (target.timer > 8) {
      approach = null;
      flash = { text: t('approachFail'), timer: 1.6 };
    }
  }

  function updateFoot(dt, time) {
    if (player.dead || player.down > 0 || player.pose === 'getup') {
      input.consume('attack');
      input.consume('interact');
      approach = null;
      if (!player.dead && player.down <= 0) animateActor(player, 0, time, dt);
      return;
    }
    updateJump(dt);
    if (player.attack > 0) player.attack = Math.max(0, player.attack - dt);
    if (input.consume('attack') && player.attack <= 0 && !player.airborne) {
      player.heading = moveYaw();
      player.group.rotation.y = player.heading;
      player.attack = ATTACK_TIME;
      strike();
    }

    if (approach && (input.w || input.a || input.s || input.d || player.airborne)) approach = null;
    if (approach) {
      updateApproach(dt, time);
    } else {
      updateWalk(dt, time);
    }

    if (input.consume('interact') && !player.airborne) {
      if (approach) {
        approach = null;
      } else {
        const target = findEnterableVehicle(player.x, player.z);
        if (target) {
          const spot = approachSpot(target);
          if (Math.hypot(spot.x - player.x, spot.z - player.z) < 0.7) {
            beginEnter(target);
          } else {
            approach = { vehicle: target, x: spot.x, z: spot.z, side: spot.side, timer: 0 };
          }
          input.release();
        } else {
          flash = { text: t('noVehicle'), timer: 1.6 };
        }
      }
    }
  }

  function updateDrive(dt) {
    // Both inputs are continuous now: a thumb on the stick can feather the
    // throttle or hold a shallow turn, while a key is still the full push.
    const throttle = input.throttle;
    // heading 0 points the nose toward +Z, so a right turn must decrease heading.
    const steerInput = input.steer;
    // The pedal in a car is the reverse, and the reverse is the brake: a
    // negative throttle takes speed off while the car is rolling forward, and
    // backs it up once it has stopped. The foot brake is a separate key (space
    // on a keyboard, the jump key on a pad), and it only ever scrubs speed off
    // and stops at zero rather than pushing the car the other way.
    hero.braking = input.brake && Math.abs(hero.speed) > 0.2;
    // The engine and the pedal are the car's own: a sports car reaches its
    // throttle much harder than a bus does, and stops harder too.
    const accel = throttle > 0 ? hero.accel : hero.accel * 0.79;
    hero.speed += throttle * accel * dt;
    if (hero.braking) {
      const drop = hero.brake * dt;
      hero.speed = Math.abs(hero.speed) <= drop ? 0 : hero.speed - Math.sign(hero.speed) * drop;
    }
    // The ground under the car decides how much of the engine's push it keeps,
    // and how much speed it can reach at all. A surface that drags holds the
    // car back in proportion to how fast it is going, which is what makes sand
    // feel heavy: it is easy to creep along and hard to get any speed up.
    const ground = surfaceFeel(hero.x, hero.z);
    const grip = ground.grip;
    // 1 on a road, so the numbers below are the ones the game was tuned on.
    const surf = ground.drag;
    const coasting = Math.abs(throttle) < 0.05;
    const drag = (coasting ? 2.1 : 0.35) * surf;
    hero.speed -= Math.sign(hero.speed) * drag * dt;
    // The extra bite of a loose surface, taken out in proportion to speed.
    const slow = (surf - 1) * 0.16;
    if (slow > 0) hero.speed -= hero.speed * slow * dt;
    if (coasting && !hero.braking && Math.abs(hero.speed) < 0.18) hero.speed = 0;
    hero.speed = THREE.MathUtils.clamp(hero.speed, -hero.reverse, hero.maxSpeed);

    const rolling = Math.abs(hero.speed) > 0.25;
    const speedFactor = THREE.MathUtils.clamp(Math.abs(hero.speed) / 2.4, 0, 1);
    // The wheels bite less on sand, so the same steering input turns the car
    // less: it ploughs on the way it was going instead of carving.
    const high = 1 / (1 + Math.abs(hero.speed) * 0.045);
    if (rolling) {
      hero.heading += steerInput * hero.turn * speedFactor * high * grip
        * (hero.speed >= 0 ? 1 : -1) * dt;
    }
    hero.steer = steerInput * 0.38;
    // Keep the first-person view pointed down the road; mouse look drifts back.
    if (view === 'first' && Math.abs(hero.speed) > 0.4) {
      let delta = hero.heading - yaw;
      while (delta > Math.PI) delta -= Math.PI * 2;
      while (delta < -Math.PI) delta += Math.PI * 2;
      yaw += delta * (1 - Math.pow(0.12, dt));
    }

    const vx = Math.sin(hero.heading) * hero.speed;
    const vz = Math.cos(hero.heading) * hero.speed;
    const nx = hero.x + vx * dt;
    const nz = hero.z + vz * dt;
    let hitCar = null;
    const blockX = carBlocker(hero, nx, hero.z);
    if (!blockX) hero.x = nx;
    else {
      hitCar = hitVehicleAt(hero, nx, hero.z);
      if (!hitCar) {
        const keep = smashProp(hero, blockX, dt, nx, hero.z);
        if (keep === null) {
          hero.speed *= -0.22;
          hero.bounce = Math.max(hero.bounce, 0.08);
        } else {
          // The furniture is out of the way, so the car drives on through it.
          hero.x = nx;
          hero.speed *= keep;
          hero.bounce = Math.max(hero.bounce, 0.05);
        }
      }
    }
    const blockZ = carBlocker(hero, hero.x, nz);
    if (!blockZ) hero.z = nz;
    else {
      const car = hitVehicleAt(hero, hero.x, nz);
      if (car) hitCar = car;
      else if (!hitCar) {
        const keep = smashProp(hero, blockZ, dt, hero.x, nz);
        if (keep === null) {
          hero.speed *= -0.22;
          hero.bounce = Math.max(hero.bounce, 0.08);
        } else {
          hero.z = nz;
          hero.speed *= keep;
          hero.bounce = Math.max(hero.bounce, 0.05);
        }
      }
    }
    if (hitCar) impactVehicle(hitCar, dt);
    hero.collider();

    settleOnGround(world.terrain, hero, dt);

    // Only leave the car once it is slow enough, but keep the key pending so
    // a press while moving fast still works once the car has slowed down.
    if (Math.abs(hero.speed) < 2.5 && input.consume('interact')) exitCar();
  }

  // A moving car heading straight at this point, if any.
  function threatAt(x, z) {
    for (const vehicle of world.vehicles) {
      const speed = Math.abs(vehicle.speed ?? 0);
      if (speed < 2.5) continue;
      const dx = x - vehicle.x;
      const dz = z - vehicle.z;
      if (Math.hypot(dx, dz) > 6.5) continue;
      const dir = Math.sign(vehicle.speed) || 1;
      const fx = Math.sin(vehicle.heading) * dir;
      const fz = Math.cos(vehicle.heading) * dir;
      if (dx * fx + dz * fz <= 0.1) continue;
      if (Math.abs(dx * fz - dz * fx) > 3.1) continue;
      return vehicle;
    }
    return null;
  }

  function updatePeds(dt, time) {
    for (const ped of peds) {
      if (ped.dead || ped.down > 0 || ped.pose === 'getup') {
        ped.group.rotation.y = ped.heading;
        if (!ped.dead && ped.down <= 0) animateActor(ped, 0, time, dt);
        continue;
      }
      if (ped.stun > 0) {
        ped.stun -= dt;
        const run = 4.2;
        const next = moveCircle(
          ped.x,
          ped.z,
          ped.stunX * run * dt,
          ped.stunZ * run * dt,
          ped.radius,
          collidersFor(true, null, ped),
        );
        ped.x = next.x;
        ped.z = next.z;
        ped.heading = Math.atan2(ped.stunX, ped.stunZ);
        ped.group.rotation.y = ped.heading;
        animateActor(ped, run, time + ped.x, dt);
        continue;
      }

      const danger = threatAt(ped.x, ped.z);
      if (danger) {
        const ax = ped.x - danger.x;
        const az = ped.z - danger.z;
        const len = Math.hypot(ax, az) || 1;
        const run = 4.2;
        const next = moveCircle(
          ped.x,
          ped.z,
          (ax / len) * run * dt,
          (az / len) * run * dt,
          ped.radius,
          collidersFor(true, null, ped),
        );
        ped.x = next.x;
        ped.z = next.z;
        ped.heading = Math.atan2(ax / len, az / len);
        ped.group.rotation.y = ped.heading;
        animateActor(ped, run, time + ped.x, dt);
        continue;
      }

      const target = ped.path[ped.index];
      let dx = target.x - ped.x;
      let dz = target.z - ped.z;
      let dist = Math.hypot(dx, dz);
      if (dist < 0.4) {
        ped.index += ped.dir;
        if (ped.index >= ped.path.length) {
          ped.dir = -1;
          ped.index = ped.path.length - 2;
        } else if (ped.index < 0) {
          ped.dir = 1;
          ped.index = 1;
        }
        dx = ped.path[ped.index].x - ped.x;
        dz = ped.path[ped.index].z - ped.z;
        dist = Math.hypot(dx, dz) || 1;
      }
      const step = ped.speed * dt;
      const mx = (dx / dist) * step;
      const mz = (dz / dist) * step;
      const next = moveCircle(ped.x, ped.z, mx, mz, ped.radius, collidersFor(true, null, ped));
      if (Math.hypot(next.x - ped.x, next.z - ped.z) < step * 0.25) ped.dir *= -1;
      ped.x = next.x;
      ped.z = next.z;
      ped.heading = Math.atan2(dx, dz);
      ped.group.rotation.y = ped.heading;
      animateActor(ped, ped.speed, time + ped.x, dt);
    }
  }

  // Pulls the chase camera in front of buildings instead of letting it end up
  // inside a house. The segment is tested in 2D against building footprints,
  // with the height at the hit point so low roof lines still count.
  function avoidWalls(ox, oy, oz, point) {
    const dx = point.x - ox;
    const dz = point.z - oz;
    const dy = point.y - oy;
    if (dx * dx + dz * dz < 0.0001) return;
    const pad = 0.3;
    let nearest = 1;
    for (const b of world.buildings) {
      const minX = b.x - b.w / 2 - pad;
      const maxX = b.x + b.w / 2 + pad;
      const minZ = b.z - b.d / 2 - pad;
      const maxZ = b.z + b.d / 2 + pad;
      let t0 = 0;
      let t1 = 1;
      if (Math.abs(dx) < 1e-6) {
        if (ox < minX || ox > maxX) continue;
      } else {
        let a = (minX - ox) / dx;
        let c = (maxX - ox) / dx;
        if (a > c) [a, c] = [c, a];
        t0 = Math.max(t0, a);
        t1 = Math.min(t1, c);
        if (t0 > t1) continue;
      }
      if (Math.abs(dz) < 1e-6) {
        if (oz < minZ || oz > maxZ) continue;
      } else {
        let a = (minZ - oz) / dz;
        let c = (maxZ - oz) / dz;
        if (a > c) [a, c] = [c, a];
        t0 = Math.max(t0, a);
        t1 = Math.min(t1, c);
        if (t0 > t1) continue;
      }
      if (t0 <= 0 || t0 >= nearest) continue;
      if (oy + dy * t0 > b.top) continue;
      nearest = t0;
    }
    if (nearest < 1) {
      const t = Math.max(0.08, nearest - 0.04);
      point.set(ox + dx * t, oy + dy * t, oz + dz * t);
    }
  }

  function updateCamera(dt, snap) {
    const driving = started && mode === 'drive';
    // Only the driver's seat camera wants the cabin lamp.
    cabinLight.intensity = 0;
    const targetX = driving ? hero.x : player.x;
    const targetZ = driving ? hero.z : player.z;
    const gy = world.ground(targetX, targetZ);
    // What the camera follows is the body's own height, not the ground's: a
    // person who has jumped, or a car that has been thrown off the side of the
    // hill, is above the ground under it until it comes down.
    //
    // Following the ground instead made the camera drop the height of the cliff
    // the moment the car crossed its edge - the ground under a car in the air is
    // five metres below it - and then lerp back up, which is the drift you see
    // as the car flies off a hill.
    const feet = (driving ? hero.y : player.y) ?? gy;
    let camYaw = yaw;
    let camPitch = pitch;
    let dist = driving ? 10.5 : started ? 6.4 : 12.5;
    let lookY = (driving ? 1.15 : started ? 1.35 : 4.2) + feet;
    // The character and the windshield would fill the first-person view.
    player.group.visible = !(started && view === 'first');
    if (hero?.windshield) {
      hero.windshield.visible = !(started && mode === 'drive' && view === 'first');
    }
    if (!started) {
      camera.up.set(0, 1, 0);
    } else if (view === 'first' && mode === 'foot') {
      // Eyes in the character's head: the camera looks where the mouse points.
      camera.up.set(0, 1, 0);
      const eyeY = (player.y ?? gy) + 1.62;
      camera.position.set(player.x, eyeY, player.z);
      camReady = true;
      const cp = Math.cos(pitch);
      look.set(
        player.x + Math.sin(yaw) * cp * 4,
        eyeY - Math.sin(pitch) * 4,
        player.z + Math.cos(yaw) * cp * 4,
      );
      camera.lookAt(look);
      sun.position.set(player.x + 36, 64, player.z + 22);
      sun.target.position.set(player.x, 0, player.z);
      sun.target.updateMatrixWorld();
      return;
    } else if (view === 'first' && mode === 'drive') {
      // Driver's seat: the cabin shell culls from inside, the windshield is
      // hidden, so the view looks out over the hood.
      camera.up.set(0, 1, 0);
      hero.group.updateMatrixWorld();
      desired.set(hero.seat.x, hero.seat.y, hero.seat.z);
      hero.group.localToWorld(desired);
      camera.position.copy(desired);
      // Hang the lamp a little ahead of the eyes, between the seats.
      cabinLight.position.set(
        desired.x + Math.sin(hero.heading) * 0.12,
        desired.y - 0.02,
        desired.z + Math.cos(hero.heading) * 0.12,
      );
      cabinLight.intensity = 1.6;
      camReady = true;
      const cp = Math.cos(pitch);
      look.set(
        desired.x + Math.sin(yaw) * cp * 4,
        desired.y - Math.sin(pitch) * 4,
        desired.z + Math.cos(yaw) * cp * 4,
      );
      camera.lookAt(look);
      sun.position.set(hero.x + 36, 64, hero.z + 22);
      sun.target.position.set(hero.x, 0, hero.z);
      sun.target.updateMatrixWorld();
      return;
    } else if (view === 'top') {
      camera.up.set(0, 0, -1);
      // Over the car, not over the ground under it: a car in the air is still
      // the thing being watched, and a camera pinned to the ground would watch
      // it fly out of frame.
      desired.set(targetX, feet + (driving ? 52 : 38), targetZ);
      look.set(targetX, feet, targetZ);
      if (snap || !camReady) {
        camera.position.copy(desired);
        camReady = true;
      } else {
        const k = 1 - Math.pow(0.0006, dt);
        camera.position.lerp(desired, k);
      }
      camera.lookAt(look);
      sun.position.set(targetX + 36, 64, targetZ + 22);
      sun.target.position.set(targetX, 0, targetZ);
      sun.target.updateMatrixWorld();
      return;
    } else if (view === 'iso') {
      camera.up.set(0, 1, 0);
      camYaw = Math.PI * 0.75;
      camPitch = 0.98;
      dist = driving ? 32 : 24;
      lookY = feet + 1.1;
    } else {
      camera.up.set(0, 1, 0);
    }
    const horiz = Math.cos(camPitch) * dist;
    desired.set(
      targetX - Math.sin(camYaw) * horiz,
      Math.max(feet + 0.45, lookY + Math.sin(camPitch) * dist),
      targetZ - Math.cos(camYaw) * horiz,
    );
    if (started) avoidWalls(targetX, lookY, targetZ, desired);
    if (snap || !camReady) {
      camera.position.copy(desired);
      camReady = true;
    } else {
      const k = 1 - Math.pow(0.0006, dt);
      camera.position.lerp(desired, k);
    }
    look.set(targetX, lookY, targetZ);
    camera.lookAt(look);
    sun.position.set(targetX + 36, 64, targetZ + 22);
    sun.target.position.set(targetX, 0, targetZ);
    sun.target.updateMatrixWorld();
  }

  function setText(el, text) {
    if (el.textContent !== text) el.textContent = text;
  }

  function setToast(text) {
    if (text) {
      setText(toastEl, text);
      toastEl.classList.add('show');
    } else {
      toastEl.classList.remove('show');
    }
  }

  // The speed reading and the toast are the whole of the HUD: the world itself
  // says what can be done, so nothing on screen names a key.
  function updateHud() {
    if (!started) {
      setText(speedEl, '');
      setToast('');
      return;
    }

    setToast(flash ? flash.text : '');
    touchPad?.setMode(mode);
    setText(speedEl, mode === 'drive'
      ? `${Math.round(hero.speed * 3.6)} km/h`
      : t('onFoot'));
  }

  onLangChange(updateHud);
  onLangChange(fillCheatVehicles);
  onLangChange(syncViewOptions);
  onBindingsChange(updateHud);
  onTouchPadChange(updateHud);
  fillCheatVehicles();
  mountViewOptions();

  function drawPauseMap() {
    if (mapPanel.hidden) return;
    const focus = mode === 'drive' ? hero : player;
    minimap.drawFull(mapCanvas, { x: focus.x, z: focus.z, heading: focus.heading }, world.vehicles);
  }

  onPageChange(({ menu, page }) => {
    if (menu !== 'pause') return;
    if (page === 'map') drawPauseMap();
    else mapFromGame = false;
    if (page === 'cheats') cheatStatus.textContent = '';
  });

  document.getElementById('pause-map-back').addEventListener('click', () => closeMap());

  document.getElementById('cheat-spawn').addEventListener('click', () => {
    spawnCheatVehicle(cheatSelect.value);
  });

  document.addEventListener('mousemove', (e) => {
    if (!started || !LOOK_VIEWS.has(view) || document.pointerLockElement !== canvas) return;
    yaw -= e.movementX * 0.003;
    pitch += e.movementY * 0.0022;
    pitch = THREE.MathUtils.clamp(pitch, view === 'first' ? -1.2 : -0.15, 1.05);
  });

  canvas.addEventListener('click', () => {
    if (isTouch) return;
    if (started && !paused && LOOK_VIEWS.has(view)) input.lock();
  });

  document.getElementById('menu-start').addEventListener('click', () => {
    if (started) return;
    started = true;
    menuEl.classList.add('hidden');
    hudEl.classList.remove('hidden');
    yaw = player.heading;
    pitch = 0.3;
    input.release();
    // A phone only lets the page lock its orientation from a user gesture,
    // and this is one: the game starts in landscape, full screen.
    if (isTouch) {
      requestLandscape();
      syncOrientation();
    } else if (LOOK_VIEWS.has(view)) {
      input.lock();
    }
  });

  document.getElementById('pause-resume').addEventListener('click', () => closePause());
  document.getElementById('pause-restart').addEventListener('click', () => {
    resetSession();
    closePause();
  });
  document.getElementById('pause-exit').addEventListener('click', () => {
    resetSession();
    paused = false;
    started = false;
    pauseEl.classList.add('hidden');
    hudEl.classList.add('hidden');
    touchPad?.hide();
    rotateEl?.classList.add('hidden');
    menuEl.classList.remove('hidden');
    openMainMenu();
    document.exitPointerLock();
    input.release();
  });

  window.addEventListener('keydown', (event) => {
    if (event.code !== 'Escape' || event.repeat) return;
    if (!started || suppressEsc) return;
    event.preventDefault();
    if (paused) {
      if (mapFromGame || !backPage()) closePause();
    } else {
      openPause();
    }
  });

  document.addEventListener('pointerlockchange', () => {
    if (document.pointerLockElement === canvas) return;
    if (!started || paused || !LOOK_VIEWS.has(view)) return;
    openPause();
  });

  window.addEventListener('resize', () => {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(window.innerWidth, window.innerHeight);
    drawPauseMap();
    syncOrientation();
  });

  standing.addEventListener?.('change', syncOrientation);
  document.addEventListener('fullscreenchange', syncOrientation);

  for (const vehicle of world.vehicles) vehicle.updateVisual(0);

  let last = performance.now();
  let elapsed = 0;

  function frame(now) {
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    elapsed += dt;

    if (started && input.consume('map')) toggleMap();

    if (paused) {
      renderer.render(scene, camera);
      requestAnimationFrame(frame);
      return;
    }

    // A phone held upright covers the game with the rotate prompt; the world
    // holds still behind it instead of running on unseen.
    if (portraitBlocked) {
      renderer.render(scene, camera);
      requestAnimationFrame(frame);
      return;
    }

    if (started && input.consume('camera')) {
      const index = VIEW_ORDER.indexOf(view);
      setView(VIEW_ORDER[(index + 1) % VIEW_ORDER.length]);
      if (!LOOK_VIEWS.has(view)) document.exitPointerLock();
    }
    if (started) input.setAim(LOOK_VIEWS.has(view));

    if (flash) {
      flash.timer -= dt;
      if (flash.timer <= 0) flash = null;
    }

    if (!started) {
      yaw = Math.PI + Math.sin(elapsed * 0.28) * 0.42;
      pitch = 0.34;
      animateActor(player, 0, elapsed, dt);
    } else if (mode === 'foot') {
      updateFoot(dt, elapsed);
    } else {
      input.consume('attack');
      updateDrive(dt);
    }

    updatePeds(dt, elapsed);
    updateCamera(dt, false);
    traffic.update(dt);
    knockCars(dt);
    for (const vehicle of world.vehicles) vehicle.updateVisual(dt);
    crowd.update(dt, elapsed);
    crushPeople(dt);
    unclipPeople();
    tickBodies(dt);
    // One step of the one world, then each kind of body reads the result.
    // Everything in it - a body being knocked down, a skip being shoved - moves
    // together, so a bag thrown across the street can land on somebody.
    stepPhysics(dt);
    // The bodies are placed before the engine writes its result, so the
    // ragdoll's local pose is measured against where the actor already is.
    stepRagdolls(dt);
    // The street furniture that was thrown out of the way lands and settles.
    // The car that threw each one is carried along with it, so the prop cannot
    // turn back through a body the engine does not have.
    props.step(dt, propCar);
    // The sparks off a fallen lamp post. They fade where they land, so this
    // runs every frame whether or not anything is down.
    shocks.update(dt);
    separatePeople();
    blood.update(dt);
    updateHud();
    const focus = mode === 'drive' ? hero : player;
    const range = mode === 'drive'
      ? THREE.MathUtils.clamp(64 + Math.abs(hero.speed) * 1.9, 64, 108)
      : 56;
    minimap.draw(focus, world.vehicles, { range });
    renderer.render(scene, camera);
    requestAnimationFrame(frame);
  }

  updateCamera(0.016, true);
  requestAnimationFrame(frame);

  // Debug handle: returned in dev only. import.meta.env.DEV is false in builds,
  // so this whole branch is statically stripped from the bundle.
  return import.meta.env.DEV
    ? {
        player,
        world,
        crowd,
        traffic,
        get hero() { return hero; },
        get mode() { return mode; },
        get started() { return started; },
        get paused() { return paused; },
        // Knock a street prop over the way a car does, for driving the
        // physics from the console while working on it.
        knockProp(prop, vx = 0, vz = 10) {
          return props.knock(prop, vx, vz, null, 1 / 60);
        },
      }
    : null;
}
