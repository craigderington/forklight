import { isStoryEvent, firstString, descriptorTarget } from "./model.ts";
import type { FaultInjection, Syscall } from "../live/types.ts";

export interface CapturedRun {
  label: string;
  command: string;
  exitCode: number | null;
  events: Syscall[];
  terminalBase64: string[];
  fault?: FaultInjection | null;
}

export interface NormalizedStep {
  order: number;
  eventId: number;
  eventIndex: number;
  actor: string;
  operation: string;
  target: string;
  outcome: string;
  error: boolean;
  durationUs?: number;
  signature: string;
  rawEvent: Syscall;
}

export interface DivergencePoint {
  step: number;
  reason: string;
  left: NormalizedStep | null;
  right: NormalizedStep | null;
}

export interface AlignedRow {
  step: number;
  left: NormalizedStep | null;
  right: NormalizedStep | null;
  diverged: boolean;
  isFirstDivergence: boolean;
}

export interface TraceDiff {
  identical: boolean;
  sharedPrefixLength: number;
  firstDivergence: DivergencePoint | null;
  alignedRows: AlignedRow[];
  summary: {
    leftTotal: number;
    rightTotal: number;
    leftStory: number;
    rightStory: number;
    leftErrors: number;
    rightErrors: number;
    leftDurationUs: number;
    rightDurationUs: number;
    leftExit: number | null;
    rightExit: number | null;
  };
}

/** Count 1-based occurrence of a syscall name up to and including selectedIndex (for strace inject when=N). */
export function countSyscallOccurrence(
  events: Syscall[],
  selectedIndex: number,
): number {
  const target = events[selectedIndex];
  if (!target) return 1;
  let count = 0;
  for (let i = 0; i <= selectedIndex && i < events.length; i++) {
    if (events[i].name === target.name) count++;
  }
  return Math.max(1, count);
}

/** Normalize ephemeral PIDs, pipe IDs, PTY numbers, and hex addresses so two real runs can be compared cleanly. */
export function normalizeTrace(
  events: Syscall[],
  storyOnly = true,
): NormalizedStep[] {
  const pidMap = new Map<number, string>();
  const pipeMap = new Map<string, string>();
  const pidAlias = (pid: number) => {
    let alias = pidMap.get(pid);
    if (!alias) {
      alias = `P${pidMap.size + 1}`;
      pidMap.set(pid, alias);
    }
    return alias;
  };
  const pipeAlias = (id: string) => {
    let alias = pipeMap.get(id);
    if (!alias) {
      alias = `pipe#${pipeMap.size + 1}`;
      pipeMap.set(id, alias);
    }
    return alias;
  };
  const scrub = (text: string) =>
    text
      .replace(/pipe:\[(\d+)\]/g, (_, id) => pipeAlias(id))
      .replace(/\/dev\/pts\/\d+/g, "/dev/pts/TTY")
      .replace(/0x[0-9a-fA-F]+/g, "0xADDR");

  // Assign PID aliases in order across the entire trace first so story filtering keeps consistent actor IDs.
  for (const event of events) pidAlias(event.pid);

  const steps: NormalizedStep[] = [];
  events.forEach((event, eventIndex) => {
    if (storyOnly && !isStoryEvent(event)) return;
    const actor = pidAlias(event.pid);
    const operation = event.signal
      ? `signal:${event.signal.name}`
      : event.name;
    let target = "";
    if (/^open/.test(event.name)) {
      target = firstString(event.args);
    } else if (/^(read|write|pread|pwrite|close|dup)/.test(event.name)) {
      const desc = descriptorTarget(event.args);
      target = desc ? scrub(desc) : (event.args.match(/^\d+/)?.[0] ?? "");
    } else if (event.name === "execve") {
      target = firstString(event.args);
    } else if (/^pipe/.test(event.name)) {
      target = scrub(
        [...event.args.matchAll(/pipe:\[\d+\]/g)].map((m) => m[0]).join(","),
      );
    } else if (event.signal) {
      target = event.signal.name;
    } else {
      target = scrub(firstString(event.args));
    }

    let outcome = scrub(event.result);
    if (/^(clone3?|fork|vfork)$/.test(event.name) && /^\d+$/.test(outcome)) {
      outcome = pidAlias(Number(outcome));
    } else if (
      /^(wait4|waitid|waitpid)$/.test(event.name) &&
      /^\d+$/.test(outcome)
    ) {
      outcome = pidAlias(Number(outcome));
    } else if (/^open/.test(event.name) && !event.error) {
      outcome = outcome.replace(/^(\d+)<([^>]+)>$/, (_, fd, path) => `fd ${fd}<${scrub(path)}>`);
    }

    const signature = `${actor}|${operation}|${target}|${outcome}`;
    steps.push({
      order: steps.length + 1,
      eventId: event.id,
      eventIndex,
      actor,
      operation,
      target,
      outcome,
      error: event.error,
      durationUs: event.durationUs,
      signature,
      rawEvent: event,
    });
  });

  return steps;
}

