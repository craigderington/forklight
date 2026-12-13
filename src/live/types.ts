export type Category =
  | "process"
  | "files"
  | "io"
  | "memory"
  | "network"
  | "signal"
  | "other";
export interface SignalInfo {
  name: string;
  detail: string;
}
export type InjectableSyscall =
  | "openat"
  | "read"
  | "write"
  | "mmap"
  | "clone"
  | "socket";
export type InjectableError =
  | "EACCES"
  | "ENOENT"
  | "EIO"
  | "ENOMEM"
  | "ENOSPC"
  | "EPIPE"
  | "EPERM";
export interface FaultInjection {
  syscall: InjectableSyscall;
  error?: InjectableError;
  delayMs?: number;
  when?: number;
}
export interface WorkspaceFile {
  name: string;
  content: string;
  mode: number;
}
export interface Syscall {
  id: number;
  pid: number;
  name: string;
  args: string;
  result: string;
  category: Category;
  error: boolean;
  raw: string;
  timestamp?: string;
  durationUs?: number;
  signal?: SignalInfo;
}
export type ServerMessage =
  | { type: "ready"; available: boolean; reason: string }
  | { type: "started"; command: string; fault?: FaultInjection | null }
  | { type: "terminal"; data: string }
  | { type: "events"; events: Syscall[] }
  | {
      type: "exit";
      code: number;
      reason: string;
      workspace?: WorkspaceFile[];
    }
  | { type: "error"; message: string };
