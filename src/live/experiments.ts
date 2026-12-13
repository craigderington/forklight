import type { FaultInjection, Syscall, WorkspaceFile } from "./types.ts";

export interface ExperimentCheck {
  label: string;
  passed(events: Syscall[], exitCode: number | null): boolean;
}

export interface GuidedExperiment {
  id: string;
  title: string;
  tag: string;
  summary: string;
  command: string;
  files: WorkspaceFile[];
  fault?: FaultInjection | null;
  counterfactual?: {
    buttonLabel: string;
    description: string;
    command: string;
    files: WorkspaceFile[];
    fault?: FaultInjection | null;
  };
  checks: ExperimentCheck[];
}

export const DEFAULT_FILES: WorkspaceFile[] = [
  { name: "hello.txt", content: "hello\n", mode: 0o644 },
  { name: "numbers.txt", content: "one\ntwo\nthree\n", mode: 0o644 },
];

export const GUIDED_EXPERIMENTS: GuidedExperiment[] = [
  {
    id: "real-eacces",
    title: "Permission Denied in Real Linux",
    tag: "Counterfactual · chmod",
    summary:
      "Run cat hello.txt with mode 0644, then revoke owner-read (0244) in /work and compare both real kernel traces to pin EACCES.",
    command: "cat hello.txt",
    files: [
      { name: "hello.txt", content: "hello\n", mode: 0o644 },
      { name: "numbers.txt", content: "one\ntwo\nthree\n", mode: 0o644 },
    ],
    counterfactual: {
      buttonLabel: "Step 2: Revoke owner read (0244) & diff ⇄",
      description:
        "Pins your 0644 run as Baseline, sets hello.txt to 0244 in /work, and reruns cat hello.txt.",
      command: "cat hello.txt",
      files: [
        { name: "hello.txt", content: "hello\n", mode: 0o244 },
        { name: "numbers.txt", content: "one\ntwo\nthree\n", mode: 0o644 },
      ],
    },
    checks: [
      {
        label: "Observed openat() on hello.txt",
        passed: (events) =>
          events.some(
            (e) => /^open/.test(e.name) && e.args.includes("hello.txt"),
          ),
      },
      {
        label: "Observed read or EACCES decision",
        passed: (events) =>
          events.some(
            (e) =>
              (/^read/.test(e.name) && e.args.includes("hello.txt")) ||
              (/^open/.test(e.name) && e.result.includes("EACCES")),
          ),
      },
    ],
  },
  {
    id: "pipeline-anatomy",
    title: "Pipeline & Shared Pipe Anatomy",
    tag: "3D Pipes · Processes",
    summary:
      "Watch Bash create pipes, fork three child processes, wire descriptors with dup2(), and stream bytes through shared pipe IDs in 3D.",
    command: "cat numbers.txt | sort | wc -l",
    files: DEFAULT_FILES,
    checks: [
      {
        label: "Created shared pipe descriptors (pipe2)",
        passed: (events) => events.some((e) => /^pipe/.test(e.name)),
      },
      {
        label: "Spawned 3+ processes in pipeline",
        passed: (events) => new Set(events.map((e) => e.pid)).size >= 3,
      },
      {
        label: "Wrote final line count to terminal",
        passed: (events, code) =>
          code === 0 &&
          events.some(
            (e) =>
              /^write/.test(e.name) &&
              e.args.includes("3\\n") &&
              !e.error,
          ),
      },
    ],
  },
  {
    id: "memory-mapping",
    title: "Virtual Memory & Library Loading",
    tag: "mmap · Timing",
    summary:
      "Launch Python and inspect real mmap/mprotect/brk address-space regions in the Virtual Memory panel, 3D DIMM rack, and timing hotspots.",
    command: "python3 -c 'print(sum(range(100)))'",
    files: DEFAULT_FILES,
    checks: [
      {
        label: "Observed mmap() virtual memory regions",
        passed: (events) =>
          events.filter((e) => e.name === "mmap" && !e.error).length >= 3,
      },
      {
        label: "Captured kernel syscall durations (-T)",
        passed: (events) => events.some((e) => e.durationUs !== undefined),
      },
    ],
  },
  {
    id: "fault-latency",
    title: "Fault Injection: Slow Disk Read",
    tag: "strace inject · Latency",
    summary:
      "Run cat numbers.txt normally, then inject +120 ms kernel delay on read() to watch timing hotspots and total latency shift in real time.",
    command: "cat numbers.txt",
    files: DEFAULT_FILES,
    counterfactual: {
      buttonLabel: "Step 2: Inject +120ms read delay & diff ⇄",
      description:
        "Pins the fast run as Baseline and injects 120ms latency on read() via strace -e inject.",
      command: "cat numbers.txt",
      files: DEFAULT_FILES,
      fault: { syscall: "read", delayMs: 120, when: 1 },
    },
    checks: [
      {
        label: "Recorded timed read() calls",
        passed: (events) =>
          events.some((e) => e.name === "read" && e.durationUs !== undefined),
      },
      {
        label: "Observed injected latency (> 50 ms)",
        passed: (events) =>
          events.some(
            (e) => e.name === "read" && (e.durationUs ?? 0) >= 50_000,
          ),
      },
    ],
  },
  {
    id: "signals-lifecycle",
    title: "Signals & Process Termination",
    tag: "Signals · kill",
    summary:
      "Run an executable script in /work that spawns a child process, sends SIGTERM, and reaps it — showing real signal deliveries in 3D.",
    command: "./signal_demo.sh",
    files: [
      ...DEFAULT_FILES,
      {
        name: "signal_demo.sh",
        mode: 0o755,
        content:
          "#!/bin/bash\nsleep 5 &\nchild=$!\nprintf 'spawned %s\\n' \"$child\"\nkill -TERM \"$child\"\nwait \"$child\" 2>/dev/null\nprintf 'reaped child\\n'\n",
      },
    ],
    checks: [
      {
        label: "Executed /work/signal_demo.sh (mode 0755)",
        passed: (events) =>
          events.some(
            (e) => e.name === "execve" && e.args.includes("signal_demo.sh"),
          ),
      },
      {
        label: "Captured kernel signal delivery (SIGTERM / SIGCHLD)",
        passed: (events) => events.some((e) => !!e.signal),
      },
    ],
  },
];

export function cloneFiles(files: WorkspaceFile[]): WorkspaceFile[] {
  return files.map((file) => ({ ...file }));
}
