export type Instruction =
  | "dispatch"
  | "open"
  | "read"
  | "write"
  | "read-eof"
  | "close"
  | "diagnostic"
  | "exit"
  | "reap"
  | "done";
export type Place = "process" | "kernel" | "file" | "terminal";
export interface Machine {
  tick: number;
  pc: Instruction;
  file: { name: string; owner: number; mode: number; bytes: number[] };
  process: {
    pid: number;
    euid: number;
    status: "not started" | "running" | "exited";
    exitCode: number | null;
  };
  shell: "ready" | "waiting" | "finished";
  descriptors: Record<
    number,
    { target: "terminal" | "hello.txt"; offset: number }
  >;
  buffer: number[];
  stdout: string;
  stderr: string;
  openError: "EACCES" | null;
}
export interface TraceEvent {
  id: number;
  operation: string;
  actor: "shell" | "cat" | "kernel";
  request: string;
  result: string;
  explanation: string;
  values: Record<string, string | number | boolean>;
  route: Place[];
}
export const copy = <T>(value: T): T => structuredClone(value);
export const modeText = (mode: number) =>
  `0${mode.toString(8).padStart(3, "0")}`;
export const decode = (bytes: number[]) =>
  new TextDecoder().decode(new Uint8Array(bytes));
export function fixture(): Machine {
  return {
    tick: 0,
    pc: "dispatch",
    file: {
      name: "hello.txt",
      owner: 1000,
      mode: 0o644,
      bytes: [...new TextEncoder().encode("hello\n")],
    },
    process: { pid: 101, euid: 1000, status: "not started", exitCode: null },
    shell: "ready",
    descriptors: Object.fromEntries(
      [0, 1, 2].map((fd) => [fd, { target: "terminal", offset: 0 }]),
    ),
    buffer: [],
    stdout: "",
    stderr: "",
    openError: null,
  };
}

