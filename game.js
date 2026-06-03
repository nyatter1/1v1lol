import * as THREE from "three";
import { FBXLoader } from "three/addons/loaders/FBXLoader.js";

const canvas = document.querySelector("#game");
const overlay = document.querySelector("#startOverlay");
const startButton = document.querySelector("#startButton");
const loadText = document.querySelector("#loadText");
const statePill = document.querySelector("#statePill");
const lockPill = document.querySelector("#lockPill");
const errorPanel = document.querySelector("#errorPanel");
const errorText = document.querySelector("#errorText");

const MODEL_PATHS = {
  idle: new URL("./assets/models/idle.fbx", import.meta.url).href,
  walking: new URL("./assets/models/walking.fbx", import.meta.url).href,
  jumping: new URL("./assets/models/jumping.fbx", import.meta.url).href,
};

const WALK_SPEED = 4.6;
const JUMP_FORCE = 7.8;
const GRAVITY = -21;
const CAMERA_DISTANCE = 5.7;
const CAMERA_TARGET_HEIGHT = 1.38;
const MODEL_FORWARD_OFFSET = Math.PI;

let ready = false;
let started = false;
let isLocked = false;
let verticalVelocity = 0;
let grounded = true;
let currentState = "loading";
let cameraYaw = 0;
let cameraPitch = 0.12;
let activeAction = null;
let mixer = null;
let actions = {};

const keys = new Set();
const clock = new THREE.Clock();
const moveVector = new THREE.Vector3();
const forwardVector = new THREE.Vector3();
const rightVector = new THREE.Vector3();
const desiredCameraPosition = new THREE.Vector3();
const cameraTarget = new THREE.Vector3();

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x9ecdf3);
scene.fog = new THREE.Fog(0x9ecdf3, 22, 66);

const camera = new THREE.PerspectiveCamera(65, 1, 0.1, 220);
camera.position.set(0, 3.2, CAMERA_DISTANCE);

const renderer = new THREE.WebGLRenderer({
  canvas,
  antialias: true,
  powerPreference: "high-performance",
});
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;

const player = new THREE.Group();
player.name = "Player";
scene.add(player);

buildWorld();
resize();
window.addEventListener("resize", resize);

loadCharacter()
  .then(() => {
    ready = true;
    startButton.disabled = false;
    startButton.textContent = "Start";
    loadText.textContent = "Ready";
    setState("idle");
  })
  .catch((error) => {
    console.error(error);
    showError(error);
  });

startButton.addEventListener("click", requestGameFocus);
canvas.addEventListener("click", () => {
  if (ready && started && !isLocked) {
    requestGameFocus();
  }
});

document.addEventListener("pointerlockchange", () => {
  isLocked = document.pointerLockElement === canvas;
  lockPill.textContent = isLocked ? "Locked" : "Paused";
  lockPill.classList.toggle("locked", isLocked);

  if (!isLocked) {
    keys.clear();
  }

  if (started && ready) {
    overlay.classList.toggle("hidden", isLocked);
    startButton.textContent = isLocked ? "Start" : "Resume";
  }
});

document.addEventListener("mousemove", (event) => {
  if (!isLocked) {
    return;
  }

  cameraYaw -= event.movementX * 0.0024;
  cameraPitch = THREE.MathUtils.clamp(
    cameraPitch - event.movementY * 0.0018,
    -0.36,
    0.78,
  );
});

window.addEventListener("keydown", (event) => {
  if (!isLocked || event.repeat) {
    return;
  }

  if (isGameKey(event.code)) {
    event.preventDefault();
    keys.add(event.code);
  }

  if (event.code === "Space" && grounded) {
    event.preventDefault();
    jump();
  }
});

window.addEventListener("keyup", (event) => {
  if (isGameKey(event.code)) {
    event.preventDefault();
    keys.delete(event.code);
  }
});

renderer.setAnimationLoop(() => {
  const delta = Math.min(clock.getDelta(), 0.04);
  update(delta);
  renderer.render(scene, camera);
});

