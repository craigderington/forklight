import type { Category, Syscall } from "../src/live/types.ts";

export function category(name: string): Category {
  if (
    /^(exec|clone|fork|vfork|wait|exit|kill|tgkill|setpgid|setsid|prctl)/.test(
      name,
    )
  )
    return "process";
  if (/^(rt_sig|sig|pause|signalfd)/.test(name)) return "signal";
  if (
    /^(open|close|stat|fstat|lstat|newfstat|access|faccess|readlink|getdents|chdir|getcwd|mkdir|rmdir|rename|unlink|chmod|fchmod|chown|link|symlink|truncate|utime)/.test(
      name,
    )
  )
    return "files";
  if (
    /^(read|write|pread|pwrite|pipe|dup|lseek|ioctl|fcntl|poll|ppoll|select|pselect|epoll|sendfile|splice|copy_file)/.test(
      name,
    )
  )
    return "io";
  if (/^(mmap|munmap|mprotect|brk|mremap|madvise|mlock|memfd)/.test(name))
    return "memory";
  if (
    /^(socket|connect|bind|listen|accept|send|recv|getpeer|getsock|setsock|shutdown)/.test(
      name,
    )
  )
    return "network";
  return "other";
}

/** strace -f -tt -T emits PID-prefixed lines with optional timestamps, durations, and signals. */
export class TraceParser {
  private pending = new Map<number, { body: string; timestamp?: string }>();
  private nextId = 1;
  parse(raw: string): Syscall | null {
    const prefix = raw.match(/^\s*(?:\[pid\s+(\d+)\]|(\d+))\s+(.*)$/);
    if (!prefix) return null;
    const pid = Number(prefix[1] || prefix[2]);
    let body = prefix[3];
    let timestamp: string | undefined;
    const tsMatch = body.match(/^(\d{2}:\d{2}:\d{2}\.\d+)\s+(.*)$/);
    if (tsMatch) {
      timestamp = tsMatch[1];
      body = tsMatch[2];
    }
    if (body.endsWith("<unfinished ...>")) {
      this.pending.set(pid, {
        body: body.slice(0, -"<unfinished ...>".length),
        timestamp,
      });
      return null;
    }
    const resumed = body.match(/^<\.\.\. (\w+) resumed>(.*)$/);
    if (resumed) {
      const initial = this.pending.get(pid);
      this.pending.delete(pid);
      if (initial?.timestamp && !timestamp) timestamp = initial.timestamp;
      body = initial ? initial.body + resumed[2] : `${resumed[1]}(${resumed[2]}`;
    }
    const sig = body.match(/^---\s+(SIG\w+)\s+(?:\{(.*)\}|(.*?))\s+---$/);
    if (sig) {
      const name = sig[1];
      const detail = (sig[2] || sig[3] || "").trim();
      const benign = /^(SIGCHLD|SIGWINCH|SIGCONT|SIGURG)$/.test(name);
      return {
        id: this.nextId++,
        pid,
        name,
        args: detail,
        result: "signal delivered",
        category: "signal",
        error: !benign,
        raw: `${pid} ${body}`,
        ...(timestamp ? { timestamp } : {}),
        signal: { name, detail },
      };
    }
    const call = body.match(/^(\w+)\((.*)\)\s+=\s+(.*)$/);
    if (call) {
      let result = call[3];
      let durationUs: number | undefined;
      const durMatch = result.match(/^(.*?)\s+<(\d+\.\d+)>$/);
      if (durMatch) {
        result = durMatch[1];
        durationUs = Math.round(Number(durMatch[2]) * 1_000_000);
      }
      return {
        id: this.nextId++,
        pid,
        name: call[1],
        args: call[2],
        result,
        category: category(call[1]),
        error: /^-1\b/.test(result),
        raw: `${pid} ${body}`,
        ...(timestamp ? { timestamp } : {}),
        ...(durationUs !== undefined ? { durationUs } : {}),
      };
    }
    const exit = body.match(
      /^\+\+\+ (exited with (\d+)|killed by (\S+)).*\+\+\+$/,
    );
    if (exit)
      return {
        id: this.nextId++,
        pid,
        name: "process_exit",
        args: "",
        result: exit[1],
        category: "process",
        error: !!exit[3] || Number(exit[2]) !== 0,
        raw,
        ...(timestamp ? { timestamp } : {}),
      };
    // Tracer diagnostics are not presented as completed syscalls.
    return null;
  }
}
