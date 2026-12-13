import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import type { Endpoint, World, WorldPick, Zone } from "./model.ts";

const colors = {
  process: 0x63d6d0,
  kernel: 0xf2b96f,
  files: 0xb0a3eb,
  memory: 0x9aca86,
  terminal: 0xe9ce92,
  pipe: 0x68c1dc,
  network: 0x88a6ba,
};
const locations: Record<Zone, [number, number, number]> = {
  process: [-11.5, 1.4, 0],
  kernel: [0, 2, 0],
  files: [12, 1.5, -2],
  memory: [0, 1.8, -12.5],
  terminal: [0, 2, 13],
  network: [12.5, 1.2, 10.5],
  pipe: [-10, 3, 8],
};

interface Label {
  element: HTMLButtonElement;
  point: THREE.Vector3;
  priority: number;
  pickKey: string;
}

export interface ComputerScene {
  update(world: World): void;
  visit(zone: Zone): void;
  focusPick(pick: WorldPick): void;
  walk(): void;
  overview(): void;
  follow(pid: number | null): void;
  move(direction: string): void;
  dispose(): void;
}

const MAX_PROCESS_PODS = 48;
const MAX_FILE_TOWERS = 28;
const MAX_PIPES = 20;

const pickId = (pick: WorldPick) =>
  pick.kind === "process"
    ? `process:${pick.pid}`
    : pick.kind === "file"
      ? `file:${pick.path}`
      : pick.kind === "pipe"
        ? `pipe:${pick.id}`
        : `zone:${pick.zone}`;