async function loadCharacter() {
  const manager = new THREE.LoadingManager();
  manager.onProgress = (_url, loaded, total) => {
    const pct = total > 0 ? Math.round((loaded / total) * 100) : loaded * 33;
    startButton.textContent = `Loading ${Math.min(pct, 100)}%`;
  };

  const loader = new FBXLoader(manager);
  loadText.textContent = "Loading model";

  const [idleFbx, walkFbx, jumpFbx] = await Promise.all([
    loadFbx(loader, MODEL_PATHS.idle),
    loadFbx(loader, MODEL_PATHS.walking),
    loadFbx(loader, MODEL_PATHS.jumping),
  ]);

  prepareModel(idleFbx);
  fitModelToPlayer(idleFbx);
  player.add(idleFbx);

  mixer = new THREE.AnimationMixer(idleFbx);
  actions = {
    idle: createAction(idleFbx, "idle"),
    walking: createAction(walkFbx, "walking"),
    jumping: createAction(jumpFbx, "jumping"),
  };

  actions.idle.setLoop(THREE.LoopRepeat);
  actions.walking.setLoop(THREE.LoopRepeat);
  actions.jumping.setLoop(THREE.LoopOnce, 1);
  actions.jumping.clampWhenFinished = true;
  actions.walking.timeScale = 1.08;
  actions.jumping.timeScale = 1.18;

  activeAction = actions.idle;
  activeAction.play();
}

function loadFbx(loader, url) {
  return new Promise((resolve, reject) => {
    loader.load(url, resolve, undefined, reject);
  });
}

function prepareModel(model) {
  model.traverse((child) => {
    if (!child.isMesh) {
      return;
    }

    child.castShadow = true;
    child.receiveShadow = true;

    if (child.material) {
      const materials = Array.isArray(child.material) ? child.material : [child.material];
      materials.forEach((material) => {
        material.side = THREE.FrontSide;
        material.needsUpdate = true;
      });
    }
  });
}

function fitModelToPlayer(model) {
  model.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(model);
  const size = box.getSize(new THREE.Vector3());
  const height = Math.max(size.y, 1);
  const scale = 1.86 / height;

  model.scale.setScalar(scale);
  model.updateMatrixWorld(true);

  const fittedBox = new THREE.Box3().setFromObject(model);
  const center = fittedBox.getCenter(new THREE.Vector3());
  model.position.x -= center.x;
  model.position.z -= center.z;
  model.position.y -= fittedBox.min.y;
}

function createAction(sourceFbx, name) {
  const clip = sourceFbx.animations?.[0];

  if (!clip) {
    throw new Error(`${name}.fbx does not contain an animation clip.`);
  }

  const clonedClip = clip.clone();
  clonedClip.name = name;
  return mixer.clipAction(clonedClip);
}

function requestGameFocus() {
  if (!ready) {
    return;
  }

  started = true;
  overlay.classList.add("hidden");
  canvas.focus();

  const lockRequest = canvas.requestPointerLock?.();
  if (lockRequest?.catch) {
    lockRequest.catch(() => {
      overlay.classList.remove("hidden");
    });
  }
}

function update(delta) {
  if (mixer) {
    mixer.update(delta);
  }

  updateMovement(delta);
  updateCamera(delta);
}

function updateMovement(delta) {
  moveVector.set(0, 0, 0);

  if (isLocked && ready) {
    const sin = Math.sin(cameraYaw);
    const cos = Math.cos(cameraYaw);

    forwardVector.set(-sin, 0, -cos);
    rightVector.set(cos, 0, -sin);

    if (keys.has("KeyW") || keys.has("ArrowUp")) moveVector.add(forwardVector);
    if (keys.has("KeyS") || keys.has("ArrowDown")) moveVector.sub(forwardVector);
    if (keys.has("KeyD") || keys.has("ArrowRight")) moveVector.add(rightVector);
    if (keys.has("KeyA") || keys.has("ArrowLeft")) moveVector.sub(rightVector);
  }

  const moving = moveVector.lengthSq() > 0.001;

  if (moving) {
    moveVector.normalize();
    player.position.addScaledVector(moveVector, WALK_SPEED * delta);
    clampToArena();

    const targetYaw = Math.atan2(moveVector.x, moveVector.z) + MODEL_FORWARD_OFFSET;
    player.rotation.y = dampAngle(player.rotation.y, targetYaw, 16, delta);
  }

  if (!grounded) {
    verticalVelocity += GRAVITY * delta;
    player.position.y += verticalVelocity * delta;

    if (player.position.y <= 0) {
      player.position.y = 0;
      verticalVelocity = 0;
      grounded = true;
    }
  }

  if (!grounded) {
    setState("jumping");
  } else if (moving) {
    setState("walking");
  } else {
    setState("idle");
  }
}

