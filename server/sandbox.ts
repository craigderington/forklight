import { spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  readdirSync,
  lstatSync,
  chmodSync,
  openSync,
  readSync,
  closeSync,
  rmSync,
} from "node:fs";
import { resolve, join } from "node:path";
import { createInterface } from "node:readline";
import { TraceParser } from "./trace.ts";
import type {
  FaultInjection,
  InjectableError,
  InjectableSyscall,
  ServerMessage,
  WorkspaceFile,
} from "../src/live/types.ts";

const root = resolve(import.meta.dirname, "..");
const runtime = join(root, ".runtime");
export const tracer = existsSync(join(runtime, "tools/bin/strace"))
  ? join(runtime, "tools/bin/strace")
  : "/usr/bin/strace";

const ALLOWED_SYSCALLS = new Set<InjectableSyscall>([
  "openat",
  "read",
  "write",
  "mmap",
  "clone",
  "socket",
]);
const ALLOWED_ERRORS = new Set<InjectableError>([
  "EACCES",
  "ENOENT",
  "EIO",
  "ENOMEM",
  "ENOSPC",
  "EPIPE",
  "EPERM",
]);

export const DEFAULT_WORKSPACE: WorkspaceFile[] = [
  { name: "hello.txt", content: "hello\n", mode: 0o644 },
  { name: "numbers.txt", content: "one\ntwo\nthree\n", mode: 0o644 },
];

export function validateFault(raw: unknown): FaultInjection | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  if (
    typeof obj.syscall !== "string" ||
    !ALLOWED_SYSCALLS.has(obj.syscall as InjectableSyscall)
  )
    return null;
  const fault: FaultInjection = {
    syscall: obj.syscall as InjectableSyscall,
  };
  if (
    typeof obj.error === "string" &&
    ALLOWED_ERRORS.has(obj.error as InjectableError)
  ) {
    fault.error = obj.error as InjectableError;
  }
  if (
    typeof obj.delayMs === "number" &&
    Number.isInteger(obj.delayMs) &&
    obj.delayMs > 0 &&
    obj.delayMs <= 500
  ) {
    fault.delayMs = obj.delayMs;
  }
  if (
    typeof obj.when === "number" &&
    Number.isInteger(obj.when) &&
    obj.when >= 1 &&
    obj.when <= 500
  ) {
    fault.when = obj.when;
  }
  if (!fault.error && !fault.delayMs) return null;
  return fault;
}

export function faultToStraceArgs(fault: FaultInjection | null): string[] {
  if (!fault) return [];
  const parts: string[] = [];
  if (fault.error) parts.push(`error=${fault.error}`);
  if (fault.delayMs) parts.push(`delay_enter=${fault.delayMs * 1000}`);
  if (fault.when) parts.push(`when=${fault.when}`);
  if (!parts.length) return [];
  return ["-e", `inject=${fault.syscall}:${parts.join(":")}`];
}

export function validateWorkspaceFiles(raw: unknown): WorkspaceFile[] | null {
  if (!Array.isArray(raw)) return null;
  if (raw.length > 24) return null;
  let totalBytes = 0;
  const files: WorkspaceFile[] = [];
  const seen = new Set<string>();
  for (const entry of raw) {
    if (!entry || typeof entry !== "object") return null;
    const item = entry as Record<string, unknown>;
    if (
      typeof item.name !== "string" ||
      !/^[A-Za-z0-9._-]{1,64}$/.test(item.name) ||
      item.name === "." ||
      item.name === ".." ||
      seen.has(item.name) ||
      typeof item.content !== "string" ||
      item.content.length > 65536
    )
      return null;
    const mode =
      typeof item.mode === "number" &&
      Number.isInteger(item.mode) &&
      item.mode >= 0 &&
      item.mode <= 0o777
        ? item.mode
        : 0o644;
    totalBytes += Buffer.byteLength(item.content, "utf8");
    if (totalBytes > 256 * 1024) return null;
    seen.add(item.name);
    files.push({ name: item.name, content: item.content, mode });
  }
  return files;
}

function readBackWorkspace(workDir: string): WorkspaceFile[] {
  const result: WorkspaceFile[] = [];
  let totalBytes = 0;
  try {
    const names = readdirSync(workDir).sort();
    for (const name of names) {
      if (result.length >= 24) break;
      if (!/^[A-Za-z0-9._-]{1,64}$/.test(name)) continue;
      const full = join(workDir, name);
      const stat = lstatSync(full);
      if (!stat.isFile() || stat.isSymbolicLink()) continue;
      if (stat.size > 65536 || totalBytes + stat.size > 256 * 1024) continue;
      const mode = stat.mode & 0o777;
      let content = "";
      try {
        content = readFileSync(full, "utf8");
      } catch {
        // File may have owner-read bit cleared (e.g. 0244); restore temporarily to snapshot before cleanup.
        try {
          chmodSync(full, mode | 0o400);
          content = readFileSync(full, "utf8");
        } catch {
          continue;
        }
      }
      totalBytes += Buffer.byteLength(content, "utf8");
      result.push({ name, content, mode });
    }
  } catch {
    // Ignore readback errors
  }
  return result;
}

