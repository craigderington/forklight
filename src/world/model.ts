import { inspect } from "../live/inspect.ts";
import type { Syscall } from "../live/types.ts";

export type Zone =
  "process" | "kernel" | "files" | "memory" | "terminal" | "network" | "pipe";
export type WorldPick =
  | { kind: "process"; pid: number }
  | { kind: "file"; path: string }
  | { kind: "pipe"; id: string }
  | { kind: "zone"; zone: Zone };
export interface Endpoint {
  zone: Zone;
  key?: string;
}
export interface Transfer {
  eventId: number;
  route: Endpoint[];
  title: string;
  detail: string;
  bytes: number | null;
  preview: string;
  error: boolean;
}
export interface Pipe {
  id: string;
  readers: number[];
  writers: number[];
}
export interface World {
  processes: ReturnType<typeof inspect>["processes"];
  files: string[];
  pipes: Pipe[];
  memoryCalls: number;
  memoryRegions: ReturnType<typeof inspect>["memoryRegions"];
  activeMemoryBytes: number;
  activePid: number | null;
  activeFile: string | null;
  activePipe: string | null;
  transfer: Transfer | null;
}
export const firstString = (args: string) =>
  args.match(/"((?:[^"\\]|\\.)*)"/)?.[1] ?? "";
export const descriptorTarget = (args: string) =>
  args.match(/^\d+<([^>]+)>/)?.[1];
export const normalizeUserPath = (path: string) =>
  path.startsWith("/") ? path : `/work/${path.replace(/^\.\//, "")}`;
const isUserPath = (path: string) =>
  !!path &&
  !/^(pipe:|socket:|anon_inode:|terminal)/.test(path) &&
  (!path.startsWith("/") || /^\/(work|tmp|home)(\/|$)/.test(path));

/** Match a recorded syscall against a 3D picked entity for jumping and filtering. */
export function matchesPick(event: Syscall, pick: WorldPick): boolean {
  if (pick.kind === "process") return event.pid === pick.pid;
  if (pick.kind === "pipe") return event.raw.includes(`pipe:[${pick.id}]`);
  if (pick.kind === "file") {
    const rawPath = firstString(event.args);
    const target = descriptorTarget(event.args);
    const matchesPath = (candidate: string | undefined) =>
      !!candidate &&
      isUserPath(candidate) &&
      normalizeUserPath(candidate) === pick.path;
    return matchesPath(rawPath) || matchesPath(target);
  }
  if (pick.zone === "memory") return event.category === "memory";
  if (pick.zone === "network") return event.category === "network";
  if (pick.zone === "files") return event.category === "files";
  if (pick.zone === "process") return event.category === "process";
  if (pick.zone === "pipe") return event.raw.includes("pipe:[");
  if (pick.zone === "terminal") {
    const target = descriptorTarget(event.args) || "";
    return (
      /^(read|write|pread|pwrite)/.test(event.name) &&
      (/\/dev\/(pts|tty)/.test(target) || /^[012]\b/.test(event.args))
    );
  }
  return true;
}

export function pickLabel(pick: WorldPick): string {
  if (pick.kind === "process") return `PID ${pick.pid}`;
  if (pick.kind === "file") return pick.path.split("/").pop() || pick.path;
  if (pick.kind === "pipe") return `pipe:${pick.id}`;
  return pick.zone === "process"
    ? "Process bay"
    : pick.zone[0].toUpperCase() + pick.zone.slice(1);
}

