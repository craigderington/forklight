import { spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  openSync,
  readSync,
  closeSync,
  rmSync,
} from "node:fs";
import { resolve, join } from "node:path";
import { createInterface } from "node:readline";
import { TraceParser } from "./trace.ts";
import type { ServerMessage } from "../src/live/types.ts";

const root = resolve(import.meta.dirname, "..");
const runtime = join(root, ".runtime");
export const tracer = existsSync(join(runtime, "tools/bin/strace"))
  ? join(runtime, "tools/bin/strace")
  : "/usr/bin/strace";
export function sandboxArgs(
  work: string,
  trace: string,
  command: string,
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
    "-s",
    "160",
    "-yy",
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
) {
  mkdirSync(join(runtime, "sessions"), { recursive: true });
  const directory = mkdtempSync(join(runtime, "sessions/run-"));
  const work = join(directory, "work");
  const trace = join(directory, "trace");
  mkdirSync(work);
  mkdirSync(trace);
  writeFileSync(join(work, "hello.txt"), "hello\n");
  writeFileSync(join(work, "numbers.txt"), "one\ntwo\nthree\n");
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
    });
    rmSync(directory, { recursive: true, force: true });
    done();
  });
  send({ type: "started", command });
  control({
    argv: ["bwrap", ...sandboxArgs(work, trace, command)],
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
