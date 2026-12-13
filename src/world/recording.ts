import type { Syscall } from "../live/types.ts";
import { storyIndices } from "./model.ts";

export interface Recording {
  format: "walk-inside-strace-v1";
  command: string;
  events: Syscall[];
  terminalBase64: string[];
  limits: { stringBytes: number };
}
/** Files are data only. Opening a recording never executes its command. */
export function parseRecording(value: unknown): Recording {
  if (!value || typeof value !== "object")
    throw new Error("Choose a Walk-Inside trace JSON file.");
  const data = value as Record<string, unknown>;
  if (
    data.format !== "walk-inside-strace-v1" ||
    typeof data.command !== "string" ||
    data.command.length > 8192 ||
    !Array.isArray(data.events) ||
    data.events.length > 20000 ||
    !Array.isArray(data.terminalBase64) ||
    data.terminalBase64.length > 20000
  )
    throw new Error("This file is not a supported Walk-Inside recording.");
  const categories = new Set([
    "process",
    "files",
    "io",
    "memory",
    "network",
    "signal",
    "other",
  ]);
  const events = data.events.map((event: unknown, index: number) => {
    if (!event || typeof event !== "object")
      throw new Error("A recorded event is invalid.");
    const item = event as Record<string, unknown>;
    if (
      item.id !== index + 1 ||
      !Number.isSafeInteger(item.pid) ||
      Number(item.pid) < 1 ||
      !categories.has(String(item.category)) ||
      typeof item.error !== "boolean" ||
      ["name", "args", "result", "raw"].some(
        (key) =>
          typeof item[key] !== "string" || (item[key] as string).length > 65536,
      )
    )
      throw new Error(`Recorded event ${index + 1} is invalid.`);
    const parsed: Syscall = {
      id: item.id as number,
      pid: item.pid as number,
      name: item.name as string,
      args: item.args as string,
      result: item.result as string,
      category: item.category as Syscall["category"],
      error: item.error as boolean,
      raw: item.raw as string,
    };
    if (typeof item.timestamp === "string" && item.timestamp.length <= 32)
      parsed.timestamp = item.timestamp;
    if (
      typeof item.durationUs === "number" &&
      Number.isFinite(item.durationUs) &&
      item.durationUs >= 0
    )
      parsed.durationUs = item.durationUs;
    if (
      item.signal &&
      typeof item.signal === "object" &&
      typeof (item.signal as Record<string, unknown>).name === "string"
    ) {
      parsed.signal = {
        name: String((item.signal as Record<string, unknown>).name).slice(0, 32),
        detail: String(
          (item.signal as Record<string, unknown>).detail ?? "",
        ).slice(0, 512),
      };
    }
    return parsed;
  });
  let size = 0;
  const terminalBase64 = data.terminalBase64.map((chunk: unknown) => {
    if (
      typeof chunk !== "string" ||
      chunk.length > 1500000 ||
      chunk.length % 4 !== 0 ||
      !/^[A-Za-z0-9+/]*={0,2}$/.test(chunk)
    )
      throw new Error("The terminal recording is invalid.");
    size += chunk.length;
    if (size > 1500000) throw new Error("The terminal recording is too large.");
    return chunk;
  });
  return {
    format: "walk-inside-strace-v1",
    command: data.command,
    events,
    terminalBase64,
    limits: { stringBytes: 160 },
  };
}

export interface ReplayScheduler {
  set(callback: () => void, delay: number): unknown;
  clear(handle: unknown): void;
}
export class StoryReplay {
  private handle: unknown;
  private generation = 0;
  private scheduler: ReplayScheduler;
  playing = false;
  constructor(
    scheduler: ReplayScheduler = {
      set: (fn, delay) => setTimeout(fn, delay),
      clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
    },
  ) {
    this.scheduler = scheduler;
  }
  play(
    events: Syscall[],
    select: (index: number) => void,
    finish: () => void,
    delay = 650,
  ) {
    this.stop();
    const indices = storyIndices(events);
    if (!indices.length) return;
    this.playing = true;
    const generation = this.generation;
    let cursor = 0;
    const tick = () => {
      if (generation !== this.generation) return;
      select(indices[cursor++]);
      if (cursor === indices.length) {
        this.playing = false;
        finish();
      } else this.handle = this.scheduler.set(tick, delay);
    };
    tick();
  }
  stop() {
    this.generation++;
    this.playing = false;
    this.scheduler.clear(this.handle);
  }
}
