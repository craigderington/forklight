import { copy, fixture, step } from "../machine/runtime.ts";
import type { Machine, TraceEvent } from "../machine/runtime.ts";

export interface Entry {
  event: TraceEvent;
  snapshot: Machine;
}
export interface Run {
  state: Machine;
  trace: Entry[];
  selected: number | null;
}
export interface Divergence {
  index: number;
  original: TraceEvent;
  fork: TraceEvent;
}
export interface Session {
  original: Run;
  fork: Run | null;
  started: boolean;
  pairStepped: boolean;
  intervention: boolean;
  divergence: Divergence | null;
}
export const freshSession = (): Session => ({
  original: { state: fixture(), trace: [], selected: null },
  fork: null,
  started: false,
  pairStepped: false,
  intervention: false,
  divergence: null,
});
export function advanceRun(run: Run): Run {
  const next = step(run.state);
  return next
    ? {
        state: next.state,
        trace: [
          ...run.trace,
          { event: next.event, snapshot: copy(next.state) },
        ],
        selected: null,
      }
    : run;
}
export const atBreakpoint = (session: Session) =>
  session.started && session.original.state.pc === "open" && !session.fork;
export const finished = (session: Session) =>
  session.original.state.pc === "done" &&
  (!session.fork || session.fork.state.pc === "done");
export function start(session: Session, command: string): Session {
  if (session.started || command.trim() !== "cat hello.txt") return session;
  return { ...session, started: true, original: advanceRun(session.original) };
}
export function forkHere(session: Session): Session {
  if (!atBreakpoint(session)) return session;
  return { ...session, fork: copy(session.original) };
}
export function revokeRead(session: Session): Session {
  if (!session.fork || session.pairStepped || session.intervention)
    return session;
  const branch = copy(session.fork);
  branch.state.file.mode &= ~0o400;
  branch.selected = null;
  return { ...session, fork: branch, intervention: true };
}
export function advance(session: Session): Session {
  if (!session.started || finished(session)) return session;
  const original = advanceRun(session.original);
  const fork = session.fork ? advanceRun(session.fork) : null;
  let divergence = session.divergence;
  if (fork && !divergence) {
    // Dispatch is the shared prefix. Intervention metadata never enters the execution trace.
    for (
      let index = 1;
      index < Math.min(original.trace.length, fork.trace.length);
      index++
    ) {
      const left = original.trace[index].event;
      const right = fork.trace[index].event;
      if (JSON.stringify(left) !== JSON.stringify(right)) {
        divergence = { index, original: copy(left), fork: copy(right) };
        break;
      }
    }
  }
  return { ...session, original, fork, pairStepped: !!fork, divergence };
}

export interface Scheduler {
  set(callback: () => void, delay: number): unknown;
  clear(handle: unknown): void;
}
const browserScheduler: Scheduler = {
  set: (callback, delay) => setTimeout(callback, delay),
  clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};
/** Playback only schedules pure model steps. A generation token invalidates even already queued callbacks. */
export class Playback {
  private generation = 0;
  private timer: unknown;
  playing = false;
  private get: () => Session;
  private update: (session: Session) => void;
  private scheduler: Scheduler;
  constructor(
    get: () => Session,
    update: (session: Session) => void,
    scheduler = browserScheduler,
  ) {
    this.get = get;
    this.update = update;
    this.scheduler = scheduler;
  }
  play() {
    this.stop();
    if (!this.get().started || finished(this.get())) return;
    this.playing = true;
    const generation = this.generation;
    const tick = () => {
      if (generation !== this.generation) return;
      const next = advance(this.get());
      if (finished(next)) this.playing = false;
      this.update(next);
      if (this.playing && generation === this.generation)
        this.timer = this.scheduler.set(tick, 850);
    };
    this.timer = this.scheduler.set(tick, 850);
  }
  stop() {
    this.generation++;
    this.scheduler.clear(this.timer);
    this.playing = false;
  }
}