function updateCamera(delta) {
  const horizontalDistance = CAMERA_DISTANCE * Math.cos(cameraPitch);
  const cameraHeight = CAMERA_TARGET_HEIGHT + CAMERA_DISTANCE * Math.sin(cameraPitch);
  const sin = Math.sin(cameraYaw);
  const cos = Math.cos(cameraYaw);

  desiredCameraPosition.set(
    player.position.x + sin * horizontalDistance,
    player.position.y + cameraHeight,
    player.position.z + cos * horizontalDistance,
  );

  camera.position.lerp(desiredCameraPosition, 1 - Math.exp(-11 * delta));
  cameraTarget.set(
    player.position.x,
    player.position.y + CAMERA_TARGET_HEIGHT,
    player.position.z,
  );
  camera.lookAt(cameraTarget);
}

function jump() {
  grounded = false;
  verticalVelocity = JUMP_FORCE;
  actions.jumping.reset();
  setAction(actions.jumping, 0.08);
  setState("jumping");
}

function setState(nextState) {
  if (currentState === nextState) {
    return;
  }

  currentState = nextState;
  statePill.textContent =
    nextState === "idle" ? "Idle" : nextState === "walking" ? "Walking" : "Jumping";
  statePill.className = nextState;

  if (!actions.idle) {
    return;
  }

  if (nextState === "jumping") {
    setAction(actions.jumping, 0.08);
  } else if (nextState === "walking") {
    setAction(actions.walking, 0.16);
  } else {
    setAction(actions.idle, 0.2);
  }
}

function setAction(nextAction, fadeDuration) {
  if (!nextAction || activeAction === nextAction) {
    return;
  }

  const previousAction = activeAction;
  activeAction = nextAction;
  activeAction.enabled = true;
  activeAction.reset();
  activeAction.play();

  if (previousAction) {
    previousAction.crossFadeTo(activeAction, fadeDuration, false);
  }
}

function clampToArena() {
  const radius = 28;
  const flatPosition = new THREE.Vector2(player.position.x, player.position.z);

  if (flatPosition.length() <= radius) {
    return;
  }

  flatPosition.setLength(radius);
  player.position.x = flatPosition.x;
  player.position.z = flatPosition.y;
}

function dampAngle(current, target, lambda, delta) {
  const difference = Math.atan2(Math.sin(target - current), Math.cos(target - current));
  return current + difference * (1 - Math.exp(-lambda * delta));
}

function isGameKey(code) {
  return [
    "KeyW",
    "KeyA",
    "KeyS",
    "KeyD",
    "ArrowUp",
    "ArrowLeft",
    "ArrowDown",
    "ArrowRight",
    "Space",
  ].includes(code);
}