/** Geometry is illustrative. Only the projection's observed processes, pipes, files and transfers are animated. */
export function createComputerScene(
  host: HTMLElement,
  onPick: (pick: WorldPick) => void,
  cameraChanged: (mode: string) => void,
): ComputerScene {
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x071b22);
  scene.fog = new THREE.FogExp2(0x071b22, 0.011);

  const camera = new THREE.PerspectiveCamera(47, 1, 0.1, 200);
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 1.6));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.32;
  renderer.domElement.tabIndex = 0;
  renderer.domElement.setAttribute(
    "aria-label",
    "Explorable computer interior. Click any component to inspect it. Drag to look around. In walk mode use W A S D or arrow keys to move, Q and E to change height. Escape returns to overview.",
  );
  host.prepend(renderer.domElement);

  const overlay = document.createElement("div");
  overlay.className = "world-labels";
  host.append(overlay);

  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = false;
  controls.maxPolarAngle = Math.PI / 2.04;
  controls.minDistance = 4;
  controls.maxDistance = 75;

  // Multi-point studio lighting for architectural depth
  scene.add(new THREE.HemisphereLight(0xbce8ec, 0x10222b, 2.0));
  const sun = new THREE.DirectionalLight(0xffe2b8, 2.9);
  sun.position.set(10, 28, 16);
  scene.add(sun);
  const rim = new THREE.DirectionalLight(0x69c6d6, 1.7);
  rim.position.set(-16, 12, -14);
  scene.add(rim);
  const kernelLight = new THREE.PointLight(0xffcb7d, 12, 22, 1.6);
  kernelLight.position.set(0, 3.6, 0);
  scene.add(kernelLight);

  const materials = new Set<THREE.Material>();
  const material = (
    color: number,
    emissive = 0,
    opacity = 1,
    roughness = 0.48,
    metalness = 0.38,
    emissiveIntensity = 0.55,
  ) => {
    const value = new THREE.MeshStandardMaterial({
      color,
      emissive,
      emissiveIntensity,
      roughness,
      metalness,
      transparent: opacity < 1,
      opacity,
    });
    materials.add(value);
    return value;
  };

  const baseMat = material(0x13373d, 0x051418, 1, 0.65, 0.25);
  const deckMat = material(0x0d2830, 0x030e12, 1, 0.58, 0.35);
  const edgeMat = material(0x2f5f68, 0x0c2228, 1, 0.42, 0.55);
  const darkMat = material(0x0e2932, 0x041218, 1, 0.5, 0.45);
  const copperMat = material(0xd79d52, 0x5c320a, 1, 0.32, 0.72, 0.5);
  const goldMat = material(colors.kernel, 0x854911, 1, 0.28, 0.65, 0.68);
  const activeMat = material(0xffe09c, 0xffbe5c, 1, 0.25, 0.45, 0.9);
  const errorMat = material(0xf08a72, 0xc84b34, 1, 0.35, 0.3, 0.85);
  const glassPipeMat = material(0x7fd6ec, 0x2c839e, 0.62, 0.18, 0.15, 0.65);
  const glassDomeMat = material(0xa8efe7, 0x3baba2, 0.45, 0.16, 0.12, 0.6);
  const barrierMat = material(0xdc826c, 0x993d2b, 0.65, 0.3, 0.2, 0.7);
  const zoneMaterials = Object.fromEntries(
    Object.entries(colors).map(([zone, color]) => [
      zone,
      material(color, color, 1, 0.42, 0.42, 0.48),
    ]),
  ) as Record<Zone, THREE.MeshStandardMaterial>;

  const tagPick = (object: THREE.Object3D, pick: WorldPick) => {
    object.traverse((child) => {
      if (child instanceof THREE.Mesh) child.userData.pick = pick;
    });
    return object;
  };

  const box = (
    parent: THREE.Object3D,
    x: number,
    y: number,
    z: number,
    width: number,
    height: number,
    depth: number,
    mat: THREE.Material,
  ) => {
    const mesh = new THREE.Mesh(
      new THREE.BoxGeometry(width, height, depth),
      mat,
    );
    mesh.position.set(x, y, z);
    parent.add(mesh);
    return mesh;
  };

  const cylinder = (
    parent: THREE.Object3D,
    point: THREE.Vector3,
    radiusTop: number,
    radiusBottom: number,
    height: number,
    mat: THREE.Material,
    sides = 8,
  ) => {
    const mesh = new THREE.Mesh(
      new THREE.CylinderGeometry(radiusTop, radiusBottom, height, sides),
      mat,
    );
    mesh.position.copy(point);
    parent.add(mesh);
    return mesh;
  };

  const addPath = (
    points: THREE.Vector3[],
    color: number,
    radius = 0.055,
    parent: THREE.Object3D = scene,
    opacity = 1,
  ) => {
    const curve = new THREE.CatmullRomCurve3(points);
    const mat = material(color, color, opacity, 0.35, 0.35, 0.75);
    const mesh = new THREE.Mesh(
      new THREE.TubeGeometry(curve, 32, radius, 8, false),
      mat,
    );
    mesh.userData.ownMaterial = true;
    parent.add(mesh);
    return curve;
  };

  // --- Architectural Motherboard Base ---
  box(scene, 0, -0.55, 0, 46, 0.75, 38, baseMat);
  box(scene, 0, -0.15, 0, 44.2, 0.14, 36.2, deckMat);
  // Perimeter chassis rails
  box(scene, -22.7, 0.08, 0, 0.38, 0.85, 38, edgeMat);
  box(scene, 22.7, 0.08, 0, 0.38, 0.85, 38, edgeMat);
  box(scene, 0, 0.08, -18.7, 45.6, 0.85, 0.38, edgeMat);
  box(scene, 0, 0.08, 18.7, 45.6, 0.85, 0.38, edgeMat);
  // Corner anchor beacons
  for (const [cx, cz] of [
    [-21.8, -17.8],
    [21.8, -17.8],
    [-21.8, 17.8],
    [21.8, 17.8],
  ]) {
    box(scene, cx, 0.55, cz, 0.9, 1.3, 0.9, darkMat);
    box(scene, cx, 1.24, cz, 0.55, 0.14, 0.55, copperMat);
  }

  const grid = new THREE.GridHelper(44, 44, 0x2c565e, 0x1a3e46);
  grid.position.y = -0.07;
  scene.add(grid);

  // Decorative PCB gold contact edge pins & SMD capacitor rows
  for (let i = 0; i < 15; i++) {
    box(scene, -19.5 + i * 2.8, 0.02, -17.3, 1.35, 0.14, 0.42, copperMat);
    if (i < 10)
      box(scene, 20.6, 0.16, -12.5 + i * 2.7, 1.6, 0.45, 1.2, darkMat);
  }

  // Distinct zone foundation pads
  const addPad = (
    x: number,
    z: number,
    w: number,
    d: number,
    accent: THREE.Material,
  ) => {
    box(scene, x, -0.02, z, w, 0.12, d, darkMat);
    box(scene, x, 0.05, z - d / 2 + 0.06, w, 0.06, 0.1, accent);
    box(scene, x, 0.05, z + d / 2 - 0.06, w, 0.06, 0.1, accent);
  };
  addPad(-11.5, 0, 12.2, 13.4, zoneMaterials.process);
  addPad(12.0, -2, 10.2, 12.2, zoneMaterials.files);
  addPad(0, -12.5, 12.4, 5.8, zoneMaterials.memory);
  addPad(0, 13, 8.2, 4.2, zoneMaterials.terminal);
  addPad(12.5, 10.5, 5.2, 4.2, zoneMaterials.network);

  // Motherboard bus conduits connecting zones to Kernel
  for (const zone of [
    "process",
    "files",
    "memory",
    "terminal",
    "network",
  ] as Zone[]) {
    const [x, , z] = locations[zone];
    addPath(
      [
        new THREE.Vector3(x, 0.05, z),
        new THREE.Vector3(x * 0.52, 0.05, z * 0.85),
        new THREE.Vector3(x * 0.25, 0.05, z * 0.25),
        new THREE.Vector3(0, 0.05, 0),
      ],
      0x2f5f68,
      0.042,
    );
  }

  // --- Kernel Hub (clickable) ---
  const kernelGroup = new THREE.Group();
  scene.add(kernelGroup);
  cylinder(kernelGroup, new THREE.Vector3(0, 0.3, 0), 3.3, 3.6, 0.55, darkMat, 8);
  cylinder(kernelGroup, new THREE.Vector3(0, 0.68, 0), 2.85, 3.05, 0.22, copperMat, 8);
  box(kernelGroup, 0, 1.55, 0, 3.3, 1.45, 3.3, darkMat);
  // Glowing inner kernel core
  const kernelCore = cylinder(
    kernelGroup,
    new THREE.Vector3(0, 1.8, 0),
    0.95,
    0.95,
    1.85,
    goldMat,
    12,
  );
  // Radial heatsink fins
  for (let i = 0; i < 9; i++)
    box(kernelGroup, -1.4 + i * 0.35, 2.45, 0, 0.14, 0.44, 3.25, edgeMat);
  const outerRing = new THREE.Mesh(
    new THREE.TorusGeometry(2.75, 0.065, 10, 64),
    goldMat,
  );
  outerRing.rotation.x = Math.PI / 2;
  outerRing.position.y = 2.7;
  kernelGroup.add(outerRing);
  const innerRing = new THREE.Mesh(
    new THREE.TorusGeometry(1.7, 0.045, 8, 48),
    copperMat,
  );
  innerRing.rotation.x = Math.PI / 2;
  innerRing.position.y = 3.05;
  kernelGroup.add(innerRing);
  tagPick(kernelGroup, { kind: "zone", zone: "kernel" });

  // --- Memory DIMM Rack (clickable, dynamic segment heights updated with memory calls/regions) ---
  const memoryGroup = new THREE.Group();
  scene.add(memoryGroup);
  const memoryBars: THREE.Mesh[] = [];
  for (let i = 0; i < 6; i++) {
    const x = -4.6 + i * 1.84;
    box(memoryGroup, x, 0.14, -12.5, 0.72, 0.18, 4.7, copperMat);
    box(memoryGroup, x, 1.3, -12.5, 0.44, 2.35, 4.3, material(0x3a614e));
    for (let j = 0; j < 4; j++)
      box(memoryGroup, x + 0.24, 1.38, -13.9 + j * 0.93, 0.1, 0.82, 0.62, darkMat);
    const led = box(
      memoryGroup,
      x,
      2.56,
      -12.5,
      0.24,
      0.14,
      4.15,
      zoneMaterials.memory,
    );
    memoryBars.push(led);
  }
  tagPick(memoryGroup, { kind: "zone", zone: "memory" });

  // --- Terminal Console (clickable) ---
  const terminalGroup = new THREE.Group();
  scene.add(terminalGroup);
  box(terminalGroup, 0, 0.48, 13, 6.8, 0.78, 2.7, darkMat);
  box(terminalGroup, -2.4, 1.15, 13.4, 0.42, 1.1, 0.42, edgeMat);
  box(terminalGroup, 2.4, 1.15, 13.4, 0.42, 1.1, 0.42, edgeMat);
  const monitor = box(terminalGroup, 0, 2.75, 13.2, 6.4, 3.0, 0.4, edgeMat);
  box(terminalGroup, 0, 1.32, 13.2, 6.4, 0.08, 0.48, zoneMaterials.terminal);
  const screenCanvas = document.createElement("canvas");
  screenCanvas.width = 768;
  screenCanvas.height = 320;
  const context = screenCanvas.getContext("2d")!;
  const screenTexture = new THREE.CanvasTexture(screenCanvas);
  screenTexture.colorSpace = THREE.SRGBColorSpace;
  const screenMaterial = new THREE.MeshBasicMaterial({ map: screenTexture });
  materials.add(screenMaterial);
  const screen = new THREE.Mesh(
    new THREE.PlaneGeometry(5.95, 2.55),
    screenMaterial,
  );
  screen.position.copy(monitor.position).add(new THREE.Vector3(0, 0, 0.22));
  terminalGroup.add(screen);
  tagPick(terminalGroup, { kind: "zone", zone: "terminal" });

  // --- Network Port (clickable, with isolation barrier) ---
  const networkGroup = new THREE.Group();
  scene.add(networkGroup);
  box(networkGroup, 12.5, 0.85, 10.5, 3.3, 1.65, 2.3, darkMat);
  for (let i = 0; i < 4; i++)
    box(
      networkGroup,
      11.35 + i * 0.75,
      1.05,
      11.68,
      0.46,
      0.55,
      0.12,
      zoneMaterials.network,
    );
  // Visual isolation barrier rail signifying --unshare-net
  box(networkGroup, 12.5, 1.9, 10.5, 3.6, 0.08, 2.6, barrierMat);
  tagPick(networkGroup, { kind: "zone", zone: "network" });

  const dynamic = new THREE.Group();
  const routes = new THREE.Group();
  scene.add(dynamic, routes);

  let labels: Label[] = [],
    signature = "",
    currentEvent = -1,
    transferSignature = "",
    followed: number | null = null,
    hoveredPickKey = "",
    activeWorld: World | null = null;

  let mode: "orbit" | "walk" = "orbit",
    yaw = 0,
    pitch = 0,
    dragging = false,
    pointerMoved = 0,
    down = { x: 0, y: 0 };

  let curve: THREE.CatmullRomCurve3 | null = null,
    particles: THREE.Mesh[] = [],
    eventTime = 0;

  const processPoints = new Map<string, THREE.Vector3>(),
    filePoints = new Map<string, THREE.Vector3>(),
    pipePoints = new Map<string, THREE.Vector3>();

  const raycaster = new THREE.Raycaster();
  const pointerNdc = new THREE.Vector2();
  const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
  const activeKeys = new Set<string>();

  const clearGroup = (group: THREE.Group) => {
    for (const item of [...group.children]) {
      item.traverse((child) => {
        if (child instanceof THREE.Mesh) {
          child.geometry.dispose();
          if (child.userData.ownMaterial) {
            (child.material as THREE.Material).dispose();
            materials.delete(child.material as THREE.Material);
          }
        }
      });
      group.remove(item);
    }
  };

  function addLabel(
    text: string,
    point: THREE.Vector3,
    className: string,
    pick: WorldPick,
    priority: number,
  ) {
    const element = document.createElement("button");
    element.type = "button";
    element.className = `world-label ${className}`;
    element.textContent = text;
    element.addEventListener("click", () => handlePick(pick));
    overlay.append(element);
    labels.push({ element, point, priority, pickKey: pickId(pick) });
  }

  function handlePick(pick: WorldPick) {
    if (pick.kind === "process") {
      followed = pick.pid;
      focusProcess(pick.pid);
    } else if (pick.kind === "file") {
      focusPoint(filePoints.get(pick.path), pick.path.split("/").pop() || "File", "files");
    } else if (pick.kind === "pipe") {
      focusPoint(pipePoints.get(pick.id), `pipe:${pick.id}`, "pipe");
    } else {
      visit(pick.zone);
    }
    onPick(pick);
  }

  const pointFor = (endpoint: Endpoint) => {
    const collection =
      endpoint.zone === "process"
        ? processPoints
        : endpoint.zone === "pipe"
          ? pipePoints
          : endpoint.zone === "files"
            ? filePoints
            : null;
    return (
      collection?.get(endpoint.key || "")?.clone() ||
      new THREE.Vector3(...locations[endpoint.zone])
    );
  };

  function selectProcessesForStage(next: World) {
    if (next.processes.length <= MAX_PROCESS_PODS)
      return { visible: next.processes, overflow: 0 };
    const prioritized = new Set<number>();
    if (next.activePid) prioritized.add(next.activePid);
    if (followed) prioritized.add(followed);
    const ordered = [
      ...next.processes.filter((p) => prioritized.has(p.pid)),
      ...next.processes.filter((p) => !prioritized.has(p.pid)),
    ];
    return {
      visible: ordered.slice(0, MAX_PROCESS_PODS),
      overflow: next.processes.length - MAX_PROCESS_PODS,
    };
  }

  function selectFilesForStage(next: World) {
    if (next.files.length <= MAX_FILE_TOWERS)
      return { visible: next.files, overflow: 0 };
    const ordered = next.activeFile
      ? [
          next.activeFile,
          ...next.files.filter((file) => file !== next.activeFile),
        ]
      : next.files;
    return {
      visible: ordered.slice(0, MAX_FILE_TOWERS),
      overflow: next.files.length - MAX_FILE_TOWERS,
    };
  }

  function selectPipesForStage(next: World) {
    if (next.pipes.length <= MAX_PIPES)
      return { visible: next.pipes, overflow: 0 };
    const ordered = next.activePipe
      ? [
          ...next.pipes.filter((pipe) => pipe.id === next.activePipe),
          ...next.pipes.filter((pipe) => pipe.id !== next.activePipe),
        ]
      : next.pipes;
    return {
      visible: ordered.slice(0, MAX_PIPES),
      overflow: next.pipes.length - MAX_PIPES,
    };
  }

  function rebuild(next: World) {
    clearGroup(dynamic);
    labels.forEach((item) => item.element.remove());
    labels = [];
    processPoints.clear();
    filePoints.clear();
    pipePoints.clear();

    // Static zone markers (clickable to visit & filter)
    for (const [zone, text] of [
      ["kernel", "KERNEL / system calls"],
      ["memory", "MEMORY / virtual mappings"],
      ["terminal", "TERMINAL / PTY output"],
      ["files", "STORAGE / observed paths"],
      ["process", "PROCESS BAY"],
      ["network", "NETWORK / isolated"],
    ] as [Zone, string][]) {
      if (
        (zone === "files" && next.files.length) ||
        (zone === "process" && next.processes.length)
      )
        continue;
      const point = new THREE.Vector3(...locations[zone]);
      point.y = zone === "kernel" ? 3.8 : zone === "memory" ? 3.5 : 4.3;
      if (zone === "process") point.x -= 1;
      addLabel(text, point, `zone-${zone}`, { kind: "zone", zone }, 1);
    }

    // Dynamic Process Bay (scales cleanly up to 48 pods)
    const { visible: visibleProcesses, overflow: processOverflow } =
      selectProcessesForStage(next);
    const procCols =
      visibleProcesses.length > 16 ? 5 : visibleProcesses.length > 9 ? 4 : 3;
    const procSpacingX = procCols > 4 ? 2.2 : procCols > 3 ? 2.5 : 2.9;
    const procSpacingZ = visibleProcesses.length > 16 ? 2.3 : 3.0;
    const procStartX = -11.5 - ((procCols - 1) * procSpacingX) / 2;
    const procRows = Math.ceil(visibleProcesses.length / procCols);
    const procStartZ = -((procRows - 1) * procSpacingZ) / 2;

    visibleProcesses.forEach((process, index) => {
      const col = index % procCols;
      const row = Math.floor(index / procCols);
      const point = new THREE.Vector3(
        procStartX + col * procSpacingX,
        1.25,
        procStartZ + row * procSpacingZ,
      );
      processPoints.set(String(process.pid), point);
      const pod = new THREE.Group();
      const isActive = next.activePid === process.pid;
      const exited = process.state.startsWith("exited") || process.state.startsWith("killed");
      cylinder(
        pod,
        new THREE.Vector3(point.x, 0.28, point.z),
        0.96,
        1.08,
        0.48,
        darkMat,
        8,
      );
      cylinder(
        pod,
        new THREE.Vector3(point.x, 0.56, point.z),
        0.88,
        0.88,
        0.1,
        isActive ? activeMat : exited ? edgeMat : zoneMaterials.process,
        8,
      );
      cylinder(
        pod,
        point,
        0.68,
        0.74,
        1.35,
        exited ? edgeMat : isActive ? activeMat : zoneMaterials.process,
        6,
      );
      // Translucent top dome
      const dome = new THREE.Mesh(
        new THREE.SphereGeometry(0.54, 12, 8, 0, Math.PI * 2, 0, Math.PI / 2),
        glassDomeMat,
      );
      dome.position.set(point.x, 1.92, point.z);
      pod.add(dome);
      tagPick(pod, { kind: "process", pid: process.pid });
      dynamic.add(pod);

      addLabel(
        `${process.name} · PID ${process.pid}`,
        point.clone().add(new THREE.Vector3(0, 1.45, 0)),
        `process-label${isActive ? " is-active" : ""}`,
        { kind: "process", pid: process.pid },
        isActive ? 3 : 2,
      );
    });

    // Parent → child ancestry conduits in 3D
    for (const process of visibleProcesses) {
      if (!process.parent) continue;
      const parentPos = processPoints.get(String(process.parent));
      const childPos = processPoints.get(String(process.pid));
      if (!parentPos || !childPos) continue;
      const mid = parentPos
        .clone()
        .lerp(childPos, 0.5)
        .add(new THREE.Vector3(0, 1.4, 0));
      addPath(
        [
          parentPos.clone().add(new THREE.Vector3(0, 0.9, 0)),
          mid,
          childPos.clone().add(new THREE.Vector3(0, 0.9, 0)),
        ],
        0x52c4bd,
        0.032,
        dynamic,
        0.68,
      );
    }

    if (processOverflow > 0) {
      addLabel(
        `+${processOverflow} more processes in trace`,
        new THREE.Vector3(-11.5, 3.8, -6.5),
        "overflow-label",
        { kind: "zone", zone: "process" },
        1,
      );
    }

    // Dynamic File Towers (scales cleanly up to 28 files)
    const { visible: visibleFiles, overflow: fileOverflow } =
      selectFilesForStage(next);
    const fileCols = visibleFiles.length > 12 ? 4 : 3;
    const fileSpacingX = fileCols > 3 ? 2.15 : 2.5;
    const fileSpacingZ = visibleFiles.length > 12 ? 2.4 : 3.2;
    const fileStartX = 12 - ((fileCols - 1) * fileSpacingX) / 2;
    const fileRows = Math.ceil(visibleFiles.length / fileCols);
    const fileStartZ = -2 - ((fileRows - 1) * fileSpacingZ) / 2;

    visibleFiles.forEach((path, index) => {
      const point = new THREE.Vector3(
        fileStartX + (index % fileCols) * fileSpacingX,
        1.2,
        fileStartZ + Math.floor(index / fileCols) * fileSpacingZ,
      );
      filePoints.set(path, point);
      const isActive = next.activeFile === path;
      const tower = new THREE.Group();
      box(tower, point.x, 1.05, point.z, 1.5, 1.9, 1.75, darkMat);
      box(
        tower,
        point.x,
        2.05,
        point.z,
        1.56,
        0.1,
        1.8,
        isActive ? activeMat : zoneMaterials.files,
      );
      for (let j = 0; j < 4; j++) {
        box(
          tower,
          point.x,
          0.48 + j * 0.38,
          point.z + 0.9,
          1.15,
          0.09,
          0.06,
          isActive ? activeMat : zoneMaterials.files,
        );
      }
      tagPick(tower, { kind: "file", path });
      dynamic.add(tower);

      addLabel(
        path.split("/").pop() || path,
        point.clone().add(new THREE.Vector3(0, 1.25, 0)),
        `file-label${isActive ? " is-active" : ""}`,
        { kind: "file", path },
        isActive ? 3 : 2,
      );
    });

    if (fileOverflow > 0) {
      addLabel(
        `+${fileOverflow} more files in trace`,
        new THREE.Vector3(12, 3.8, -7.5),
        "overflow-label",
        { kind: "zone", zone: "files" },
        1,
      );
    }

    // Dynamic Pipe Manifold (scales cleanly up to 20 pipes)
    const { visible: visiblePipes, overflow: pipeOverflow } =
      selectPipesForStage(next);
    const pipeCols = visiblePipes.length > 9 ? 4 : 3;
    visiblePipes.forEach((pipe, index) => {
      const point = new THREE.Vector3(
        -12.4 + (index % pipeCols) * 2.25,
        2.6,
        8.2 + Math.floor(index / pipeCols) * 2.1,
      );
      pipePoints.set(pipe.id, point);
      const isActive = next.activePipe === pipe.id;
      const group = new THREE.Group();
      cylinder(
        group,
        point.clone(),
        0.46,
        0.46,
        1.35,
        isActive ? activeMat : glassPipeMat,
        12,
      );
      cylinder(
        group,
        point.clone().add(new THREE.Vector3(0, 0.72, 0)),
        0.54,
        0.54,
        0.14,
        isActive ? activeMat : zoneMaterials.pipe,
        12,
      );
      cylinder(
        group,
        point.clone().add(new THREE.Vector3(0, -0.72, 0)),
        0.54,
        0.54,
        0.14,
        isActive ? activeMat : zoneMaterials.pipe,
        12,
      );
      tagPick(group, { kind: "pipe", id: pipe.id });
      dynamic.add(group);

      addLabel(
        `pipe:${pipe.id}`,
        point.clone().add(new THREE.Vector3(0, 1.05, 0)),
        `pipe-label${isActive ? " is-active" : ""}`,
        { kind: "pipe", id: pipe.id },
        isActive ? 3 : 2,
      );

      // Shared pipe IDs establish connectivity. This does not imply matching write/read boundaries.
      for (const pid of new Set([...pipe.readers, ...pipe.writers])) {
        const proc = processPoints.get(String(pid));
        if (proc)
          addPath(
            [
              proc.clone().add(new THREE.Vector3(0, 0.5, 0)),
              new THREE.Vector3(proc.x, 4.0, point.z),
              point.clone(),
            ],
            colors.pipe,
            0.045,
            dynamic,
            0.85,
          );
      }
    });

    if (pipeOverflow > 0) {
      addLabel(
        `+${pipeOverflow} more pipes in trace`,
        new THREE.Vector3(-10, 4.6, 11.5),
        "overflow-label",
        { kind: "zone", zone: "pipe" },
        1,
      );
    }

    host.dataset.overflow = String(
      processOverflow + fileOverflow + pipeOverflow,
    );
  }

  function updateMemoryRack(next: World) {
    const regions = next.memoryRegions;
    if (regions.length > 0) {
      const recent = regions.slice(-6);
      memoryBars.forEach((bar, index) => {
        const region = recent[index];
        if (!region) {
          bar.material = edgeMat;
          bar.scale.y = 0.6;
          return;
        }
        const scale = THREE.MathUtils.clamp(
          Math.log10(Math.max(1024, region.size)) - 2.2,
          0.9,
          3.2,
        );
        bar.material = region.prot.includes("PROT_EXEC")
          ? activeMat
          : region.kind === "brk"
            ? copperMat
            : zoneMaterials.memory;
        bar.scale.y = scale;
      });
    } else {
      const activity = Math.min(6, Math.ceil(next.memoryCalls / 4));
      memoryBars.forEach((bar, index) => {
        const lit = index < activity;
        bar.material = lit ? zoneMaterials.memory : edgeMat;
        bar.scale.y = lit ? 1.5 : 0.7;
      });
    }
  }

  function screenText(next: World) {
    context.fillStyle = "#082927";
    context.fillRect(0, 0, 768, 320);
    context.strokeStyle = "#2d6a62";
    context.lineWidth = 4;
    context.strokeRect(10, 10, 748, 300);
    context.fillStyle = "#88c9ac";
    context.font = "22px monospace";
    context.fillText("TERMINAL / OBSERVED TRANSFER", 30, 50);
    context.fillStyle = "#e8f2d4";
    context.font = "30px monospace";
    const transfer = next.transfer;
    const text = transfer?.route.some(
      (endpoint) => endpoint.zone === "terminal",
    )
      ? transfer.preview || transfer.detail
      : transfer
        ? `${transfer.title} · ${transfer.detail}`
        : "Output streams to the PTY below.";
    for (let i = 0; i < 3; i++)
      context.fillText(text.slice(i * 33, i * 33 + 33), 30, 118 + i * 48);
    screenTexture.needsUpdate = true;
  }

  function update(next: World) {
    activeWorld = next;
    const nextSignature = JSON.stringify([
      next.processes.map((p) => [p.pid, p.name, p.state, p.parent]),
      next.files,
      next.pipes,
      next.activePid,
      next.activeFile,
      next.activePipe,
    ]);
    if (nextSignature !== signature) {
      signature = nextSignature;
      rebuild(next);
    }
    updateMemoryRack(next);

    const nextTransferSignature = JSON.stringify(next.transfer);
    if (transferSignature !== nextTransferSignature) {
      transferSignature = nextTransferSignature;
      currentEvent = next.transfer?.eventId ?? 0;
      eventTime = performance.now();
      clearGroup(routes);
      particles = [];
      curve = null;
      const transfer = next.transfer;
      kernelCore.material = transfer?.error ? errorMat : goldMat;
      kernelLight.color.setHex(transfer?.error ? 0xf08a72 : 0xffcb7d);

      if (transfer) {
        const points = transfer.route.map(pointFor);
        const lifted = points.flatMap((point, index) =>
          index === 0
            ? [point]
            : [
                point
                  .clone()
                  .lerp(points[index - 1], 0.5)
                  .add(new THREE.Vector3(0, 2.3, 0)),
                point,
              ],
        );
        curve = addPath(
          lifted,
          transfer.error ? 0xee8c74 : 0xffd185,
          0.08,
          routes,
        );
        if (transfer.bytes !== 0 && !transfer.error) {
          for (
            let i = 0;
            i < (transfer.bytes === null ? 1 : Math.min(7, transfer.bytes));
            i++
          ) {
            const particle = new THREE.Mesh(
              new THREE.SphereGeometry(0.19, 10, 8),
              activeMat,
            );
            routes.add(particle);
            particles.push(particle);
          }
        }
        particles.forEach((particle, index) =>
          particle.position.copy(
            curve!.getPointAt((index + 1) / (particles.length + 1)),
          ),
        );
      }
      screenText(next);
      if (followed !== null) focusProcess(followed);
    }

    host.dataset.eventId = String(currentEvent);
    host.dataset.processes = String(next.processes.length);
    host.dataset.files = String(next.files.length);
    host.dataset.pipes = String(next.pipes.length);
    render();
  }

  function overview() {
    mode = "orbit";
    followed = null;
    controls.enabled = true;
    camera.position.set(29, 28, 34);
    controls.target.set(0, 0, 0);
    controls.update();
    cameraChanged("Overview");
    host.dataset.camera = "overview";
    render();
  }

  function focusPoint(
    target: THREE.Vector3 | undefined,
    label: string,
    cameraTag: string,
  ) {
    if (!target) return;
    followed = null;
    mode = "orbit";
    controls.enabled = true;
    camera.position.copy(target).add(new THREE.Vector3(4.5, 3.8, 5.8));
    controls.target.copy(target);
    controls.update();
    cameraChanged(label);
    host.dataset.camera = cameraTag;
    render();
  }

  function visit(zone: Zone) {
    followed = null;
    mode = "orbit";
    controls.enabled = true;
    const target = new THREE.Vector3(...locations[zone]);
    camera.position.copy(target).add(new THREE.Vector3(5.5, 5.2, 7.5));
    controls.target.copy(target);
    controls.update();
    cameraChanged(zone[0].toUpperCase() + zone.slice(1));
    host.dataset.camera = zone;
    render();
  }

  function focusProcess(pid: number) {
    const target = processPoints.get(String(pid));
    if (!target) return;
    mode = "orbit";
    controls.enabled = true;
    camera.position.copy(target).add(new THREE.Vector3(4.2, 3.2, 5.2));
    controls.target.copy(target);
    controls.update();
    cameraChanged(`Following PID ${pid}`);
    host.dataset.camera = `pid-${pid}`;
    render();
  }

  function focusPick(pick: WorldPick) {
    if (pick.kind === "process") {
      followed = pick.pid;
      focusProcess(pick.pid);
    } else if (pick.kind === "file") {
      focusPoint(
        filePoints.get(pick.path),
        pick.path.split("/").pop() || "Files",
        "files",
      );
    } else if (pick.kind === "pipe") {
      focusPoint(pipePoints.get(pick.id), `pipe:${pick.id}`, "pipe");
    } else {
      visit(pick.zone);
    }
  }

  function walk() {
    followed = null;
    mode = "walk";
    controls.enabled = false;
    camera.position.set(5, 2.2, 15);
    yaw = 0.32;
    pitch = 0;
    camera.rotation.order = "YXZ";
    camera.rotation.set(0, yaw, 0);
    cameraChanged("Inside · W A S D to move");
    host.dataset.camera = "walk";
    host.dataset.position = camera.position
      .toArray()
      .map((value) => value.toFixed(2))
      .join(",");
    renderer.domElement.focus({ preventScroll: true });
    render();
  }

  function move(direction: string, amount = 1) {
    if (mode !== "walk") walk();
    const forward = new THREE.Vector3(-Math.sin(yaw), 0, -Math.cos(yaw));
    const right = new THREE.Vector3(Math.cos(yaw), 0, -Math.sin(yaw));
    if (direction === "forward")
      camera.position.addScaledVector(forward, amount);
    if (direction === "back") camera.position.addScaledVector(forward, -amount);
    if (direction === "left") camera.position.addScaledVector(right, -amount);
    if (direction === "right") camera.position.addScaledVector(right, amount);
    if (direction === "up") camera.position.y += amount;
    if (direction === "down") camera.position.y -= amount;
    camera.position.x = THREE.MathUtils.clamp(camera.position.x, -21, 21);
    camera.position.z = THREE.MathUtils.clamp(camera.position.z, -17.5, 17.5);
    camera.position.y = THREE.MathUtils.clamp(camera.position.y, 0.8, 18);
    host.dataset.position = camera.position
      .toArray()
      .map((value) => value.toFixed(2))
      .join(",");
    render();
  }

  const pickAtClient = (clientX: number, clientY: number): WorldPick | null => {
    const rect = renderer.domElement.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    pointerNdc.x = ((clientX - rect.left) / rect.width) * 2 - 1;
    pointerNdc.y = -((clientY - rect.top) / rect.height) * 2 + 1;
    raycaster.setFromCamera(pointerNdc, camera);
    const hits = raycaster.intersectObjects(
      [dynamic, kernelGroup, memoryGroup, terminalGroup, networkGroup],
      true,
    );
    for (const hit of hits) {
      if (hit.object.userData.pick) return hit.object.userData.pick as WorldPick;
    }
    return null;
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Escape") {
      overview();
      activeKeys.clear();
      return;
    }
    if (mode !== "walk") return;
    const key = event.key.toLowerCase();
    if (
      [
        "w",
        "a",
        "s",
        "d",
        "q",
        "e",
        "arrowup",
        "arrowdown",
        "arrowleft",
        "arrowright",
      ].includes(key)
    ) {
      event.preventDefault();
      activeKeys.add(key);
      if (!event.repeat)
        move(
          (
            {
              w: "forward",
              arrowup: "forward",
              s: "back",
              arrowdown: "back",
              a: "left",
              arrowleft: "left",
              d: "right",
              arrowright: "right",
              q: "down",
              e: "up",
            } as Record<string, string>
          )[key],
          0.25,
        );
    }
  };
  const onKeyUp = (event: KeyboardEvent) =>
    activeKeys.delete(event.key.toLowerCase());

  renderer.domElement.addEventListener("keydown", onKeyDown);
  renderer.domElement.addEventListener("keyup", onKeyUp);
  renderer.domElement.addEventListener("blur", () => activeKeys.clear());

  renderer.domElement.addEventListener("pointerdown", (event) => {
    pointerMoved = 0;
    down = { x: event.clientX, y: event.clientY };
    if (mode !== "walk") return;
    dragging = true;
    renderer.domElement.setPointerCapture(event.pointerId);
    renderer.domElement.focus({ preventScroll: true });
  });

  renderer.domElement.addEventListener("pointermove", (event) => {
    pointerMoved += Math.hypot(event.clientX - down.x, event.clientY - down.y);
    if (dragging && mode === "walk") {
      yaw -= (event.clientX - down.x) * 0.004;
      pitch = THREE.MathUtils.clamp(
        pitch - (event.clientY - down.y) * 0.004,
        -1.2,
        1.2,
      );
      camera.rotation.set(pitch, yaw, 0, "YXZ");
      down = { x: event.clientX, y: event.clientY };
      render();
      return;
    }
    const hovered = pickAtClient(event.clientX, event.clientY);
    const nextHover = hovered ? pickId(hovered) : "";
    if (nextHover !== hoveredPickKey) {
      hoveredPickKey = nextHover;
      renderer.domElement.style.cursor = hovered ? "pointer" : "";
      render();
    }
  });

  renderer.domElement.addEventListener("pointerup", (event) => {
    const wasClick = pointerMoved < 6;
    dragging = false;
    if (wasClick) {
      const picked = pickAtClient(event.clientX, event.clientY);
      if (picked) handlePick(picked);
    }
  });
  renderer.domElement.addEventListener("pointercancel", () => {
    dragging = false;
  });

  let width = 1,
    height = 1;

  function render() {
    renderer.render(scene, camera);
    const camDir = camera.getWorldDirection(new THREE.Vector3());
    const candidates: {
      item: Label;
      x: number;
      y: number;
      dist: number;
      priority: number;
    }[] = [];

    for (const item of labels) {
      const projected = item.point.clone().project(camera);
      const delta = item.point.clone().sub(camera.position);
      const inFront = delta.dot(camDir) > 0;
      const onScreen =
        inFront &&
        projected.z <= 1 &&
        Math.abs(projected.x) <= 0.94 &&
        Math.abs(projected.y) <= 0.94;
      if (!onScreen) {
        item.element.hidden = true;
        continue;
      }
      const dist = delta.length();
      const boosted = item.pickKey === hoveredPickKey ? 4 : item.priority;
      candidates.push({
        item,
        x: ((projected.x + 1) * width) / 2,
        y: ((-projected.y + 1) * height) / 2,
        dist,
        priority: boosted,
      });
    }

    // Sort highest priority first, then closest to camera for screen-space de-overlap
    candidates.sort((a, b) => b.priority - a.priority || a.dist - b.dist);
    const placed: { x1: number; y1: number; x2: number; y2: number }[] = [];
    const overlaps = (x1: number, y1: number, x2: number, y2: number) =>
      placed.some((box) => !(x2 < box.x1 || x1 > box.x2 || y2 < box.y1 || y1 > box.y2));

    for (const candidate of candidates) {
      const estW = Math.min(168, Math.max(66, candidate.item.element.textContent!.length * 6.5 + 18));
      const estH = 24;
      let chosenY = candidate.y;
      let fits = false;
      for (const dy of [0, -26, 26, -50]) {
        const ty = candidate.y + dy;
        if (ty < 38 || ty > height - 70) continue;
        if (
          !overlaps(
            candidate.x - estW / 2,
            ty - estH / 2,
            candidate.x + estW / 2,
            ty + estH / 2,
          )
        ) {
          chosenY = ty;
          fits = true;
          break;
        }
      }
      // Keep active/hovered labels always visible; hide crowded secondary labels cleanly
      if (!fits && candidate.priority < 3) {
        candidate.item.element.hidden = true;
        continue;
      }
      placed.push({
        x1: candidate.x - estW / 2,
        y1: chosenY - estH / 2,
        x2: candidate.x + estW / 2,
        y2: chosenY + estH / 2,
      });
      const lodOpacity =
        candidate.priority >= 3
          ? 1
          : THREE.MathUtils.clamp(1.12 - (candidate.dist - 16) / 55, 0.58, 1);
      const lodScale =
        candidate.priority >= 3
          ? 1
          : THREE.MathUtils.clamp(1.04 - (candidate.dist - 18) / 140, 0.84, 1);

      const el = candidate.item.element;
      el.hidden = false;
      el.style.left = `${candidate.x}px`;
      el.style.top = `${chosenY}px`;
      el.style.opacity = lodOpacity.toFixed(2);
      el.style.zIndex = String(candidate.priority * 10);
      el.style.transform = `translate(-50%, -50%) scale(${lodScale.toFixed(2)})`;
      el.classList.toggle("is-hovered", candidate.item.pickKey === hoveredPickKey);
    }
  }

  const resize = new ResizeObserver(() => {
    width = host.clientWidth;
    height = host.clientHeight;
    renderer.setSize(width, height);
    camera.aspect = width / Math.max(1, height);
    camera.updateProjectionMatrix();
    render();
  });
  resize.observe(host);
  controls.addEventListener("change", render);

  let visible = true,
    frame = 0,
    lastTime = performance.now(),
    disposed = false;
  const visibility = new IntersectionObserver((entries) => {
    visible = entries[0].isIntersecting;
  });
  visibility.observe(host);

  function animate(time: number) {
    if (disposed) return;
    frame = requestAnimationFrame(animate);
    const delta = Math.min(0.04, (time - lastTime) / 1000);
    lastTime = time;
    if (!visible || document.hidden) {
      activeKeys.clear();
      return;
    }
    let changed = false;
    if (!reducedMotion.matches) {
      outerRing.rotation.z += delta * 0.25;
      innerRing.rotation.z -= delta * 0.42;
      changed = true;
    }
    if (mode === "walk" && activeKeys.size) {
      for (const [keys, direction] of [
        [["w", "arrowup"], "forward"],
        [["s", "arrowdown"], "back"],
        [["a", "arrowleft"], "left"],
        [["d", "arrowright"], "right"],
        [["e"], "up"],
        [["q"], "down"],
      ] as [string[], string][])
        if (keys.some((key) => activeKeys.has(key))) move(direction, delta * 6);
      changed = true;
    }
    if (
      curve &&
      particles.length &&
      !reducedMotion.matches &&
      time - eventTime < 2300
    ) {
      particles.forEach((particle, index) =>
        particle.position.copy(
          curve!.getPointAt(
            THREE.MathUtils.clamp(
              (time - eventTime) / 1500 - index * 0.07,
              0,
              1,
            ),
          ),
        ),
      );
      changed = true;
    }
    if (changed && activeWorld !== undefined) render();
  }

  overview();
  frame = requestAnimationFrame(animate);
  host.dataset.renderer = "webgl";

  return {
    update,
    visit,
    focusPick,
    overview,
    walk,
    move,
    follow(pid) {
      followed = pid;
      if (pid !== null) focusProcess(pid);
    },
    dispose() {
      disposed = true;
      cancelAnimationFrame(frame);
      resize.disconnect();
      visibility.disconnect();
      controls.dispose();
      scene.traverse((item) => {
        if (item instanceof THREE.Mesh) item.geometry.dispose();
      });
      materials.forEach((mat) => mat.dispose());
      screenTexture.dispose();
      renderer.dispose();
      renderer.domElement.remove();
      overlay.remove();
    },
  };
}
