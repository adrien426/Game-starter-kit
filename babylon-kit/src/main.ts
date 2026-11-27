// Babylon Kit: Babylon.js 9 + Havok physics. Entry point: engine, lights,
// sky, shadows, post-processing, game loop (fixed 60 Hz physics step).
import '@babylonjs/loaders/glTF';
import {
  Engine, Scene, Vector3, Color3, Color4, HavokPlugin, DirectionalLight, HemisphericLight, CubeTexture,
  CascadedShadowGenerator, ShadowGenerator, DefaultRenderingPipeline, ImageProcessingConfiguration,
  MeshBuilder, MeshoptCompression, PhysicsEngineV2,
} from '@babylonjs/core';
import { SkyMaterial } from '@babylonjs/materials/sky';
import HavokPhysics from '@babylonjs/havok';
import havokWasm from '@babylonjs/havok/lib/esm/HavokPhysics.wasm?url';
import { QUALITY, PHYSICS, PLAYER, CAR_SPAWNS, PLAYER_SPAWN, CAMERA } from './config';
import { initInput, moveAxes, wasPressed, isDown } from './input';
import { createWorld } from './world';
import { Player } from './player';
import { Car } from './vehicle';
import { FollowCam } from './camera';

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

  progress('Construction de la ville…', 0.2);
  const world = await createWorld(scene, shadows);
  const player = await Player.create(scene, shadows, new Vector3(...PLAYER_SPAWN), (t) => progress(t, 0.5));
  progress('Chargement des voitures…', 0.75);
  const cars = await Promise.all(CAR_SPAWNS.map(([t, x, z, h]) => Car.create(scene, shadows, t, x, z, h)));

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
  let driving: Car | null = null;
  let hint = '';
  const nearestCar = () => {
    let best: Car | null = null, bd = PLAYER.enterCarDistance;
    for (const c of cars) {
      const d = Vector3.Distance(c.position, player.position);
      if (d < bd) { bd = d; best = c; }
    }
    return best;
  };

  scene.onBeforeStepObservable.add(() => {
    const dt = PHYSICS.step;
    if (wasPressed('KeyF')) {
      if (driving) {
        if (Math.abs(driving.speed) < 4) {
          player.exitCar(driving.exitPoint(), driving.yaw);
          driving = null;
        }
      } else {
        const c = nearestCar();
        if (c) { driving = c; player.enterCar(c.chassis, c.seat()); cam.yaw = c.yaw; }
      }
    }
    if (driving && wasPressed('KeyR')) driving.reset(scene);

    player.step(dt, cam.yaw);
    for (const c of cars) {
      if (c === driving) {
        const a = moveAxes();
        c.step(dt, { throttle: a.y, steer: a.x, handbrake: isDown('Space') }, physics);
      } else c.step(dt, null, physics);
    }
    world.update(dt, player.position);

    // hint text
    const near = !driving && nearestCar();
    hint = driving ? (Math.abs(driving.speed) < 4 ? 'F : descendre' : '') : near ? `F : monter dans la ${near.def.name}` : '';
  });

  const kmh = $('kmh'), speedBox = $('speed'), hintBox = $('hint'), stats = $('stats');
  let statT = 0;
  scene.onBeforeRenderObservable.add(() => {
    const dt = Math.min(0.1, engine.getDeltaTime() / 1000);
    player.anim.update(dt);
    if (driving) {
      const t = driving.position.add(new Vector3(0, 1.3, 0));
      cam.update(dt, t, { yaw: driving.yaw, speed: driving.speed, body: driving.body });
      kmh.textContent = String(Math.round(Math.abs(driving.speed) * 3.6));
    } else {
      cam.update(dt, player.position.add(new Vector3(0, CAMERA.height, 0)));
    }
    speedBox.hidden = !driving;
    if (hintBox.textContent !== hint) hintBox.textContent = hint;
    statT += dt;
    if (statT > 0.5) {
      statT = 0;
      stats.textContent = `${engine.getFps().toFixed(0)} FPS · ${QUALITY === 'low' ? 'qualité basse (?quality=low)' : 'qualité haute'}`;
    }
  });

  progress('Prêt !', 1);
  await scene.whenReadyAsync();
  $('loading').hidden = true;
  $('hud').hidden = false;
  engine.runRenderLoop(() => scene.render());

  $('btn-help').addEventListener('click', () => { $('help').hidden = false; });
  $('btn-close-help').addEventListener('click', () => { $('help').hidden = true; });

  // test hooks
  (window as any).__game = { V: Vector3, scene, engine, player, cars, cam, get driving() { return driving; } };
}

main().catch((e) => {
  console.error(e);
  progress('Erreur : ' + (e?.message ?? e) + '. Recharge la page.', 1);
});