/** Execute exactly one instruction. Neither the input nor a prior snapshot is mutated. */
export function step(
  input: Machine,
): { state: Machine; event: TraceEvent } | null {
  if (input.pc === "done") return null;
  const state = copy(input);
  const event: TraceEvent = {
    id: ++state.tick,
    operation: "",
    actor: "cat",
    request: "",
    result: "",
    explanation: "",
    values: {},
    route: [],
  };
  switch (state.pc) {
    case "dispatch":
      state.process.status = "running";
      state.shell = "waiting";
      state.pc = "open";
      Object.assign(event, {
        operation: "dispatch",
        actor: "shell",
        request: "cat hello.txt",
        result: "child PID 101",
        explanation:
          "The shell starts cat with effective UID 1000, then waits for the child.",
        values: { pid: 101, euid: 1000 },
        route: ["terminal", "process"],
      });
      break;
    case "open": {
      const ownerMatches = state.process.euid === state.file.owner;
      // This fixture models a non-root owner. Group/other bits cannot substitute for owner permissions.
      const allowed = ownerMatches && (state.file.mode & 0o400) !== 0;
      let fd = 3;
      while (state.descriptors[fd]) fd++;
      if (allowed) {
        state.descriptors[fd] = { target: "hello.txt", offset: 0 };
        state.pc = "read";
      } else {
        state.openError = "EACCES";
        state.pc = "diagnostic";
      }
      Object.assign(event, {
        operation: "open",
        actor: "kernel",
        request: 'open("hello.txt", O_RDONLY)',
        result: allowed ? `fd ${fd}` : "-1 · EACCES",
        explanation: allowed
          ? "UID matches the owner. The owner-read bit is set, so the kernel opens the file."
          : "UID matches the owner. Owner read is clear; group and other read bits do not apply.",
        values: {
          euid: state.process.euid,
          owner: state.file.owner,
          mode: modeText(state.file.mode),
          ownerMatches,
          ownerRead: (state.file.mode & 0o400) !== 0,
          return: allowed ? fd : -1,
          ...(allowed ? { offset: 0 } : { errno: "EACCES" }),
        },
        route: ["process", "kernel", "file"],
      });
      break;
    }
    case "read":
    case "read-eof": {
      const fd = Object.keys(state.descriptors)
        .map(Number)
        .find((fd) => state.descriptors[fd].target === "hello.txt")!;
      const descriptor = state.descriptors[fd];
      state.buffer = state.file.bytes.slice(
        descriptor.offset,
        descriptor.offset + 6,
      );
      const offsetBefore = descriptor.offset;
      descriptor.offset += state.buffer.length;
      state.pc = state.buffer.length ? "write" : "close";
      Object.assign(event, {
        operation: "read",
        actor: "kernel",
        request: `read(${fd}, buffer, 6)`,
        result: state.buffer.length
          ? `${state.buffer.length} bytes`
          : "0 bytes · EOF",
        explanation: state.buffer.length
          ? "The opened descriptor supplies six bytes. Its offset advances; path permissions are not checked again."
          : "The descriptor offset is at the end of the six-byte file. The next read returns zero.",
        values: {
          fd,
          bytes: state.buffer.length,
          offsetBefore,
          offsetAfter: descriptor.offset,
          buffer: JSON.stringify(decode(state.buffer)),
        },
        route: ["file", "kernel", "process"],
      });
      break;
    }
    case "write":
      state.stdout += decode(state.buffer);
      state.pc = "read-eof";
      Object.assign(event, {
        operation: "write",
        request: "write(1, buffer, 6)",
        result: `${state.buffer.length} bytes → stdout`,
        explanation: "cat writes its buffer to terminal-backed descriptor 1.",
        values: {
          fd: 1,
          bytes: state.buffer.length,
          stream: "stdout",
          text: JSON.stringify(decode(state.buffer)),
        },
        route: ["process", "kernel", "terminal"],
      });
      break;
    case "close": {
      const fd = Object.keys(state.descriptors)
        .map(Number)
        .find((fd) => state.descriptors[fd].target === "hello.txt")!;
      delete state.descriptors[fd];
      state.pc = "exit";
      Object.assign(event, {
        operation: "close",
        actor: "kernel",
        request: `close(${fd})`,
        result: "0",
        explanation: "The kernel releases the opened file descriptor.",
        values: { fd },
        route: ["process", "kernel"],
      });
      break;
    }
    case "diagnostic": {
      const message = `cat: ${state.file.name}: Permission denied\n`;
      state.stderr += message;
      state.pc = "exit";
      Object.assign(event, {
        operation: "write",
        request: "write(2, diagnostic, 39)",
        result: `${new TextEncoder().encode(message).length} bytes → stderr`,
        explanation:
          "cat reports the failed open on descriptor 2. It has no file descriptor to read.",
        values: {
          fd: 2,
          bytes: new TextEncoder().encode(message).length,
          stream: "stderr",
          text: JSON.stringify(message),
        },
        route: ["process", "kernel", "terminal"],
      });
      event.request = `write(2, diagnostic, ${event.values.bytes})`;
      break;
    }
    case "exit": {
      const code = state.openError ? 1 : 0;
      state.process.exitCode = code;
      state.process.status = "exited";
      state.pc = "reap";
      Object.assign(event, {
        operation: "exit",
        request: `exit(${code})`,
        result: `status ${code}`,
        explanation: "The child exits. The shell can now collect its status.",
        values: { exitCode: code },
        route: ["process", "kernel"],
      });
      break;
    }
    case "reap":
      state.shell = "finished";
      state.pc = "done";
      Object.assign(event, {
        operation: "wait",
        actor: "shell",
        request: "waitpid(101)",
        result: `status ${state.process.exitCode}`,
        explanation:
          "The shell collects the child’s exit status. This run is complete.",
        values: { pid: 101, exitCode: state.process.exitCode! },
        route: ["kernel", "terminal"],
      });
      break;
  }
  return { state, event };
}
