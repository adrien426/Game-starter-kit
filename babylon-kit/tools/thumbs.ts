// Renders each weapon of config.ts from the side, centred, on a transparent background.
import '@babylonjs/loaders/glTF';
import { Engine, Scene, ArcRotateCamera, HemisphericLight, DirectionalLight, Vector3, Color4, LoadAssetContainerAsync, TransformNode, MeshoptCompression, CubeTexture, Quaternion } from '@babylonjs/core';
import { WEAPONS } from '../src/config';

MeshoptCompression.Configuration.decoder.url = new URL('../lib/meshopt_decoder.js', location.href).href;
const canvas = document.getElementById('c') as HTMLCanvasElement;
const engine = new Engine(canvas, true, { preserveDrawingBuffer: true, premultipliedAlpha: false });
const scene = new Scene(engine);
scene.clearColor = new Color4(0, 0, 0, 0);
scene.environmentTexture = CubeTexture.CreateFromPrefilteredData('../env/environmentSpecular.env', scene);
new HemisphericLight('h', new Vector3(0, 1, 0), scene).intensity = 0.9;
const sun = new DirectionalLight('s', new Vector3(-0.3, -1, 0.6), scene); sun.intensity = 2.2;
const cam = new ArcRotateCamera('c', -Math.PI, Math.PI / 2, 2, Vector3.Zero(), scene); // looking from the side (+X)
cam.mode = ArcRotateCamera.ORTHOGRAPHIC_CAMERA;

(window as any).thumbs = async () => {
  const out: Record<string, string> = {};
  for (const w of WEAPONS) {
    if (!w.model) continue;
    const c = await LoadAssetContainerAsync('../' + w.model, scene);
    c.addAllToScene();
    const root = c.rootNodes[0] as TransformNode;
    if (w.flip) root.rotationQuaternion = Quaternion.RotationAxis(Vector3.Up(), Math.PI).multiply(root.rotationQuaternion ?? Quaternion.Identity());
    root.computeWorldMatrix(true);
    const { min, max } = root.getHierarchyBoundingVectors(true);
    const center = min.add(max).scale(0.5), size = max.subtract(min);
    cam.target = center;
    cam.alpha = 0; cam.beta = Math.PI / 2; cam.radius = 5; // camera on +X: the muzzle (+Z) points to the right of the picture
    const half = Math.max(size.z / 2, size.y) * 1.08;
    cam.orthoLeft = -half; cam.orthoRight = half; cam.orthoTop = half / 2; cam.orthoBottom = -half / 2;
    await scene.whenReadyAsync();
    scene.render(); scene.render();
    out[w.id] = canvas.toDataURL('image/png');
    c.removeAllFromScene();
    c.dispose();
  }
  return out;
};
(window as any).ready = true;
