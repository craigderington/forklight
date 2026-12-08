export type Category =
  "process" | "files" | "io" | "memory" | "network" | "other";
export interface Syscall {
  id: number;
  pid: number;
  name: string;
  args: string;
  result: string;
  category: Category;
  error: boolean;
  raw: string;
}
export type ServerMessage =
  | { type: "ready"; available: boolean; reason: string }
  | { type: "started"; command: string }
  | { type: "terminal"; data: string }
  | { type: "events"; events: Syscall[] }
  | { type: "exit"; code: number; reason: string }
  | { type: "error"; message: string };