/** A story is a projection of the recording. No execution events are changed or discarded. */
export function isStoryEvent(event: Syscall): boolean {
  if (event.category === "process") return true;
  if (event.signal) return true;
  if (/^(pipe2?|dup[23]?)$/.test(event.name)) return true;
  if (
    event.category === "files" &&
    (isUserPath(firstString(event.args)) ||
      isUserPath(descriptorTarget(event.args) || ""))
  )
    return true;
  if (/^(read|write|pread|pwrite)/.test(event.name)) {
    const target = descriptorTarget(event.args);
    return (
      !!target &&
      (isUserPath(target) ||
        /^(pipe:|socket:|\/dev\/pts|\/dev\/tty)/.test(target))
    );
  }
  return event.category === "network";
}
export function storyIndices(events: Syscall[]): number[] {
  return events.flatMap((event, index) => (isStoryEvent(event) ? [index] : []));
}
export function deriveWorld(events: Syscall[]): World {
  const observed = inspect(events);
  const files = new Set(
    observed.paths.map(([path]) => path).filter(isUserPath),
  );
  const pipes = new Map<
    string,
    { readers: Set<number>; writers: Set<number> }
  >();
  for (const event of events) {
    for (const match of event.raw.matchAll(/pipe:\[(\d+)\]/g)) {
      const id = match[1];
      if (!pipes.has(id))
        pipes.set(id, { readers: new Set(), writers: new Set() });
      if (/^(read|pread)/.test(event.name))
        pipes.get(id)!.readers.add(event.pid);
      if (/^(write|pwrite)/.test(event.name))
        pipes.get(id)!.writers.add(event.pid);
    }
    const target = descriptorTarget(event.args);
    if (target && isUserPath(target)) files.add(target);
  }
  // openat's relative path and strace's resolved descriptor path refer to the same fixture.
  const normalized = [...files].map(normalizeUserPath);
  const world: World = {
    processes: observed.processes,
    files: [...new Set(normalized)].filter(
      (path) => path !== "/work/." && path !== "/work",
    ),
    pipes: [...pipes].map(([id, endpoints]) => ({
      id,
      readers: [...endpoints.readers],
      writers: [...endpoints.writers],
    })),
    memoryCalls: events.filter((event) => event.category === "memory").length,
    memoryRegions: observed.memoryRegions.filter((region) => region.active),
    activeMemoryBytes: observed.activeMemoryBytes,
    activePid: null,
    activeFile: null,
    activePipe: null,
    transfer: null,
  };
  const event = events.at(-1);
  if (!event) return world;
  world.activePid = event.pid;
  const process: Endpoint = { zone: "process", key: String(event.pid) };
  const kernel: Endpoint = { zone: "kernel" };
  const result = Number(event.result.match(/^\d+/)?.[0]);
  const target =
    descriptorTarget(event.args) ||
    observed.processes
      .find((item) => item.pid === event.pid)
      ?.fds.get(Number(event.args.match(/^\d+/)?.[0]));
  const resource = (path: string | undefined): Endpoint => {
    if (path?.startsWith("pipe:"))
      return { zone: "pipe", key: path.match(/\[(\d+)\]/)?.[1] };
    if (path?.startsWith("socket:")) return { zone: "network" };
    if (path?.includes("terminal") || /^\/dev\/(pts|tty)/.test(path || ""))
      return { zone: "terminal" };
    return {
      zone: "files",
      key: path ? (path.startsWith("/") ? path : `/work/${path}`) : undefined,
    };
  };
  let route: Endpoint[] = [process, kernel];
  let bytes: number | null = null;
  let detail = event.result;
  if (/^open/.test(event.name)) {
    route.push(resource(firstString(event.args)));
    detail = event.error
      ? `${firstString(event.args)} · ${event.result} · no descriptor allocated`
      : `${firstString(event.args)} → ${event.result}`;
  } else if (/^(read|pread)/.test(event.name)) {
    route = [resource(target), kernel, process];
    if (!event.error && Number.isFinite(result)) bytes = result;
    detail = event.error
      ? `${target || "descriptor"} · ${event.result} · no bytes moved`
      : bytes === 0
        ? `${target || "descriptor"} · EOF · no bytes moved`
        : `${target || "descriptor"} → PID ${event.pid} · ${event.result}${bytes === null ? "" : " bytes"}`;
  } else if (/^(write|pwrite)/.test(event.name)) {
    route.push(resource(target));
    if (!event.error && Number.isFinite(result)) bytes = result;
    detail = `PID ${event.pid} → ${target || "descriptor"} · ${event.result}${event.error ? "" : " bytes"}`;
  } else if (event.category === "files")
    route.push(resource(target || firstString(event.args)));
  else if (event.category === "memory") route.push({ zone: "memory" });
  else if (event.category === "network") route.push({ zone: "network" });
  else if (event.signal) {
    route = [kernel, process];
    detail = `${event.signal.name} → PID ${event.pid}${event.signal.detail ? ` · ${event.signal.detail.slice(0, 60)}` : ""}`;
  } else if (event.name === "process_exit") route = [kernel, process];
  const fileEndpoint = route.find((item) => item.zone === "files" && item.key);
  const pipeEndpoint = route.find((item) => item.zone === "pipe" && item.key);
  world.activeFile = fileEndpoint?.key ?? null;
  world.activePipe = pipeEndpoint?.key ?? null;
  world.transfer = {
    eventId: event.id,
    route,
    bytes,
    error: event.error,
    title: event.signal
      ? `Signal ${event.signal.name}`
      : event.name === "process_exit"
        ? "Process exit"
        : `${event.name}()`,
    detail,
    // This is the decoded, truncated representation reported by strace, not invented contents.
    preview: bytes && bytes > 0 ? firstString(event.args) : "",
  };
  return world;
}
