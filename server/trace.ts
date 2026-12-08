import type { Category, Syscall } from "../src/live/types.ts";

export function category(name: string): Category {
  if (
    /^(exec|clone|fork|vfork|wait|exit|kill|tgkill|setpgid|setsid|prctl)/.test(
      name,
    )
  )
    return "process";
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

/** strace -f emits PID-prefixed lines. Incomplete calls may interleave across processes. */
export class TraceParser {
  private pending = new Map<number, string>();
  private nextId = 1;
  parse(raw: string): Syscall | null {
    const prefix = raw.match(/^\s*(?:\[pid\s+(\d+)\]|(\d+))\s+(.*)$/);
    if (!prefix) return null;
    const pid = Number(prefix[1] || prefix[2]);
    let body = prefix[3];
    if (body.endsWith("<unfinished ...>")) {
      this.pending.set(pid, body.slice(0, -"<unfinished ...>".length));
      return null;
    }
    const resumed = body.match(/^<\.\.\. (\w+) resumed>(.*)$/);
    if (resumed) {
      const initial = this.pending.get(pid);
      this.pending.delete(pid);
      body = initial ? initial + resumed[2] : `${resumed[1]}(${resumed[2]}`;
    }
    const call = body.match(/^(\w+)\((.*)\)\s+=\s+(.*)$/);
    if (call)
      return {
        id: this.nextId++,
        pid,
        name: call[1],
        args: call[2],
        result: call[3],
        category: category(call[1]),
        error: /^-1\b/.test(call[3]),
        raw: `${pid} ${body}`,
      };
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
      };
    // Signals and tracer diagnostics are not presented as completed syscalls.
    return null;
  }
}
