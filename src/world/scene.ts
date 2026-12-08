import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import type { Endpoint, World, Zone } from "./model.ts";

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
  process: [-10, 1.4, 0],
  kernel: [0, 2, 0],
  files: [11, 1.5, -2],
  memory: [0, 1.8, -11],
  terminal: [0, 2, 12],
  network: [12, 1.2, 10],
  pipe: [-9, 3, 6],
};
interface Label {
  element: HTMLButtonElement;
  point: THREE.Vector3;
}
export interface ComputerScene {
  update(world: World): void;
  visit(zone: Zone): void;
  walk(): void;
  overview(): void;
  follow(pid: number | null): void;
  move(direction: string): void;
  dispose(): void;
}

/** Geometry is illustrative. Only the projection's observed processes, pipes and transfers are animated. */
export function createComputerScene(
  host: HTMLElement,
  selectProcess: (pid: number) => void,
  cameraChanged: (mode: string) => void,
): ComputerScene {
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x081f26);
  scene.fog = new THREE.FogExp2(0x081f26, 0.012);
  const camera = new THREE.PerspectiveCamera(48, 1, 0.1, 180);
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 1.6));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.35;
  renderer.domElement.tabIndex = 0;
  renderer.domElement.setAttribute(
    "aria-label",
    "Explorable computer interior. Drag to look around. In walk mode use W A S D or arrow keys to move, Q and E to change height. Escape returns to overview.",
  );
  host.prepend(renderer.domElement);
  const overlay = document.createElement("div");
  overlay.className = "world-labels";
  host.append(overlay);
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = false;
  controls.maxPolarAngle = Math.PI / 2.04;
  controls.minDistance = 4;
  controls.maxDistance = 65;
  scene.add(new THREE.HemisphereLight(0xb4e1e5, 0x182831, 2.1));
  const sun = new THREE.DirectionalLight(0xffe0b3, 3.1);
  sun.position.set(6, 24, 12);
  scene.add(sun);
  const fill = new THREE.DirectionalLight(0x71bfcf, 1.6);
  fill.position.set(-14, 9, -12);
  scene.add(fill);
  const materials = new Set<THREE.Material>();
  const material = (color: number, emissive = 0, opacity = 1) => {
    const value = new THREE.MeshStandardMaterial({
      color,
      emissive,
      emissiveIntensity: 0.5,
      roughness: 0.53,
      metalness: 0.35,
      transparent: opacity < 1,
      opacity,
    });
    materials.add(value);
    return value;
  };
  const base = material(0x163e43);
  const edge = material(0x326068);
  const dark = material(0x102d36);
  const gold = material(colors.kernel, 0x6c370d);
  const zoneMaterials = Object.fromEntries(
    Object.entries(colors).map(([zone, color]) => [
      zone,
      material(color, color),
    ]),
  ) as Record<Zone, THREE.MeshStandardMaterial>;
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
    radius: number,
    height: number,
    mat: THREE.Material,
    sides = 8,
  ) => {
    const mesh = new THREE.Mesh(
      new THREE.CylinderGeometry(radius, radius, height, sides),
      mat,
    );
    mesh.position.copy(point);
    parent.add(mesh);
    return mesh;
  };
  box(scene, 0, -0.5, 0, 41, 0.7, 34, base);
  box(scene, -20.2, 0.05, 0, 0.25, 0.7, 34, edge);
  box(scene, 20.2, 0.05, 0, 0.25, 0.7, 34, edge);
  box(scene, 0, 0.05, -16.9, 40, 0.7, 0.25, edge);
  box(scene, 0, 0.05, 16.9, 40, 0.7, 0.25, edge);
  const grid = new THREE.GridHelper(40, 40, 0x31585f, 0x20474f);
  grid.position.y = -0.12;
  scene.add(grid);
  for (let i = 0; i < 13; i++) {
    box(scene, -17 + i * 2.8, 0.02, -15.2, 1.35, 0.18, 0.45, gold);
    if (i < 9) box(scene, 18.2, 0.18, -11 + i * 2.7, 1.9, 0.5, 1.4, dark);
  }
  const addPath = (
    points: THREE.Vector3[],
    color: number,
    radius = 0.055,
    parent: THREE.Object3D = scene,
  ) => {
    const curve = new THREE.CatmullRomCurve3(points);
    const mesh = new THREE.Mesh(
      new THREE.TubeGeometry(curve, 32, radius, 6, false),
      material(color, color),
    );
    mesh.userData.ownMaterial = true;
    parent.add(mesh);
    return curve;
  };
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
        new THREE.Vector3(x, 0.03, z),
        new THREE.Vector3(x / 2, 0.03, z),
        new THREE.Vector3(0, 0.03, 0),
      ],
      0x35636b,
      0.035,
    );
  }
  const kernelGroup = new THREE.Group();
  scene.add(kernelGroup);
  cylinder(kernelGroup, new THREE.Vector3(0, 0.35, 0), 3, 0.55, dark);
  cylinder(kernelGroup, new THREE.Vector3(0, 0.76, 0), 2.6, 0.22, gold);
  box(kernelGroup, 0, 1.55, 0, 3.2, 1.35, 3.2, dark);
  for (let i = 0; i < 9; i++)
    box(kernelGroup, -1.4 + i * 0.35, 2.35, 0, 0.16, 0.4, 3.1, edge);
  const ring = new THREE.Mesh(new THREE.TorusGeometry(2.5, 0.05, 8, 64), gold);
  ring.rotation.x = Math.PI / 2;
  ring.position.y = 2.6;
  kernelGroup.add(ring);
  // Memory hardware is a symbolic region. The count displayed by the UI comes from observed calls.
  for (let i = 0; i < 6; i++) {
    const x = -4.7 + i * 1.85;
    box(scene, x, 1.25, -11, 0.45, 2.6, 4.2, material(0x466e5a));
    for (let j = 0; j < 4; j++)
      box(scene, x + 0.25, 1.45, -12.4 + j * 0.92, 0.12, 0.9, 0.62, dark);
    box(scene, x, 0.16, -11, 0.62, 0.17, 4.4, zoneMaterials.memory);
  }
  box(scene, 0, 0.5, 12, 6.6, 0.8, 2.5, dark);
  box(scene, 0, 1.3, 12.4, 0.5, 1.2, 0.5, edge);
  const monitor = box(scene, 0, 2.75, 12.25, 6.1, 2.8, 0.35, edge);
  const screenCanvas = document.createElement("canvas");
  screenCanvas.width = 768;
  screenCanvas.height = 320;
  const context = screenCanvas.getContext("2d")!;
  const screenTexture = new THREE.CanvasTexture(screenCanvas);
  screenTexture.colorSpace = THREE.SRGBColorSpace;
  const screenMaterial = new THREE.MeshBasicMaterial({ map: screenTexture });
  materials.add(screenMaterial);
  const screen = new THREE.Mesh(
    new THREE.PlaneGeometry(5.7, 2.4),
    screenMaterial,
  );
  screen.position.copy(monitor.position).add(new THREE.Vector3(0, 0, 0.19));
  scene.add(screen);
  box(scene, 12, 0.8, 10, 3.1, 1.6, 2.2, dark);
  for (let i = 0; i < 4; i++)
    box(scene, 10.9 + i * 0.7, 1, 11.13, 0.46, 0.5, 0.1, zoneMaterials.network);
  const dynamic = new THREE.Group();
  const routes = new THREE.Group();
  scene.add(dynamic, routes);
  let labels: Label[] = [],
    world: World | null = null,
    signature = "",
    currentEvent = -1,
    transferSignature = "",
    followed: number | null = null;
  let mode: "orbit" | "walk" = "orbit",
    yaw = 0,
    pitch = 0,
    dragging = false,
    down = { x: 0, y: 0 };
  let curve: THREE.CatmullRomCurve3 | null = null,
    particles: THREE.Mesh[] = [],
    eventTime = 0;
  const processPoints = new Map<string, THREE.Vector3>(),
    filePoints = new Map<string, THREE.Vector3>(),
    pipePoints = new Map<string, THREE.Vector3>();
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
  function label(
    text: string,
    point: THREE.Vector3,
    className: string,
    click: () => void,
  ) {
    const element = document.createElement("button");
    element.type = "button";
    element.className = `world-label ${className}`;
    element.textContent = text;
    element.addEventListener("click", click);
    overlay.append(element);
    labels.push({ element, point });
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
  function rebuild(next: World) {
    clearGroup(dynamic);
    labels.forEach((label) => label.element.remove());
    labels = [];
    processPoints.clear();
    filePoints.clear();
    pipePoints.clear();
    for (const [zone, text] of [
      ["kernel", "KERNEL / system calls"],
      ["memory", "MEMORY / symbolic region"],
      ["terminal", "TERMINAL / output"],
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
      point.y = zone === "kernel" ? 3.3 : zone === "memory" ? 3.3 : 4.2;
      if (zone === "process") point.x -= 1;
      label(text, point, `zone-${zone}`, () => visit(zone));
    }
    next.processes.slice(0, 12).forEach((process, index) => {
      const point = new THREE.Vector3(
        -12.8 + (index % 3) * 2.75,
        1.2,
        -3 + Math.floor(index / 3) * 3,
      );
      processPoints.set(String(process.pid), point);
      cylinder(
        dynamic,
        new THREE.Vector3(point.x, 0.3, point.z),
        1.12,
        0.5,
        dark,
      );
      cylinder(
        dynamic,
        point,
        0.78,
        1.4,
        process.state.startsWith("exited") ? edge : zoneMaterials.process,
        6,
      );
      box(
        dynamic,
        point.x,
        1.9,
        point.z,
        0.7,
        0.12,
        0.7,
        zoneMaterials.process,
      );
      label(
        `${process.name} · PID ${process.pid}`,
        point.clone().add(new THREE.Vector3(0, 1.3, 0)),
        "process-label",
        () => {
          followed = process.pid;
          selectProcess(process.pid);
          focusProcess(process.pid);
        },
      );
    });
    next.files.slice(0, 7).forEach((path, index) => {
      const point = new THREE.Vector3(
        9.1 + (index % 3) * 2.3,
        1.2,
        -4 + Math.floor(index / 3) * 3.4,
      );
      filePoints.set(path, point);
      box(dynamic, point.x, 1, point.z, 1.55, 1.8, 1.9, dark);
      for (let j = 0; j < 4; j++)
        box(
          dynamic,
          point.x,
          0.5 + j * 0.36,
          point.z + 0.98,
          1.2,
          0.08,
          0.05,
          zoneMaterials.files,
        );
      label(
        path.split("/").pop() || path,
        point.clone().add(new THREE.Vector3(0, 1.1, 0)),
        "file-label",
        () => visit("files"),
      );
    });
    next.pipes.slice(0, 8).forEach((pipe, index) => {
      const point = new THREE.Vector3(
        -9.5 + (index % 3) * 2.4,
        2.5,
        8 + Math.floor(index / 3) * 2,
      );
      pipePoints.set(pipe.id, point);
      cylinder(dynamic, point.clone(), 0.42, 1.2, zoneMaterials.pipe);
      label(
        `pipe:${pipe.id}`,
        point.clone().add(new THREE.Vector3(0, 0.9, 0)),
        "pipe-label",
        () => visit("pipe"),
      );
      // Shared pipe IDs establish connectivity. This does not imply matching write/read boundaries.
      for (const pid of new Set([...pipe.readers, ...pipe.writers])) {
        const process = processPoints.get(String(pid));
        if (process)
          addPath(
            [
              process.clone().add(new THREE.Vector3(0, 0.4, 0)),
              new THREE.Vector3(process.x, 3.8, point.z),
              point.clone(),
            ],
            colors.pipe,
            0.045,
            dynamic,
          );
      }
    });
  }
  function screenText(next: World) {
    context.fillStyle = "#092f2c";
    context.fillRect(0, 0, 768, 320);
    context.fillStyle = "#83bfa4";
    context.font = "23px monospace";
    context.fillText("TERMINAL / OBSERVED TRANSFER", 30, 48);
    context.fillStyle = "#e4eecf";
    context.font = "32px monospace";
    const transfer = next.transfer;
    const text = transfer?.route.some(
      (endpoint) => endpoint.zone === "terminal",
    )
      ? transfer.preview || transfer.detail
      : "Output streams to the PTY below.";
    for (let i = 0; i < 3; i++)
      context.fillText(text.slice(i * 31, i * 31 + 31), 30, 115 + i * 45);
    screenTexture.needsUpdate = true;
  }
  function update(next: World) {
    world = next;
    const nextSignature = JSON.stringify([
      next.processes.map((p) => [p.pid, p.name, p.state]),
      next.files,
      next.pipes,
    ]);
    if (nextSignature !== signature) {
      signature = nextSignature;
      rebuild(next);
    }
    const nextTransferSignature = JSON.stringify(next.transfer);
    if (transferSignature !== nextTransferSignature) {
      transferSignature = nextTransferSignature;
      currentEvent = next.transfer?.eventId ?? 0;
      eventTime = performance.now();
      clearGroup(routes);
      particles = [];
      curve = null;
      const transfer = next.transfer;
      if (transfer) {
        const points = transfer.route.map(pointFor);
        const lifted = points.flatMap((point, index) =>
          index === 0
            ? [point]
            : [
                point
                  .clone()
                  .lerp(points[index - 1], 0.5)
                  .add(new THREE.Vector3(0, 2, 0)),
                point,
              ],
        );
        curve = addPath(
          lifted,
          transfer.error ? 0xee8c74 : 0xffd185,
          0.075,
          routes,
        );
        if (transfer.bytes !== 0 && !transfer.error) {
          for (
            let i = 0;
            i < (transfer.bytes === null ? 1 : Math.min(6, transfer.bytes));
            i++
          ) {
            const particle = new THREE.Mesh(
              new THREE.SphereGeometry(0.17, 10, 8),
              gold,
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
    host.dataset.pipes = String(next.pipes.length);
    render();
  }
  function overview() {
    mode = "orbit";
    followed = null;
    controls.enabled = true;
    camera.position.set(27, 27, 32);
    controls.target.set(0, 0, 0);
    controls.update();
    cameraChanged("Overview");
    host.dataset.camera = "overview";
  }
  function visit(zone: Zone) {
    followed = null;
    mode = "orbit";
    controls.enabled = true;
    const target = new THREE.Vector3(...locations[zone]);
    camera.position.copy(target).add(new THREE.Vector3(5, 5, 7));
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
    camera.position.copy(target).add(new THREE.Vector3(4, 3, 5));
    controls.target.copy(target);
    controls.update();
    cameraChanged(`Following PID ${pid}`);
    host.dataset.camera = `pid-${pid}`;
  }
  function walk() {
    followed = null;
    mode = "walk";
    controls.enabled = false;
    camera.position.set(5, 2.2, 14);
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
    camera.position.x = THREE.MathUtils.clamp(camera.position.x, -19, 19);
    camera.position.z = THREE.MathUtils.clamp(camera.position.z, -16, 16);
    camera.position.y = THREE.MathUtils.clamp(camera.position.y, 0.8, 16);
    host.dataset.position = camera.position
      .toArray()
      .map((value) => value.toFixed(2))
      .join(",");
    render();
  }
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
    if (mode !== "walk") return;
    dragging = true;
    down = { x: event.clientX, y: event.clientY };
    renderer.domElement.setPointerCapture(event.pointerId);
    renderer.domElement.focus({ preventScroll: true });
  });
  renderer.domElement.addEventListener("pointermove", (event) => {
    if (!dragging || mode !== "walk") return;
    yaw -= (event.clientX - down.x) * 0.004;
    pitch = THREE.MathUtils.clamp(
      pitch - (event.clientY - down.y) * 0.004,
      -1.2,
      1.2,
    );
    camera.rotation.set(pitch, yaw, 0, "YXZ");
    down = { x: event.clientX, y: event.clientY };
    render();
  });
  renderer.domElement.addEventListener("pointerup", () => {
    dragging = false;
  });
  renderer.domElement.addEventListener("pointercancel", () => {
    dragging = false;
  });
  let width = 1,
    height = 1;
  function render() {
    renderer.render(scene, camera);
    for (const label of labels) {
      const projected = label.point.clone().project(camera);
      const inFront =
        label.point
          .clone()
          .sub(camera.position)
          .dot(camera.getWorldDirection(new THREE.Vector3())) > 0;
      label.element.hidden =
        !inFront ||
        projected.z > 1 ||
        Math.abs(projected.x) > 0.94 ||
        Math.abs(projected.y) > 0.94;
      label.element.style.left = `${((projected.x + 1) * width) / 2}px`;
      label.element.style.top = `${((-projected.y + 1) * height) / 2}px`;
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
    if (changed) render();
  }
  overview();
  frame = requestAnimationFrame(animate);
  host.dataset.renderer = "webgl";
  return {
    update,
    visit,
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
      materials.forEach((material) => material.dispose());
      screenTexture.dispose();
      renderer.dispose();
      renderer.domElement.remove();
      overlay.remove();
    },
  };
}