export function sandboxArgs(
  work: string,
  trace: string,
  command: string,
  fault: FaultInjection | null = null,
): string[] {
  return [
    "--unshare-all",
    "--unshare-user",
    "--die-with-parent",
    "--disable-userns",
    "--cap-drop",
    "ALL",
    "--hostname",
    "walk-inside",
    "--clearenv",
    ...["/usr", "/bin", "/lib", "/lib64"]
      .filter(existsSync)
      .flatMap((path) => ["--ro-bind", path, path]),
    "--proc",
    "/proc",
    "--dev",
    "/dev",
    "--tmpfs",
    "/tmp",
    "--dir",
    "/home/learner",
    "--dir",
    "/etc",
    "--ro-bind",
    tracer,
    "/tools/strace",
    "--bind",
    work,
    "/work",
    "--bind",
    trace,
    "/trace",
    "--chdir",
    "/work",
    "--setenv",
    "PATH",
    "/usr/bin:/bin",
    "--setenv",
    "HOME",
    "/home/learner",
    "--setenv",
    "TERM",
    "xterm-256color",
    "--setenv",
    "LANG",
    "C.UTF-8",
    "--setenv",
    "PS1",
    "inside:\w $ ",
    "--",
    "/tools/strace",
    "-f",
    "-q",
    "-tt",
    "-T",
    "-s",
    "160",
    "-yy",
    ...faultToStraceArgs(fault),
    "-o",
    "/trace/events",
    "/bin/bash",
    "--noprofile",
    "--norc",
    "-c",
    command,
  ];
}
export function availability() {
  if (process.platform !== "linux")
    return "Real execution requires Linux with bubblewrap and Python 3.";
  for (const binary of ["bwrap", "python3"]) {
    if (spawnSync(binary, ["--version"], { stdio: "ignore" }).status !== 0)
      return `Missing ${binary}. See README.md for runtime setup.`;
  }
  if (!existsSync(tracer))
    return "Missing strace. Run npm run setup:runtime, then restart the app.";
  return "";
}

export function runSandbox(
  command: string,
  cols: number,
  rows: number,
  send: (message: ServerMessage) => void,
  done: () => void,
  options: { fault?: FaultInjection | null; files?: WorkspaceFile[] | null } = {},
) {
  mkdirSync(join(runtime, "sessions"), { recursive: true });
  const directory = mkdtempSync(join(runtime, "sessions/run-"));
  const work = join(directory, "work");
  const trace = join(directory, "trace");
  mkdirSync(work);
  mkdirSync(trace);
  const seedFiles = options.files ?? DEFAULT_WORKSPACE;
  for (const file of seedFiles) {
    const targetPath = join(work, file.name);
    writeFileSync(targetPath, file.content);
    chmodSync(targetPath, file.mode & 0o777);
  }
  const fault = options.fault ?? null;
  const traceFile = join(trace, "events");
  writeFileSync(traceFile, "");
  // Hold the original inode open: commands cannot redirect the host reader using symlinks.
  const traceFd = openSync(traceFile, "r");
  const parser = new TraceParser();
  let offset = 0,
    pending = "",
    eventCount = 0,
    outputBytes = 0;
  let closed = false,
    reason = "",
    bridgeError = "";
  const bridge = spawn("python3", [join(root, "server/pty_bridge.py")], {
    stdio: ["pipe", "pipe", "pipe"],
  });
  const control = (message: object) => {
    if (!bridge.stdin.destroyed)
      bridge.stdin.write(JSON.stringify(message) + "\n");
  };
  const stop = (why = "Stopped by you.") => {
    reason ||= why;
    bridge.kill("SIGTERM");
  };
  const poll = () => {
    if (closed) return;
    const buffer = Buffer.alloc(65536);
    const events = [];
    for (let i = 0; i < 8; i++) {
      const count = readSync(traceFd, buffer, 0, buffer.length, offset);
      if (!count) break;
      offset += count;
      pending += buffer.subarray(0, count).toString("utf8");
      const lines = pending.split("\n");
      pending = lines.pop()!;
      for (const line of lines) {
        const event = parser.parse(line);
        if (event && eventCount++ < 20000) events.push(event);
      }
      if (offset > 8 * 1024 * 1024 || eventCount >= 20000) {
        stop("Trace limit reached (20,000 events / 8 MiB).");
        break;
      }
    }
    if (events.length) send({ type: "events", events });
  };
  const timer = setInterval(poll, 80);
  const deadline = setTimeout(
    () => stop("Stopped at the 60-second run limit."),
    60000,
  );
  let exitCode = -1;
  createInterface({ input: bridge.stdout }).on("line", (line) => {
    try {
      const message = JSON.parse(line);
      if (message.type === "terminal") {
        outputBytes += Buffer.byteLength(message.data, "base64");
        if (outputBytes > 1024 * 1024)
          stop("Terminal output limit reached (1 MiB).");
        else send(message);
      } else if (message.type === "exit") exitCode = message.code;
    } catch {
      stop("The terminal bridge returned an invalid message.");
    }
  });
  bridge.stderr.on("data", (chunk) => {
    bridgeError = (bridgeError + chunk).slice(-4000);
  });
  bridge.on("error", (error) => {
    bridgeError = error.message;
  });
  bridge.on("close", () => {
    clearInterval(timer);
    clearTimeout(deadline);
    poll();
    closed = true;
    closeSync(traceFd);
    const workspace = readBackWorkspace(work);
    send({
      type: "exit",
      code: exitCode,
      reason:
        reason ||
        (bridgeError
          ? `Terminal bridge error: ${bridgeError}`
          : eventCount
            ? "Command finished."
            : "Sandbox or tracer could not start. See the terminal diagnostic."),
      workspace,
    });
    rmSync(directory, { recursive: true, force: true });
    done();
  });
  send({ type: "started", command, fault });
  control({
    argv: ["bwrap", ...sandboxArgs(work, trace, command, fault)],
    cols,
    rows,
  });
  return {
    input(data: string) {
      control({ type: "input", data });
    },
    resize(cols: number, rows: number) {
      control({ type: "resize", cols, rows });
    },
    stop,
  };
}