function buildWorld() {
  const hemiLight = new THREE.HemisphereLight(0xeaf6ff, 0x3c5f45, 2.3);
  scene.add(hemiLight);

  const sunLight = new THREE.DirectionalLight(0xffffff, 2.4);
  sunLight.position.set(-8, 14, 7);
  sunLight.castShadow = true;
  sunLight.shadow.mapSize.set(2048, 2048);
  sunLight.shadow.camera.left = -32;
  sunLight.shadow.camera.right = 32;
  sunLight.shadow.camera.top = 32;
  sunLight.shadow.camera.bottom = -32;
  scene.add(sunLight);

  const groundMaterial = new THREE.MeshStandardMaterial({
    color: 0x6f9f5f,
    roughness: 0.9,
    metalness: 0.02,
  });
  const ground = new THREE.Mesh(new THREE.CircleGeometry(30, 96), groundMaterial);
  ground.rotation.x = -Math.PI / 2;
  ground.receiveShadow = true;
  scene.add(ground);

  const ring = new THREE.Mesh(
    new THREE.TorusGeometry(30, 0.08, 10, 160),
    new THREE.MeshStandardMaterial({ color: 0xd8b45e, roughness: 0.72 }),
  );
  ring.rotation.x = Math.PI / 2;
  ring.position.y = 0.08;
  ring.receiveShadow = true;
  scene.add(ring);

  const grid = new THREE.GridHelper(56, 28, 0xd6ead1, 0x87ad7c);
  grid.position.y = 0.012;
  scene.add(grid);

  const wood = new THREE.MeshStandardMaterial({
    color: 0xa7794c,
    roughness: 0.82,
    metalness: 0.04,
  });
  const blue = new THREE.MeshStandardMaterial({
    color: 0x3d83c9,
    roughness: 0.7,
    metalness: 0.05,
  });
  const stone = new THREE.MeshStandardMaterial({
    color: 0x9ca3af,
    roughness: 0.86,
    metalness: 0.01,
  });

  addBox({ x: -8, y: 0.5, z: -7 }, { x: 3.2, y: 1, z: 1.4 }, wood);
  addBox({ x: -8, y: 1.55, z: -7 }, { x: 2.6, y: 1.1, z: 1.1 }, wood);
  addBox({ x: 8, y: 0.55, z: -6 }, { x: 2.4, y: 1.1, z: 2.4 }, blue);
  addBox({ x: 9.3, y: 1.65, z: -4.7 }, { x: 1.2, y: 1, z: 1.2 }, blue);
  addBox({ x: -3, y: 0.35, z: 8 }, { x: 4.8, y: 0.7, z: 1.5 }, stone);
  addBox({ x: 4.5, y: 0.35, z: 8.5 }, { x: 1.4, y: 0.7, z: 4 }, wood);

  const ramp = new THREE.Mesh(new THREE.BoxGeometry(4.6, 0.32, 7), wood);
  ramp.position.set(2.8, 0.68, -12);
  ramp.rotation.x = -0.43;
  ramp.castShadow = true;
  ramp.receiveShadow = true;
  scene.add(ramp);

  for (let i = 0; i < 14; i += 1) {
    const angle = (i / 14) * Math.PI * 2;
    const radius = 22 + (i % 2) * 2.6;
    addPost(Math.cos(angle) * radius, Math.sin(angle) * radius, i);
  }
}

function addBox(position, scale, material) {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(scale.x, scale.y, scale.z), material);
  mesh.position.set(position.x, position.y, position.z);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  scene.add(mesh);
}

function addPost(x, z, index) {
  const trunk = new THREE.Mesh(
    new THREE.CylinderGeometry(0.16, 0.22, 2.6, 7),
    new THREE.MeshStandardMaterial({ color: 0x7a5133, roughness: 0.88 }),
  );
  trunk.position.set(x, 1.3, z);
  trunk.castShadow = true;
  scene.add(trunk);

  const banner = new THREE.Mesh(
    new THREE.BoxGeometry(0.1, 1.25, 1.1),
    new THREE.MeshStandardMaterial({
      color: index % 3 === 0 ? 0xef4444 : index % 3 === 1 ? 0x14b8a6 : 0xfacc15,
      roughness: 0.68,
    }),
  );
  banner.position.set(x, 2.25, z);
  banner.rotation.y = index * 0.31;
  banner.castShadow = true;
  scene.add(banner);
}

function resize() {
  const width = window.innerWidth;
  const height = window.innerHeight;
  renderer.setSize(width, height, false);
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  camera.aspect = width / height;
  camera.updateProjectionMatrix();
}

function showError(error) {
  startButton.disabled = true;
  startButton.textContent = "Load failed";
  loadText.textContent = "Check the browser console";
  errorText.textContent = error?.message || String(error);
  errorPanel.hidden = false;
}
