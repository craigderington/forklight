import type { Syscall } from "./types.ts";

export interface ObservedProcess {
  pid: number;
  parent: number | null;
  name: string;
  state: string;
  fds: Map<number, string>;
}
export function inspect(events: Syscall[]) {
  const processes = new Map<number, ObservedProcess>();
  const paths = new Map<
    string,
    { operation: string; result: string; error: boolean }
  >();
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
      });
    return processes.get(pid)!;
  };
  for (const event of events) {
    const process = ensure(event.pid);
    const annotated = event.args.match(/^(\d+)<([^>]+)>/);
    if (annotated) process.fds.set(Number(annotated[1]), annotated[2]);
    if (/^pipe2?$/.test(event.name) && !event.error) {
      for (const descriptor of event.args.matchAll(/(\d+)<(pipe:\[\d+\])>/g)) {
        process.fds.set(Number(descriptor[1]), descriptor[2]);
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
      }
    }
    if (event.name === "process_exit") process.state = event.result;
    if (/^open/.test(event.name) && !event.error) {
      const match = event.result.match(/^(\d+)(?:<(.+)>)?/);
      if (match)
        process.fds.set(
          Number(match[1]),
          match[2] || event.args.match(/"([^"]+)"/)?.[1] || "opened file",
        );
    }
    if (event.name === "close" && event.result === "0")
      process.fds.delete(Number(event.args.match(/^\d+/)?.[0]));
    if (/^dup/.test(event.name) && !event.error) {
      const source = Number(event.args.match(/^\d+/)?.[0]);
      const destination = Number(event.result.match(/^\d+/)?.[0]);
      if (Number.isFinite(destination))
        process.fds.set(
          destination,
          event.result.match(/^\d+<([^>]+)>/)?.[1] ||
            process.fds.get(source) ||
            "duplicated descriptor",
        );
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
  }
  return { processes: [...processes.values()], paths: [...paths.entries()] };
}
export function describe(event: Syscall) {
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
    return "The process changes its virtual memory mappings. These are requests to the kernel, not a view of every CPU instruction or memory access.";
  if (event.category === "network")
    return "A real socket operation. This sandbox has an isolated network namespace and cannot reach the host network or internet.";
  if (event.category === "files")
    return "The process asks the kernel about a file or directory. The arguments and return value below are captured from the real call.";
  return "A real kernel boundary crossing, captured by strace. Inspect its arguments and result below; internal computations between system calls are not recorded.";
}
