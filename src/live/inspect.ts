import type { Category, Syscall } from "./types.ts";

export type FdOrigin = "stdio" | "inherited" | "opened" | "pipe" | "dup";

export interface ObservedProcess {
  pid: number;
  parent: number | null;
  name: string;
  state: string;
  fds: Map<number, string>;
  fdOrigins: Map<number, FdOrigin>;
}

export interface MemoryRegion {
  id: string;
  pid: number;
  address: string;
  size: number;
  prot: string;
  flags: string;
  backing: string;
  kind: "mmap" | "brk";
  active: boolean;
}

export interface TimingSummary {
  totalUs: number;
  timedCount: number;
  hotspots: {
    id: number;
    pid: number;
    name: string;
    durationUs: number;
    result: string;
  }[];
  byCategory: Record<Category, number>;
}

export function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${bytes} B`;
}

export function formatDuration(us: number): string {
  if (us >= 1_000_000) return `${(us / 1_000_000).toFixed(2)} s`;
  if (us >= 1_000) return `${(us / 1_000).toFixed(2)} ms`;
  return `${us} µs`;
}

export function formatProtShort(prot: string): string {
  if (prot.includes("PROT_NONE")) return "---";
  return `${prot.includes("PROT_READ") ? "r" : "-"}${prot.includes("PROT_WRITE") ? "w" : "-"}${prot.includes("PROT_EXEC") ? "x" : "-"}`;
}

export function inspect(events: Syscall[]) {
  const processes = new Map<number, ObservedProcess>();
  const paths = new Map<
    string,
    { operation: string; result: string; error: boolean }
  >();
  const memoryRegions: MemoryRegion[] = [];
  const activeMmapByKey = new Map<string, MemoryRegion>();
  const brkByPid = new Map<number, bigint>();
  const signals: Syscall[] = [];
  const byCategory: Record<Category, number> = {
    process: 0,
    files: 0,
    io: 0,
    memory: 0,
    network: 0,
    signal: 0,
    other: 0,
  };
  let totalUs = 0;
  let timedCount = 0;
  const timed: {
    id: number;
    pid: number;
    name: string;
    durationUs: number;
    result: string;
  }[] = [];

  const ensure = (pid: number) => {
    if (!processes.has(pid))
      processes.set(pid, {
        pid,
        parent: null,
        name: "process",
        state: "observed",
        fds: new Map([
          [0, "terminal input"],
          [1, "terminal output"],
          [2, "terminal error"],
        ]),
        fdOrigins: new Map<number, FdOrigin>([
          [0, "stdio"],
          [1, "stdio"],
          [2, "stdio"],
        ]),
      });
    return processes.get(pid)!;
  };

  for (const event of events) {
    const process = ensure(event.pid);
    if (event.durationUs !== undefined) {
      totalUs += event.durationUs;
      timedCount++;
      byCategory[event.category] += event.durationUs;
      timed.push({
        id: event.id,
        pid: event.pid,
        name: event.name,
        durationUs: event.durationUs,
        result: event.result,
      });
    }
    if (event.signal) {
      signals.push(event);
    }
    const annotated = event.args.match(/^(\d+)<([^>]+)>/);
    if (annotated) {
      const fdNum = Number(annotated[1]);
      process.fds.set(fdNum, annotated[2]);
      if (!process.fdOrigins.has(fdNum)) {
        process.fdOrigins.set(
          fdNum,
          annotated[2].startsWith("pipe:") ? "pipe" : "opened",
        );
      }
    }
    if (/^pipe2?$/.test(event.name) && !event.error) {
      for (const descriptor of event.args.matchAll(/(\d+)<(pipe:\[\d+\])>/g)) {
        const fdNum = Number(descriptor[1]);
        process.fds.set(fdNum, descriptor[2]);
        process.fdOrigins.set(fdNum, "pipe");
      }
    }
    if (event.name === "execve" && !event.error)
      process.name =
        event.args
          .match(/^"([^"]+)"/)?.[1]
          .split("/")
          .pop() || "process";
    if (
      /^(clone3?|fork|vfork)$/.test(event.name) &&
      /^\d+/.test(event.result)
    ) {
      const childPid = Number(event.result.match(/^\d+/)![0]);
      const alreadyObserved = processes.has(childPid);
      const child = ensure(childPid);
      child.parent = event.pid;
      if (!alreadyObserved) {
        child.name = process.name;
        child.fds = new Map(process.fds);
        child.fdOrigins = new Map(
          [...process.fds.keys()].map((fd) => [
            fd,
            fd <= 2 && process.fdOrigins.get(fd) === "stdio"
              ? "stdio"
              : "inherited",
          ]),
        );
      }
    }
    if (event.name === "process_exit") process.state = event.result;
    if (/^open/.test(event.name) && !event.error) {
      const match = event.result.match(/^(\d+)(?:<(.+)>)?/);
      if (match) {
        const fdNum = Number(match[1]);
        process.fds.set(
          fdNum,
          match[2] || event.args.match(/"([^"]+)"/)?.[1] || "opened file",
        );
        process.fdOrigins.set(fdNum, "opened");
      }
    }
    if (event.name === "close" && event.result === "0") {
      const fdNum = Number(event.args.match(/^\d+/)?.[0]);
      process.fds.delete(fdNum);
      process.fdOrigins.delete(fdNum);
    }
    if (/^dup/.test(event.name) && !event.error) {
      const source = Number(event.args.match(/^\d+/)?.[0]);
      const destination = Number(event.result.match(/^\d+/)?.[0]);
      if (Number.isFinite(destination)) {
        process.fds.set(
          destination,
          event.result.match(/^\d+<([^>]+)>/)?.[1] ||
            process.fds.get(source) ||
            "duplicated descriptor",
        );
        process.fdOrigins.set(destination, "dup");
      }
    }
    if (event.category === "files") {
      const path = event.args.match(/"((?:[^"\\]|\\.)*)"/)?.[1];
      if (path)
        paths.set(path, {
          operation: event.name,
          result: event.result,
          error: event.error,
        });
    }
    // Real virtual memory observations from mmap/munmap/mprotect/brk
    if (event.name === "mmap" && !event.error) {
      const addr = event.result.match(/^(0x[0-9a-fA-F]+)/)?.[1];
      const parts = event.args.split(",").map((part) => part.trim());
      const size = Number(parts[1]);
      if (addr && Number.isFinite(size) && size > 0) {
        const prot = parts[2] || "PROT_NONE";
        const flags = parts[3] || "";
        const fdPart = parts[4] || "-1";
        const fdBacked = fdPart.match(/^\d+<([^>]+)>$/)?.[1];
        const backing = fdBacked
          ? fdBacked.split("/").pop() || fdBacked
          : flags.includes("MAP_ANONYMOUS") || fdPart.startsWith("-1")
            ? "anonymous"
            : `fd ${fdPart}`;
        const region: MemoryRegion = {
          id: `${event.pid}:${addr}:${event.id}`,
          pid: event.pid,
          address: addr,
          size,
          prot,
          flags,
          backing,
          kind: "mmap",
          active: true,
        };
        memoryRegions.push(region);
        activeMmapByKey.set(`${event.pid}:${addr}`, region);
      }
    } else if (event.name === "munmap" && !event.error) {
      const addr = event.args.match(/^(0x[0-9a-fA-F]+)/)?.[1];
      if (addr) {
        const existing = activeMmapByKey.get(`${event.pid}:${addr}`);
        if (existing) {
          existing.active = false;
          activeMmapByKey.delete(`${event.pid}:${addr}`);
        }
      }
    } else if (event.name === "mprotect" && !event.error) {
      const parts = event.args.split(",").map((part) => part.trim());
      const addr = parts[0];
      const prot = parts[2];
      if (addr && prot) {
        const existing = activeMmapByKey.get(`${event.pid}:${addr}`);
        if (existing) existing.prot = prot;
      }
    } else if (event.name === "brk" && !event.error) {
      const addr = event.result.match(/^(0x[0-9a-fA-F]+)/)?.[1];
      if (addr) {
        try {
          const nextBrk = BigInt(addr);
          const prevBrk = brkByPid.get(event.pid);
          brkByPid.set(event.pid, nextBrk);
          if (prevBrk !== undefined && nextBrk > prevBrk) {
            const delta = Number(nextBrk - prevBrk);
            if (Number.isFinite(delta) && delta > 0) {
              memoryRegions.push({
                id: `${event.pid}:brk:${event.id}`,
                pid: event.pid,
                address: `0x${prevBrk.toString(16)}`,
                size: delta,
                prot: "PROT_READ|PROT_WRITE",
                flags: "HEAP_BRK",
                backing: "heap (brk)",
                kind: "brk",
                active: true,
              });
            }
          }
        } catch {
          // Ignore unparseable addresses
        }
      }
    }
  }

  timed.sort((a, b) => b.durationUs - a.durationUs);
  const activeMemoryBytes = memoryRegions
    .filter((region) => region.active)
    .reduce((sum, region) => sum + region.size, 0);

  return {
    processes: [...processes.values()],
    paths: [...paths.entries()],
    memoryRegions,
    activeMemoryBytes,
    signals,
    timing: {
      totalUs,
      timedCount,
      hotspots: timed.slice(0, 5),
      byCategory,
    } satisfies TimingSummary,
  };
}

export function describe(event: Syscall) {
  if (event.signal)
    return `The kernel delivered ${event.signal.name} to PID ${event.pid}. ${event.signal.name === "SIGCHLD" ? "A child process changed state or exited." : "Signals interrupt normal execution flow or trigger registered handlers."}`;
  if (event.name === "process_exit")
    return "This process ended. Its actual exit status or terminating signal is recorded here.";
  if (event.error)
    return `The kernel rejected this ${event.name} request. The return value includes the actual errno. Failed calls can be normal probes; the command may continue.`;
  if (/^open/.test(event.name))
    return "The process asks the kernel to open a path. A successful result is a file descriptor, used by later reads and writes.";
  if (/^(read|pread)/.test(event.name))
    return "Bytes move from a descriptor into the process. The return value is the actual number of bytes read; zero means end of input.";
  if (/^(write|pwrite)/.test(event.name))
    return "Bytes move from the process to a descriptor. Descriptors 1 and 2 normally reach the terminal, but a pipe or redirect can change that.";
  if (/^exec/.test(event.name))
    return "This process asks the kernel to load a program. A successful exec replaces its program while keeping the same PID.";
  if (/^(clone|fork|vfork)/.test(event.name))
    return "The process creates a child or thread. A positive return value identifies it; shell pipelines use this machinery to run programs together.";
  if (event.category === "memory")
    return "The process changes its virtual memory mappings (mmap/mprotect/munmap/brk). Region addresses, sizes, and protection flags come directly from the trace.";
  if (event.category === "network")
    return "A real socket operation. This sandbox has an isolated network namespace and cannot reach the host network or internet.";
  if (event.category === "signal")
    return "A signal configuration or wait call. Signals notify processes about child exits, interrupts, or broken pipes.";
  if (event.category === "files")
    return "The process asks the kernel about a file or directory. The arguments and return value below are captured from the real call.";
  return "A real kernel boundary crossing, captured by strace. Inspect its arguments and result below; internal computations between system calls are not recorded.";
}