function describeDivergence(
  left: NormalizedStep | null,
  right: NormalizedStep | null,
): string {
  if (left && right) {
    if (left.operation !== right.operation)
      return `Execution path split: Baseline ran ${left.operation} while Comparison ran ${right.operation}.`;
    if (left.target !== right.target)
      return `${left.operation} targeted different resources (${left.target || "none"} vs ${right.target || "none"}).`;
    if (left.error !== right.error)
      return `${left.operation}(${left.target}) ${right.error ? "failed in Comparison" : "failed in Baseline"} (${left.outcome} vs ${right.outcome}).`;
    return `${left.operation}(${left.target}) returned different results (${left.outcome} vs ${right.outcome}).`;
  }
  if (left && !right)
    return `Comparison ended earlier; Baseline continued with ${left.operation}(${left.target}).`;
  if (!left && right)
    return `Baseline ended earlier; Comparison continued with ${right.operation}(${right.target}).`;
  return "Runs diverged.";
}

export function compareRuns(
  baseline: CapturedRun,
  comparison: CapturedRun,
  storyOnly = true,
): TraceDiff {
  const leftSteps = normalizeTrace(baseline.events, storyOnly);
  const rightSteps = normalizeTrace(comparison.events, storyOnly);
  const maxLen = Math.max(leftSteps.length, rightSteps.length);

  let firstDivIndex = -1;
  for (let i = 0; i < maxLen; i++) {
    const l = leftSteps[i];
    const r = rightSteps[i];
    if (!l || !r || l.signature !== r.signature) {
      firstDivIndex = i;
      break;
    }
  }

  const identical = firstDivIndex === -1;
  const sharedPrefixLength = identical ? maxLen : firstDivIndex;
  const firstDivergence: DivergencePoint | null = identical
    ? null
    : {
        step: firstDivIndex + 1,
        reason: describeDivergence(
          leftSteps[firstDivIndex] ?? null,
          rightSteps[firstDivIndex] ?? null,
        ),
        left: leftSteps[firstDivIndex] ?? null,
        right: rightSteps[firstDivIndex] ?? null,
      };

  const windowStart = identical ? 0 : Math.max(0, firstDivIndex - 3);
  const windowEnd = identical
    ? Math.min(maxLen, 16)
    : Math.min(maxLen, firstDivIndex + 14);
  const alignedRows: AlignedRow[] = [];
  for (let i = windowStart; i < windowEnd; i++) {
    const l = leftSteps[i] ?? null;
    const r = rightSteps[i] ?? null;
    alignedRows.push({
      step: i + 1,
      left: l,
      right: r,
      diverged: !l || !r || l.signature !== r.signature,
      isFirstDivergence: i === firstDivIndex,
    });
  }

  const sumDuration = (events: Syscall[]) =>
    events.reduce((acc, ev) => acc + (ev.durationUs ?? 0), 0);

  return {
    identical,
    sharedPrefixLength,
    firstDivergence,
    alignedRows,
    summary: {
      leftTotal: baseline.events.length,
      rightTotal: comparison.events.length,
      leftStory: leftSteps.length,
      rightStory: rightSteps.length,
      leftErrors: baseline.events.filter((e) => e.error).length,
      rightErrors: comparison.events.filter((e) => e.error).length,
      leftDurationUs: sumDuration(baseline.events),
      rightDurationUs: sumDuration(comparison.events),
      leftExit: baseline.exitCode,
      rightExit: comparison.exitCode,
    },
  };
}
