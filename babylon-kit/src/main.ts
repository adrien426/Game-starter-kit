// Babylon Kit: Babylon.js 9 + Havok physics. Entry point: engine, lights,
// sky, shadows, post-processing, game loop (fixed 60 Hz physics step).
import '@babylonjs/loaders/glTF';
import {
  Engine, Scene, Vector3, TransformNode, Color3, Color4, HavokPlugin, DirectionalLight, HemisphericLight, CubeTexture,
  CascadedShadowGenerator, ShadowGenerator, DefaultRenderingPipeline, ImageProcessingConfiguration,
  MeshBuilder, MeshoptCompression, PhysicsEngineV2, StandardMaterial,
} from '@babylonjs/core';
import { SkyMaterial } from '@babylonjs/materials/sky';
import HavokPhysics from '@babylonjs/havok';
import havokWasm from '@babylonjs/havok/lib/esm/HavokPhysics.wasm?url';
import { QUALITY, PHYSICS, PLAYER, CAR_SPAWNS, PLAYER_SPAWN, CAMERA, NPCS, FOOTBALL, CHARACTERS, SETTINGS, BOAT_SPAWNS, WEAPONS, WATER, PLANE_SPAWNS, POLICE, SHARK_SPAWNS } from './config';
import { initInput, moveAxes, wasPressed, isDown, clearPressed } from './input';
import { showAccessories, applyOutfit } from './outfit';
import { Shark } from './shark';
import { createWorld, lamps, breakLamp, footballEntry, gunShopCounter, clothesPad, armourStands, wallWeapons, rangeTargets, placeTarget, pads, RING } from './world';
import { openMiniGame, closeMiniGame, miniGameOpen, initMiniGame } from './minigame';
import { Menus } from './menus';
import { Player } from './player';
import { CURL } from './character';
import { Car, Vehicle } from './vehicle';
import { Heli } from './heli';
import { Boat } from './boat';
import { Plane } from './plane';
import { Police } from './police';
import { FollowCam } from './camera';
import { Npc } from './npc';
import { initCombat, actors, effects, castShot, hitInfo, fireBullet, meleeHit, vehicleShots } from './combat';
import { MapUI, Blip } from './minimap';

// meshopt decoder served with the game (no external CDN)
MeshoptCompression.Configuration.decoder.url = new URL('lib/meshopt_decoder.js', document.baseURI).href;

const $ = (id: string) => document.getElementById(id)!;
const progress = (text: string, ratio: number) => {
  $('load-text').textContent = text;
  ($('load-bar') as HTMLElement).style.width = `${Math.round(ratio * 100)}%`;
};

