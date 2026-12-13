import test from "node:test";
import assert from "node:assert/strict";
import { TraceParser } from "../server/trace.ts";
import {
  faultToStraceArgs,
  validateFault,
  validateWorkspaceFiles,
} from "../server/sandbox.ts";
import { compareRuns, countSyscallOccurrence } from "../src/world/diff.ts";
import type { CapturedRun } from "../src/world/diff.ts";
import {
  formatOctalMode,
  formatSymbolicMode,
  isValidWorkspaceName,
} from "../src/live/workspace.ts";
import { GUIDED_EXPERIMENTS } from "../src/live/experiments.ts";

function parseLines(lines: string[]) {
  const parser = new TraceParser();
  return lines.map((line) => parser.parse(line)!).filter(Boolean);
}

test("compareRuns normalizes ephemeral PIDs, pipe IDs, and hex addresses to detect no divergence", () => {
  const runA: CapturedRun = {
    label: "Baseline",
    command: "cat hello.txt",
    exitCode: 0,
    terminalBase64: [],
    events: parseLines([
      '10 10:00:00.000100 execve("/usr/bin/cat", ["cat", "hello.txt"], 0x7fff1111) = 0 <0.000200>',
      '10 10:00:00.000300 openat(AT_FDCWD</work>, "hello.txt", O_RDONLY) = 3</work/hello.txt> <0.000040>',
      '10 10:00:00.000400 read(3</work/hello.txt>, "hello\\n", 6) = 6 <0.000020>',
      '10 10:00:00.000500 write(1</dev/pts/1>, "hello\\n", 6) = 6 <0.000030>',
      "10 10:00:00.000600 +++ exited with 0 +++",
    ]),
  };
  const runB: CapturedRun = {
    label: "Comparison",
    command: "cat hello.txt",
    exitCode: 0,
    terminalBase64: [],
    events: parseLines([
      '99 10:01:00.000100 execve("/usr/bin/cat", ["cat", "hello.txt"], 0x7fff9999) = 0 <0.000210>',
      '99 10:01:00.000300 openat(AT_FDCWD</work>, "hello.txt", O_RDONLY) = 3</work/hello.txt> <0.000035>',
      '99 10:01:00.000400 read(3</work/hello.txt>, "hello\\n", 6) = 6 <0.000022>',
      '99 10:01:00.000500 write(1</dev/pts/4>, "hello\\n", 6) = 6 <0.000033>',
      "99 10:01:00.000600 +++ exited with 0 +++",
    ]),
  };
  const diff = compareRuns(runA, runB, true);
  assert.equal(diff.identical, true);
  assert.equal(diff.firstDivergence, null);
  assert.equal(diff.sharedPrefixLength, 5);
});

test("compareRuns pins the exact first divergence when openat fails with EACCES", () => {
  const runA: CapturedRun = {
    label: "Baseline",
    command: "cat hello.txt",
    exitCode: 0,
    terminalBase64: [],
    events: parseLines([
      '10 execve("/usr/bin/cat", ["cat", "hello.txt"], 0x0) = 0 <0.000200>',
      '10 openat(AT_FDCWD</work>, "hello.txt", O_RDONLY) = 3</work/hello.txt> <0.000040>',
      '10 read(3</work/hello.txt>, "hello\\n", 6) = 6 <0.000020>',
      '10 write(1</dev/pts/0>, "hello\\n", 6) = 6 <0.000025>',
      "10 +++ exited with 0 +++",
    ]),
  };
  const runB: CapturedRun = {
    label: "Comparison",
    command: "cat hello.txt",
    exitCode: 1,
    terminalBase64: [],
    events: parseLines([
      '22 execve("/usr/bin/cat", ["cat", "hello.txt"], 0x0) = 0 <0.000200>',
      '22 openat(AT_FDCWD</work>, "hello.txt", O_RDONLY) = -1 EACCES (Permission denied) <0.000018>',
      '22 write(2</dev/pts/0>, "cat: hello.txt: Permission denied\\n", 34) = 34 <0.000025>',
      "22 +++ exited with 1 +++",
    ]),
  };
  const diff = compareRuns(runA, runB, true);
  assert.equal(diff.identical, false);
  assert.equal(diff.sharedPrefixLength, 1);
  assert.equal(diff.firstDivergence!.step, 2);
  assert.equal(diff.firstDivergence!.left!.operation, "openat");
  assert.equal(diff.firstDivergence!.right!.error, true);
  assert.match(diff.firstDivergence!.reason, /failed in Comparison/);
  assert.equal(
    countSyscallOccurrence(runA.events, 1),
    1,
    "computes 1-based syscall occurrence for strace when=N",
  );
});

test("fault injection and workspace validation enforce strict allowlists and path safety", () => {
  assert.deepEqual(
    faultToStraceArgs(
      validateFault({ syscall: "openat", error: "EACCES", when: 4 }),
    ),
    ["-e", "inject=openat:error=EACCES:when=4"],
  );
  assert.deepEqual(
    faultToStraceArgs(validateFault({ syscall: "read", delayMs: 120 })),
    ["-e", "inject=read:delay_enter=120000"],
  );
  assert.equal(validateFault({ syscall: "execve", error: "EACCES" }), null);
  assert.equal(validateFault({ syscall: "openat", error: "BADERR" as never }), null);
  assert.equal(validateFault({ syscall: "openat", delayMs: 9999 }), null);

  assert.ok(
    validateWorkspaceFiles([
      { name: "hello.txt", content: "hi\n", mode: 0o244 },
    ]),
  );
  assert.equal(
    validateWorkspaceFiles([{ name: "../escape", content: "x", mode: 0o644 }]),
    null,
  );
  assert.equal(
    validateWorkspaceFiles([{ name: "sub/file.txt", content: "x", mode: 0o644 }]),
    null,
  );
});

test("workspace formatting and guided experiment predicates work as expected", () => {
  assert.equal(formatOctalMode(0o644), "0644");
  assert.equal(formatOctalMode(0o244), "0244");
  assert.equal(formatSymbolicMode(0o755), "rwxr-xr-x");
  assert.equal(formatSymbolicMode(0o244), "-w-r--r--");
  assert.equal(isValidWorkspaceName("hello.txt"), true);
  assert.equal(isValidWorkspaceName("../bad"), false);
  assert.equal(isValidWorkspaceName("dir/file"), false);

  const eaccesExp = GUIDED_EXPERIMENTS.find((e) => e.id === "real-eacces")!;
  const events = parseLines([
    '10 openat(AT_FDCWD</work>, "hello.txt", O_RDONLY) = -1 EACCES (Permission denied) <0.000020>',
  ]);
  assert.equal(eaccesExp.checks[0].passed(events, 1), true);
  assert.equal(eaccesExp.checks[1].passed(events, 1), true);
});