async function main(): Promise<void> {
  const canvas = $('game') as HTMLCanvasElement;
  const engine = new Engine(canvas, QUALITY !== 'low', { deterministicLockstep: true, lockstepMaxSteps: 4, stencil: true }, false);
  engine.setHardwareScalingLevel(1 / Math.min(devicePixelRatio, QUALITY === 'low' ? 1 : 1.5));
  addEventListener('resize', () => engine.resize());
  initInput(canvas);

  progress('Démarrage de la physique Havok…', 0.05);
  const scene = new Scene(engine);
  // every building has its light: a material only takes the 4 closest (else phones run out of shader slots)
  // (the glTF loader raises it to the number of lights in the scene: put it back before each draw)
  const capLights = () => { for (const m of scene.materials) { const mm = m as unknown as { maxSimultaneousLights?: number }; if ((mm.maxSimultaneousLights ?? 0) > 4) mm.maxSimultaneousLights = 4; } };
  scene.onNewMaterialAddedObservable.add(() => setTimeout(capLights, 0));
  scene.onBeforeRenderObservable.add(() => { if (scene.getFrameId() % 30 === 0) capLights(); });
  scene.clearColor = new Color4(0.62, 0.74, 0.88, 1);
  scene.skipPointerMovePicking = true;
  const havok = await HavokPhysics({ locateFile: () => havokWasm });
  scene.enablePhysics(new Vector3(0, PHYSICS.gravity, 0), new HavokPlugin(true, havok));
  const physics = scene.getPhysicsEngine() as PhysicsEngineV2;

  const cam = new FollowCam(scene);
  scene.activeCamera = cam.cam;

  // light: sun + sky fill + image based lighting (reflections on cars and glass)
  const sunDir = new Vector3(-0.45, -1, -0.35).normalize();
  const sun = new DirectionalLight('sun', sunDir, scene);
  sun.intensity = 3.2;
  sun.diffuse = new Color3(1, 0.96, 0.9);
  sun.position = sunDir.scale(-120);
  const fill = new HemisphericLight('fill', new Vector3(0, 1, 0), scene);
  fill.intensity = 0.35;
  fill.groundColor = new Color3(0.35, 0.32, 0.28);
  scene.environmentTexture = CubeTexture.CreateFromPrefilteredData('env/environmentSpecular.env', scene);
  scene.environmentIntensity = 0.8;

  const sky = new SkyMaterial('sky', scene);
  sky.backFaceCulling = false;
  sky.useSunPosition = true;
  sky.sunPosition = sunDir.scale(-100);
  sky.turbidity = 6;
  sky.luminance = 1;
  sky.rayleigh = 1.6;
  const skybox = MeshBuilder.CreateBox('sky', { size: 1200 }, scene);
  skybox.material = sky;
  skybox.infiniteDistance = true;
  skybox.applyFog = false;
  skybox.isPickable = false;

  scene.fogMode = Scene.FOGMODE_EXP2;
  scene.fogDensity = 0.0032;
  scene.fogColor = new Color3(0.72, 0.8, 0.9);

  let shadows: ShadowGenerator | null = null;
  if (QUALITY !== 'low') {
    const csm = new CascadedShadowGenerator(2048, sun);
    csm.numCascades = 3;
    csm.lambda = 0.85;
    csm.shadowMaxZ = 160;
    csm.stabilizeCascades = true;
    csm.cascadeBlendPercentage = 0.1;
    csm.usePercentageCloserFiltering = true;
    csm.filteringQuality = ShadowGenerator.QUALITY_MEDIUM;
    csm.bias = 0.004;
    csm.normalBias = 0.02;
    csm.depthClamp = true;
    shadows = csm;
  }

  initCombat(scene);
  progress('Construction de la ville…', 0.2);
  const world = await createWorld(scene, shadows, skybox);
  const savedChar = CHARACTERS[Number(SETTINGS.get('character', '0')) || 0] ?? CHARACTERS[0];
  const player = await Player.create(scene, shadows, new Vector3(...PLAYER_SPAWN), (t) => progress(t, 0.5), savedChar.url);
  progress('Chargement des voitures…', 0.75);
  const cars: Vehicle[] = await Promise.all(CAR_SPAWNS.map(([t, x, z, h]) => Car.create(scene, shadows, t, x, z, h)));
  cars.push(await Heli.create(scene, shadows), ...await Promise.all(BOAT_SPAWNS.map(([t, x, z, h]) => Boat.create(scene, shadows, t, x, z, h))));
  cars.push(...await Promise.all(PLANE_SPAWNS.map(([t, x, z, h]) => Plane.create(scene, shadows, t, x, z, h))));
  progress('Arrivée des passants…', 0.85);
  const npcs = await Promise.all(NPCS.map(([url, role, x, z]) => Npc.create(scene, shadows, url, role, x, z)));
  await Promise.all(npcs.map((n) => n.makeCitizen(scene, shadows))); // each one: runs away, punches back or shoots
  // the police: cars in front of the station, officers waiting inside (hidden until called)
  const policeCars = await Promise.all(POLICE.station.cars.map(([x, z, h]) => Car.create(scene, shadows, 'police', x, z, h)));
  cars.push(...policeCars);
  const cops = await Promise.all(Array.from({ length: POLICE.officers }, (_, i) => Npc.create(scene, shadows, 'models/characters/police_swat.glb', 'cop', POLICE.station.inside[0] + (i % 4) - 1.5, POLICE.station.inside[1] + Math.floor(i / 4))));
  npcs.push(...cops);
  // the boxing ring opponent: a ninja (Mixamo), waits off stage until a fight starts
  const fighter = await Npc.create(scene, shadows, 'models/characters/ninja.glb', 'fighter', RING.x + 2.4, RING.z + 2.4);
  fighter.sport = true;
  fighter.maxHealth = 140;
  npcs.push(fighter);
  Npc.listen(npcs);
  actors.push(player, ...npcs);

  if (QUALITY !== 'low') {
    const p = new DefaultRenderingPipeline('pipeline', true, scene, [cam.cam]);
    p.samples = 4;
    p.bloomEnabled = true;
    p.bloomThreshold = 0.85;
    p.bloomWeight = 0.25;
    p.bloomKernel = 48;
    p.imageProcessingEnabled = true;
    p.imageProcessing.toneMappingEnabled = true;
    p.imageProcessing.toneMappingType = ImageProcessingConfiguration.TONEMAPPING_ACES;
    p.imageProcessing.exposure = 1.05;
    p.imageProcessing.contrast = 1.12;
    p.imageProcessing.vignetteEnabled = true;
    p.imageProcessing.vignetteWeight = 1.2;
  }

  // ------------------------------------------------------------ game loop
  let driving: Vehicle | null = null;
  const police = new Police(scene, policeCars, cops, player, () => driving);
  // sharks, far out in the sea
  progress('Les requins…', 0.9);
  const sharks = await Promise.all(SHARK_SPAWNS.map(([x, z]) => Shark.create(scene, x, z)));
  for (const sh of sharks) sh.onAttack = () => map?.showToast('🦈 Un requin t\'a repéré ! Sors de l\'eau ou monte dans un bateau !');
  fighter.offDuty();
  // ---- the boxing ring: a fight against the ninja, fists only, the first one down loses (nobody dies)
  let match: 'none' | 'fight' | 'end' = 'none', matchT = 0;
  const startMatch = () => {
    player.selectWeapon(0); // gloves on: fists only
    player.cc.setPosition(new Vector3(RING.x - 2.3, RING.top + PLAYER.height / 2 + 0.1, RING.z - 2.3));
    player.cc.setVelocity(Vector3.Zero());
    player.yaw = Math.PI / 4; cam.yaw = Math.PI / 4;
    player.health = player.maxHealth; player.clearInjuries();
    fighter.onDuty(new Vector3(RING.x + 2.3, RING.top + 0.05, RING.z + 2.3), player);
    fighter.yaw = Math.PI * 1.25;
    match = 'fight'; matchT = 0;
    map?.showToast('🥊 Combat ! Mets le ninja KO');
  };
  const endMatch = (won: boolean) => {
    match = 'end'; matchT = 0;
    map?.showToast(won ? '🏆 Victoire ! Le ninja est KO' : '😵 KO… tu as perdu. Réessaie !');
    if (!won) { player.health = Math.max(player.health, 40); player.clearInjuries(); }
  };
  const starsBox = $('stars');
  police.onChange = (n) => { starsBox.textContent = '★'.repeat(n) + '☆'.repeat(5 - n); starsBox.hidden = n === 0; starsBox.classList.remove('flash'); void starsBox.offsetWidth; starsBox.classList.add('flash'); };
  police.onArrested = () => {
    if (driving) bailOut();
    const [x, z] = POLICE.station.inside;
    player.cc.setPosition(new Vector3(x, PLAYER.height / 2 + 0.2, z));
    player.cc.setVelocity(Vector3.Zero());
    map?.showToast('👮 Arrêté ! Tu es au commissariat. Les étoiles sont effacées.');
  };
  let map: MapUI | null = null;
  let headDrop = 0; // how much the driver is lowered to fit under the roof
  let hint = '';
  // crashes: the camera shakes, a real hit hurts the driver
  for (const c of cars) {
    if (c instanceof Plane) {
      c.onCrash = (speed) => {
        if (c !== driving) return;
        cam.shake = 1;
        player.crashHurt(Math.min(150, (speed - 15) * 3)); // a plane crash: often fatal
        map?.showToast('Crash ! (R : remettre l\'avion en état)');
      };
      continue;
    }
    if (c instanceof Heli) {
      c.onCrash = (hard) => {
        if (c !== driving) return;
        cam.shake = Math.max(cam.shake, Math.min(1, hard / 15));
        if (hard > 8) player.crashHurt((hard - 8) * 4);
      };
      continue;
    }
    if (!(c instanceof Car)) continue;
    c.onCrash = (hard) => {
      if (c !== driving) return;
      cam.shake = Math.max(cam.shake, Math.min(1, hard / 18));
      if (hard > 9) player.crashHurt((hard - 9) * (c.kind === 'bike' ? 6 : 4)); // on two wheels it hurts more
    };
  }

  // bullets on vehicles: cars get holes, broken windows, flat tyres, a dead engine, fire;
  // helicopters and planes get holes and smoke, wrecked they fall
  let rangeScore = 0, rangeShots = 0;
  const isPad = (label: string) => label === 'Combat de boxe' || label === 'Vêtements' || pads.some((pd) => pd.label === label);
  vehicleShots.onHit = (body, p, dir, damage, shooter) => {
    // shooting range: the target breaks, points by how close to the centre
    const tg = rangeTargets.find((t) => t.up && t.mesh.physicsBody === body);
    if (tg) {
      const c = tg.mesh.position, d = Math.hypot(p.y - c.y, p.z - c.z);
      const pts = Math.max(1, 10 - Math.floor(d / 0.045));
      if (shooter === player) { rangeScore += pts; rangeShots++; map?.showToast(`🎯 ${pts} point${pts > 1 ? 's' : ''} · total ${rangeScore} (${rangeShots} cible${rangeShots > 1 ? 's' : ''})`); }
      effects.burst(p, 'dust'); effects.burst(p, 'spark');
      tg.up = false; tg.t = 1.3; tg.mesh.setEnabled(false);
      return true;
    }
    void damage;
    const v = cars.find((c) => c.body === body);
    if (!v) return false;
    const power = Math.max(0.5, Math.min(2.5, (damage as number) / 30));
    if (v instanceof Car) v.shot(p, dir, power);
    else if (v instanceof Heli || v instanceof Plane) v.damage.bullet(p, dir, power);
    else return false;
    return true;
  };
  for (const c of cars) {
    if (c instanceof Car) c.onExplode = () => {
      if (driving !== c) return;
      bailOut();
      player.crashHurt(150); // blown up inside the car
    };
  }

  /** Leave the vehicle; when it moves, the player keeps its speed, rolls and gets hurt. */
  const bailOut = () => {
    if (!driving) return;
    const v = driving.body.getLinearVelocity().clone();
    const speed = Math.hypot(v.x, v.z);
    player.exitCar(driving.exitPoint(), driving.yaw);
    driving = null;
    clearPressed();
    if (!player.alive) { player.startAction('Dying', { hold: true, lockMove: true }); return; }
    if (speed > 5) {
      player.push(new Vector3(v.x, Math.max(0, v.y), v.z).scale(0.6));
      player.startAction('RunToRolling', { speed: 1.4, dur: 1.0, lockMove: true });
      if (speed > 9) player.crashHurt((speed - 9) * 2.5);
    }
  };

  const touchUI = matchMedia('(pointer: coarse)').matches;
  let nearVehicle = false;
  let shopItem = ''; // the weapon on display in front of the player (gun shop)
  const nearestCar = () => {
    let best: Vehicle | null = null, bd = Infinity;
    for (const c of cars) {
      // distance to the vehicle's box (works for a bike as for a 12 m helicopter)
      const l = Vector3.TransformCoordinates(player.position, c.chassis.getWorldMatrix().clone().invert());
      const dx = Math.max(0, Math.abs(l.x) - c.size[0] / 2), dz = Math.max(0, Math.abs(l.z) - c.size[2] / 2);
      const d = Math.hypot(dx, dz) + Math.max(0, Math.abs(l.y - 0.5) - 2);
      if (d < PLAYER.enterCarDistance - 1 && d < bd) { bd = d; best = c; }
    }
    return best;
  };

  // a moving car knocks down whoever it touches
  // a fast car knocks the street lamps over (and gets a dent)
  const lampHits = () => {
    for (const c of cars) {
      if (!(c instanceof Car) || Math.abs(c.speed) < 6) continue;
      const inv = c.chassis.getWorldMatrix().clone().invert();
      const v = c.body.getLinearVelocity();
      for (const l of lamps) {
        if (l.broken || Math.abs(l.x - c.position.x) > 6 || Math.abs(l.z - c.position.z) > 6) continue;
        const p = Vector3.TransformCoordinates(new Vector3(l.x, c.position.y + 0.5, l.z), inv);
        const ahead = Math.abs(c.speed) * PHYSICS.step * 2;
        if (Math.abs(p.x) < c.size[0] / 2 + 0.15 && Math.abs(p.z) < c.size[2] / 2 + 0.15 + ahead) {
          breakLamp(l, v);
          c.impact(v.normalizeToNew(), 4 + Math.abs(c.speed) * 0.5); // the lamp breaks, the car still gets a dent
          v.scaleInPlace(0.82); // the impact costs some speed
          c.body.setLinearVelocity(v);
          c.prevV.copyFrom(v);
        }
      }
    }
  };

  const carHits = () => {
    for (const c of cars) {
      const sp = Math.abs(c.speed);
      if (sp < 4) continue;
      const inv = c.chassis.getWorldMatrix().clone().invert();
      for (const a of actors) {
        if (!a.alive || !a.enabled || a.hurtT < 0.8) continue;
        const l = Vector3.TransformCoordinates(a.feet.add(new Vector3(0, 0.9, 0)), inv);
        if (Math.abs(l.x) < c.size[0] / 2 + 0.35 && Math.abs(l.z) < c.size[2] / 2 + 0.35 && l.y > -0.5 && l.y < 2.2) {
          const v = c.body.getLinearVelocity();
          a.hit(sp * 5, v.normalizeToNew(), 'car', c === driving ? player : null);
        }
      }
    }
  };

  // pause menu, character choice, weapon wheel (on foot only for the last two)
  const menus = new Menus(player, cam.cam, () => !driving && player.alive);
  menus.onShopTake = (name, had) => map?.showToast(had ? `${name} : munitions pleines` : `${name} ajouté !`);

  // football: the yellow square by the stadium opens the real Fc27 game
  let entryArmed = true; // must step out of the square before it can start again
  const inEntry = () => !driving && Math.abs(player.position.x - footballEntry.pos.x) < footballEntry.half && Math.abs(player.position.z - footballEntry.pos.z) < footballEntry.half;

  scene.onBeforeStepObservable.add(() => {
    const dt = PHYSICS.step;
    if (inEntry()) {
      if (entryArmed) {
        entryArmed = false;
        // step out of the square, so coming back does not restart it
        player.cc.setPosition(new Vector3(FOOTBALL.entry[0] + 5, 1.1, FOOTBALL.entry[1]));
        player.cc.setVelocity(Vector3.Zero());
        player.velocity.setAll(0);
        clearPressed();
        openMiniGame(FOOTBALL.gameUrl, () => clearPressed());
      }
    } else entryArmed = true;
    // dead in a crash: thrown out of the vehicle
    if (driving && !player.alive) bailOut();
    // gun shop: the pad by the counter opens the weapon choice
    const atCounter = !driving && Math.hypot(gunShopCounter.x - player.position.x, gunShopCounter.z - player.position.z) < 1.0;
    // ... or walk up to a weapon on the wall and take it
    const pp = player.position;
    const inShop = !driving && pp.x > 76 && pp.x < 96 && pp.z > -28 && pp.z < -14;
    let wallPick: { id: string; name: string } | undefined;
    if (inShop && pp.z < -24.8) {
      let bd = 0.7;
      for (const w of wallWeapons) { const d = Math.abs(w.x - pp.x); if (d < bd) { bd = d; wallPick = w; } }
    }
    // pads that take you somewhere (gun shop <-> shooting range)
    const onPad = driving ? undefined : pads.find((pd) => Math.hypot(pd.at.x - pp.x, pd.at.z - pp.z) < 0.9);
    const armourPick = inShop ? armourStands.find((a) => Math.hypot(a.at.x - pp.x, a.at.z - pp.z) < 0.8) : undefined;
    shopItem = atCounter ? 'Armurerie' : wallPick ? wallPick.name : armourPick ? armourPick.name : onPad ? onPad.label : '';
    if (armourPick?.kind === 'suppressor' && wasPressed('KeyF')) {
      clearPressed();
      void player.toggleSuppressor().then((t) => map?.showToast(t));
    } else if (armourPick && armourPick.kind !== 'suppressor' && wasPressed('KeyF')) {
      const kind = armourPick.kind;
      const had = player.armour[kind] >= 100;
      player.giveArmour(kind);
      map?.showToast(had ? `${armourPick.name} : déjà neuf` : `${armourPick.name} équipé : il te protège des balles !`);
      clearPressed();
    }
    if (onPad && wasPressed('KeyF')) {
      player.cc.setPosition(onPad.to.add(new Vector3(0, PLAYER.height / 2 + 0.05, 0)));
      player.cc.setVelocity(Vector3.Zero());
      player.yaw = onPad.yaw; cam.yaw = onPad.yaw;
      clearPressed();
      if (onPad.label === 'Stand de tir') { rangeScore = 0; rangeShots = 0; map?.showToast('Stand de tir : vise les cibles !'); }
    }
    // the boxing ring pad
    const onRingPad = !driving && match === 'none' && Math.hypot(RING.pad.x - pp.x, RING.pad.z - pp.z) < 0.9;
    if (onRingPad && !shopItem) shopItem = 'Combat de boxe';
    // the clothes shop pad
    const onClothes = !driving && Math.hypot(clothesPad.x - pp.x, clothesPad.z - pp.z) < 1.0;
    if (onClothes && !shopItem) shopItem = 'Vêtements';
    if (onClothes && wasPressed('KeyF')) { clearPressed(); menus.openDressing(); }
    if (onRingPad && wasPressed('KeyF')) { clearPressed(); startMatch(); }
    if (match === 'fight') {
      matchT += dt;
      if (!fighter.alive || fighter.health < fighter.maxHealth * 0.12) { if (fighter.alive) fighter.hit(fighter.health + 1, new Vector3(0, 0, 1), 'melee', null); endMatch(true); }
      else if (player.health < 15) endMatch(false);
    } else if (match === 'end') {
      matchT += dt;
      if (matchT > 3) { // out of the ring, the ninja goes back to the locker room
        match = 'none';
        fighter.offDuty();
        player.cc.setPosition(new Vector3(RING.pad.x + 1.5, PLAYER.height / 2 + 0.1, RING.pad.z - 1));
        player.cc.setVelocity(Vector3.Zero());
      }
    }
    // targets come back up
    for (const t of rangeTargets) if (!t.up && (t.t -= dt) <= 0) placeTarget(t);
    if (atCounter && wasPressed('KeyF')) { clearPressed(); menus.openWheel(true); }
    if (wallPick && wasPressed('KeyF')) {
      const had = player.owned.has(wallPick.id);
      player.giveWeapon(wallPick.id);
      map?.showToast(had ? `${wallPick.name} : munitions pleines` : `${wallPick.name} est à toi !`);
      clearPressed();
    }
    if (wasPressed('KeyF')) {
      if (driving) {
        bailOut(); // always possible, even moving (jumping out of a fast vehicle hurts)
      } else {
        const c = nearestCar();
        if (c) { driving = c; headDrop = 0; player.enterCar(c.seatParent, c.seat(), c.riderPose); cam.yaw = c.yaw; clearPressed(); }
      }
    }
    if (driving && wasPressed('KeyR')) driving.reset(scene);

    if (menus.charselOpen || menus.dressingOpen) player.move(dt, Vector3.Zero()); // choosing a character: stand still
    else player.step(dt, cam.yaw, cam.aimOrigin, cam.direction);
    menus.step(dt);
    for (const n of npcs) n.step(dt, player);
    for (const c of cars) {
      if (c === driving) {
        const a = moveAxes();
        c.step(dt, { throttle: a.y, steer: a.x, handbrake: isDown('Space'), up: isDown('Space'), down: isDown('ShiftLeft') || isDown('ShiftRight'), boost: isDown('ShiftLeft') || isDown('ShiftRight') }, physics);
      } else c.step(dt, c instanceof Car ? c.ai : null, physics); // the police drive their own cars
    }
    world.update(dt, player.position);
    police.step(dt);
    for (const sh of sharks) sh.step(dt, player);
    carHits();
    lampHits();
    // garage: drive in, stop, the car is repaired
    if (driving instanceof Car && driving.damage > 0 && Math.abs(driving.speed) < 2) {
      const p = driving.position;
      if (p.x > 31.5 && p.x < 41.5 && p.z > 18.5 && p.z < 27.8) { driving.repair(); map?.showToast('Voiture réparée !'); }
    }

    // hint text
    const near = !driving && nearestCar();
    const out = touchUI ? 'Sortir' : 'F : sortir';
    hint = driving
      ? (driving instanceof Plane ? `Moteur ${Math.round(driving.power * 100)} % · altitude ${driving.altitude.toFixed(0)} m · ${touchUI ? 'avancer = gaz, Monter / Desc. = le nez' : 'Z/W : gaz, S : frein, Espace / Maj : le nez, Q/D : virer'}` + (Math.abs(driving.speed) < 4 ? ' · ' + out : '')
        : driving.kind === 'heli' ? (touchUI ? 'Monter ↑ · Desc. ↓' : 'Espace ↑ · Maj ↓') + (Math.abs(driving.speed) < 4 ? ' · ' + out : '')
        : driving instanceof Boat && driving.def.sub ? `Profondeur : ${driving.depth.toFixed(0)} m · ${touchUI ? 'Plonger / Monter' : 'Maj : plonger · Espace : monter'} · ${out}`
        : Math.abs(driving.speed) < 4 || driving.kind === 'boat' ? out : '')
      : shopItem === 'Armurerie' ? (touchUI ? 'Armurerie : choisir une arme' : 'F : choisir une arme')
      : shopItem === 'Vêtements' ? (touchUI ? 'Vêtements : se changer' : 'F : changer de vêtements')
      : isPad(shopItem) ? (touchUI ? `Aller : ${shopItem}` : `F : ${shopItem}`)
      : shopItem ? (touchUI ? `Prendre : ${shopItem}` : `F : prendre (${shopItem})`)
      : near ? (touchUI ? `Monter : ${near.name}` : `F : monter (${near.name})`)
      : player.nearEdge ? (touchUI ? 'Saut : sortir de l\'eau' : 'Espace : sortir de l\'eau') : world.hint;
    if (match === 'fight') hint = `🥊 Ninja ${Math.round((fighter.health / fighter.maxHealth) * 100)} % · Toi ${Math.round(player.health)} %`;
    nearVehicle = !!near;
  });

  // the zoom button (phone): x1 -> x2 -> x4 -> x8 -> x1
  document.querySelector('.zoom-btn')!.addEventListener('pointerdown', (e) => { e.preventDefault(); e.stopPropagation(); cam.aimZoom = cam.aimZoom >= 8 ? 1 : cam.aimZoom * 2; });
  addEventListener('keydown', (e) => { if (e.code === 'KeyE' && player.fpAim && !e.repeat) cam.aimZoom = cam.aimZoom >= 8 ? 1 : cam.aimZoom * 2; });
  const jumpBtn = document.querySelector('#touch [data-key="Space"]') as HTMLElement;
  const sprintBtn = document.querySelector('#touch [data-key="ShiftLeft"]') as HTMLElement;
  const fireBtn = document.querySelector('#touch [data-key="Mouse0"]') as HTMLElement;
  const enterBtn = document.querySelector('#touch [data-key="KeyF"]') as HTMLElement;
  const nitroBar = $('nitro-bar'), nitroBox = $('nitro'), stateBar = $('state-bar');
  const kmh = $('kmh'), speedBox = $('speed'), hintBox = $('hint'), stats = $('stats');
  let statT = 0, wasUnder = false;
  const clearSky = scene.clearColor.clone();
  // the surface seen from below: a bright, rippling sheet (the water plane is only drawn from above)
  const waterUnder = MeshBuilder.CreateGround('waterUnder', { width: 900, height: 900 }, scene);
  waterUnder.position.set(WATER.coastX + 440, WATER.level - 0.02, 0);
  waterUnder.rotation.x = Math.PI; // faces down
  const wu = new StandardMaterial('waterUnder', scene);
  wu.diffuseColor = Color3.Black(); wu.specularColor = Color3.Black();
  wu.emissiveColor = new Color3(0.35, 0.65, 0.75); wu.alpha = 0.85; wu.disableLighting = true;
  waterUnder.material = wu; waterUnder.isPickable = false; waterUnder.setEnabled(false);
  scene.onBeforeRenderObservable.add(() => {
    const dt = Math.min(0.1, engine.getDeltaTime() / 1000);
    player.anim.update(dt);
    effects.update(dt);
    for (const n of npcs) n.render(dt);
    player.render(dt);
    if (menus.charselOpen || menus.dressingOpen) {
      menus.renderCharsel(dt);
    } else if (driving) {
      const t = driving.position.add(new Vector3(0, driving.kind === 'heli' || driving.kind === 'plane' ? 2.5 : 1.3, 0));
      cam.update(dt, t, { yaw: driving.yaw, speed: driving.speed, body: driving.body, dist: driving.camDistance });
      // a diving submarine: the camera stays under the surface with it (else it films the waves from above)
      if (driving instanceof Boat && driving.def.sub && driving.depth > 0.4) {
        const cp = cam.cam.position, lim = WATER.level - 0.35;
        if (cp.y > lim) { cp.y = lim; cam.cam.setTarget(driving.position.add(new Vector3(0, 0.6, 0))); }
      }
      kmh.textContent = String(Math.round(Math.abs(driving.speed) * 3.6));
    } else {
      cam.fp += ((player.fpAim ? 1 : 0) - cam.fp) * Math.min(1, dt * 10);
      // the eyes: in front of the face, so the head is not in the way
      showAccessories(cam.fp < 0.3);
      const eye = cam.fp > 0.001 ? player.bonePos('Head').add(new Vector3(0, 0.09, 0)).add(player.forward.scale(0.16)) : undefined;
      cam.update(dt, player.position.add(new Vector3(0, CAMERA.height, 0)), undefined, player.alive ? player.aimW : 0, eye);
    }
    updateHud(dt);
    speedBox.hidden = !driving;
    if (document.body.classList.contains('in-car') !== !!driving) {
      document.body.classList.toggle('in-car', !!driving);
    }
    const sub = driving instanceof Boat && !!driving.def.sub;
    const jl = !driving ? 'Saut' : driving.kind === 'heli' || driving.kind === 'plane' || sub ? 'Monter' : driving.kind === 'boat' ? '—' : 'Frein';
    const sl = driving?.kind === 'heli' || driving?.kind === 'plane' ? 'Desc.' : sub ? 'Plonger' : driving instanceof Car && driving.def.noNitro ? '—' : driving ? 'Nitro' : 'Sprint';
    document.body.classList.toggle('in-sub', sub);
    // under the water: blue and murky
    const under = cam.cam.position.y < WATER.level - 0.05 && cam.cam.position.x > WATER.coastX;
    if (under !== wasUnder) {
      wasUnder = under;
      scene.fogDensity = under ? 0.045 : 0.0032;
      $('underwater').hidden = !under;
      skybox.setEnabled(!under); // under the sea no sky: deep blue
      scene.clearColor = under ? new Color4(0.02, 0.12, 0.17, 1) : clearSky;
      waterUnder.setEnabled(under);
      scene.fogColor = under ? new Color3(0.04, 0.22, 0.3) : new Color3(0.72, 0.8, 0.9);
    }
    if (jumpBtn.textContent !== jl) jumpBtn.textContent = jl;
    if (sprintBtn.textContent !== sl) sprintBtn.textContent = sl;
    const fl = player.armed ? 'Tir' : 'Coup'; // bare hands: the button punches
    if (fireBtn.textContent !== fl) fireBtn.textContent = fl;
    const el = driving ? 'Sortir' : shopItem === 'Armurerie' ? 'Armes' : shopItem === 'Vêtements' ? 'Habits' : isPad(shopItem) ? 'Aller' : shopItem ? 'Prendre' : 'Monter';
    if (enterBtn.textContent !== el) enterBtn.textContent = el;
    document.body.classList.toggle('no-vehicle', !driving && !nearVehicle && !shopItem);

    const car = driving instanceof Car ? driving : null;
    nitroBox.hidden = !car || !!car.def.noNitro;
    if (car) {
      nitroBar.style.width = (car.nitro * 100).toFixed(0) + '%';
      stateBar.style.width = ((1 - car.damage) * 100).toFixed(0) + '%';
      stateBar.style.background = car.damage > 0.7 ? '#e53935' : car.damage > 0.4 ? '#ffa726' : '#66bb6a';
      nitroBox.classList.toggle('on', car.boosting);
    }
    cam.boost += ((car?.boosting ? 1 : 0) - cam.boost) * Math.min(1, dt * 4);
    cam.scope += ((!driving && player.weapon.zoom && player.aimW > 0.6 ? 1 : 0) - cam.scope) * Math.min(1, dt * 6); // sniper scope
    player.hideGun = cam.scope > 0.5 || (cam.fp > 0.5 && cam.aimZoom > 1);
    document.body.classList.toggle('in-heli', driving?.kind === 'heli' || driving?.kind === 'plane');
    document.body.classList.toggle('in-boat', driving?.kind === 'boat');
    document.body.classList.toggle('no-nitro', driving instanceof Car && !!driving.def.noNitro); // bicycle, scooter: no use for that button
    if (hintBox.textContent !== hint) hintBox.textContent = hint;
    statT += dt;
    if (statT > 0.5) {
      statT = 0;
      stats.textContent = `${engine.getFps().toFixed(0)} FPS · ${QUALITY === 'low' ? 'qualité basse (?quality=low)' : 'qualité haute'}`;
    }
  });

  /** Bicycle / scooter: hips on the saddle, leaning forward, hands on the grips, feet on the turning pedals. */
  type RidePose = { saddle?: [number, number, number]; grips?: [number, number, number]; pedals?: [number, number, number][]; lean: number };
  const ridePose = (seatParent: TransformNode, gltfSpace: boolean, r: RidePose, crank?: TransformNode) => {
    const M = seatParent.computeWorldMatrix(true);
    const inv = M.clone().invert();
    const toWorld = (p: number[]) => Vector3.TransformCoordinates(new Vector3(gltfSpace ? -p[0] : p[0], p[1], p[2]), M); // glTF X is mirrored
    const right = Vector3.TransformNormal(Vector3.Right(), M).normalize();
    const fwd = Vector3.TransformNormal(new Vector3(0, 0, 1), M).normalize();
    const up = Vector3.Cross(fwd, right).normalize();
    const body = player.model.body;
    if (r.saddle) {
      const want = toWorld(r.saddle).add(up.scale(0.1)).add(fwd.scale(0.03));
      body.position.addInPlace(Vector3.TransformNormal(want.subtract(player.bonePos('Hips')), inv));
    }
    if (!r.grips) return; // a boat with a wheel: just seated
    // hands: the grip on each side of the bike
    const gL = toWorld(r.grips), gR = toWorld([-r.grips[0], r.grips[1], r.grips[2]]);
    const [lh, rh] = Vector3.Dot(gL.subtract(gR), right) < 0 ? [gL, gR] : [gR, gL];
    // lean forward until the hands can reach the grips (the sitting clip leans back)
    // the pelvis tips forward first (a flat back, like a real cyclist), then the spine if needed
    const spine = ['Spine', 'Spine1', 'Spine2'];
    const seated = !!r.saddle; // standing (scooter): only the back bends, the legs stay straight
    player.bendSpine(r.lean, seated ? ['Hips'] : spine);
    let total = r.lean;
    const reach = Vector3.Distance(player.bonePos('LeftArm'), player.bonePos('LeftForeArm')) + Vector3.Distance(player.bonePos('LeftForeArm'), player.bonePos('LeftHand'));
    for (let i = 0; i < 8 && Vector3.Distance(player.bonePos('LeftArm'), lh) > reach * 0.93; i++) { player.bendSpine(0.15, seated && i < 3 ? ['Hips'] : spine); total += 0.15; }
    player.bendSpine(-total * 0.75, ['Neck', 'Head']); // eyes on the road
    const elbow = up.scale(-0.6);
    player.ik2('LeftArm', 'LeftForeArm', 'LeftHand', lh, elbow.subtract(right.scale(0.8)));
    player.ik2('RightArm', 'RightForeArm', 'RightHand', rh, elbow.add(right.scale(0.8)));
    // feet: on the pedals, which turn with the crank
    if (r.pedals && crank) {
      const C = crank.computeWorldMatrix(true);
      const [p0, p1] = r.pedals.map((p) => Vector3.TransformCoordinates(new Vector3(p[0], p[1], p[2]), C).add(up.scale(0.06)));
      const [lf, rf] = Vector3.Dot(p0.subtract(p1), right) < 0 ? [p0, p1] : [p1, p0];
      const knee = fwd.add(up.scale(0.3));
      player.ik2('LeftUpLeg', 'LeftLeg', 'LeftFoot', lf, knee);
      player.ik2('RightUpLeg', 'RightLeg', 'RightFoot', rf, knee);
    }
  };

  // upper body follows the aim up / down (after the animations, before the render)
  scene.onAfterAnimationsObservable.add(() => {
    if (player.aimW > 0.05 && !driving) player.bendSpine(-cam.pitch * 0.9 * player.aimW);
    player.poseArms();
    const now = performance.now() / 1000;
    for (const n of npcs) n.postPose(now); // dead bodies: each its own pose; the wounded hold their wound
    if (!driving) player.postPose(now);
    for (const n of npcs) {
      if (!n.gun || !n.alive) continue;
      if (!n.action) n.pistolArms(n.aimAt, n.aimW);
      n.placeHeldGun();
    }
    player.floatOnWater();
    // driver: keep the top of the head under the roof (seat lowered as much as needed)
    if (driving) {
      const inv = driving.chassis.computeWorldMatrix(true).clone().invert();
      const top = player.model.nodes.has('HeadTop_End') ? player.bonePos('HeadTop_End') : player.bonePos('Head').add(new Vector3(0, 0.18, 0));
      const head = Vector3.TransformCoordinates(top, inv);
      headDrop = Math.min(0.6, Math.max(0, headDrop + head.y - (driving.roof - 0.07)));
      player.model.body.position.y = driving.seat().y - headDrop;
      if (driving instanceof Car && driving.def.ride) ridePose(driving.lean, true, driving.def.ride, driving.crank);
      else if (driving instanceof Boat) ridePose(driving.chassis, false, driving.ride);
    }
  });

  // ------------------------------------------------------------ HUD
  const armourBox = $('armour'), armourBar = $('armour-bar'), helmetBar = $('helmet-bar');
  const healthBar = $('health-bar') as HTMLElement, weaponBox = $('weapon'), cross = $('crosshair'), sight = $('sight'), zoomBtn = document.querySelector('.zoom-btn') as HTMLElement, zoomLabel = $('zoom-label'), hurtFx = $('hurt'), injBox = $('injuries'), hitBox = $('hitinfo');
  let injKey = '';
  let hurtFlash = 0, hitMark = 0;
  player.events.onHurt = () => { hurtFlash = 0.35; };
  player.events.onHitTarget = () => { hitMark = 0.15; };
  const updateHud = (dt: number) => {
    healthBar.style.width = `${(player.health / player.maxHealth) * 100}%`;
    armourBox.hidden = player.armour.vest <= 0 && player.armour.helmet <= 0;
    armourBar.style.width = `${player.armour.vest}%`;
    helmetBar.style.width = `${player.armour.helmet}%`;
    healthBar.style.background = player.health < 30 ? '#e53935' : '#66bb6a';
    const w = player.weapon, a = player.ammo[player.weaponIndex];
    const text = w.model && !w.melee ? `${w.name} · ${player.reloadT > 0 ? 'recharge…' : `${a.mag} / ${a.reserve}`}` : `${w.name} · clic : frapper, C : pied`;
    if (weaponBox.textContent !== text) weaponBox.textContent = text;
    cross.hidden = driving !== null || !player.armed || !player.alive || cam.fp > 0.6;
    sight.hidden = driving !== null || !player.armed || !player.alive || cam.fp < 0.6;
    document.body.classList.toggle('armed', !driving && player.armed && player.alive);
    document.body.classList.toggle('fp-aim', player.fpAim);
    document.body.classList.toggle('fists', !driving && player.alive && !player.weapon.model);
    document.body.classList.toggle('on-foot', !driving && player.alive && !player.swimming);
    document.body.classList.toggle('in-cover', !!player.cover);
    if (zoomBtn.textContent !== `🔍 x${cam.aimZoom}`) zoomBtn.textContent = `🔍 x${cam.aimZoom}`;
    zoomLabel.hidden = !player.fpAim || cam.aimZoom === 1;
    if (!zoomLabel.hidden) zoomLabel.textContent = `x${cam.aimZoom}`;
    weaponBox.hidden = driving !== null;
    hitMark = Math.max(0, hitMark - dt);
    cross.classList.toggle('hit', hitMark > 0);
    hurtFlash = Math.max(0, hurtFlash - dt);
    hurtFx.style.opacity = String(Math.max(hurtFlash * 2, player.alive ? (1 - player.health / player.maxHealth) * 0.35 : 0.8));
    if (!player.alive) hint = 'Tu es KO… retour dans un instant';
    // what the last shot / blow did inside the body
    hitInfo.t += dt;
    hitBox.hidden = hitInfo.t > 2.2 || !hitInfo.text;
    if (!hitBox.hidden && hitBox.textContent !== (hitInfo.kill ? '💀 ' : '') + hitInfo.text) {
      hitBox.textContent = (hitInfo.kill ? '💀 ' : '') + hitInfo.text;
      hitBox.classList.toggle('kill', hitInfo.kill);
    }
    // the player's own injuries
    const B: Record<string, string> = { legL: 'Jambe gauche cassée', legR: 'Jambe droite cassée', armL: 'Bras gauche cassé', armR: 'Bras droit cassé', pelvis: 'Bassin cassé', spine: 'Dos touché' };
    const lines = [...player.broken].map((b) => '🦴 ' + B[b]);
    if (player.noBreath) lines.push('🫁 Poumon touché : pas de sprint');
    if (player.bleed > 0.3) lines.push('🩸 ' + (player.bleed > 4 ? 'Hémorragie grave' : player.bleed > 1.5 ? 'Hémorragie' : 'Saigne un peu'));
    const k = lines.join('|');
    if (k !== injKey) { injKey = k; injBox.innerHTML = lines.map((l) => `<span>${l}</span>`).join(''); }
  };

  progress('Prêt !', 1);
  capLights(); // the glTF loader raised it on every model it loaded
  await scene.whenReadyAsync();
  $('loading').hidden = true;
  $('hud').hidden = false;
  // map: the game pauses while the big map is open
  map = new MapUI();
  let mapOpen = false;
  map.onToggle = (open) => { mapOpen = open; if (!open) clearPressed(); };
  initMiniGame();
  scene.onBeforeRenderObservable.add(() => {
    const dt = Math.min(0.1, engine.getDeltaTime() / 1000);
    const blips: Blip[] = [];
    for (const c of cars) if (c !== driving) blips.push({ x: c.position.x, z: c.position.z, kind: 'car' });
    for (const n of npcs) if (n.alive) blips.push({ x: n.feet.x, z: n.feet.z, kind: n.state === 'fight' ? 'enemy' : 'person' });
    const pos = driving ? driving.position : player.position;
    map.update(dt, { pos: { x: pos.x, z: pos.z }, heading: driving ? driving.yaw : player.yaw, camYaw: cam.yaw, blips });
  });
  // paused while the big map or a mini-game is open
  engine.runRenderLoop(() => { if (!mapOpen && !miniGameOpen() && !menus.paused) scene.render(); });
  menus.openCharsel(); // every start: pick (or keep) the character, then Jouer

  $('btn-help').addEventListener('click', () => { $('help').hidden = false; });
  $('btn-close-help').addEventListener('click', () => { $('help').hidden = true; });

  // test hooks
  (window as any).__weapons = WEAPONS;
  (window as any).__game = { V: Vector3, scene, engine, player, cars, npcs, cam, map, lamps, closeMiniGame, miniGameOpen, menus, wall: wallWeapons, castShot, CURL, fireBullet, meleeHit, hitInfo, get driving() { return driving; } };
  (window as any).__outfit = { apply: applyOutfit };
  (window as any).__sharks = sharks;
}

main().catch((e) => {
  console.error(e);
  progress('Erreur : ' + (e?.message ?? e) + '. Recharge la page.', 1);
});
