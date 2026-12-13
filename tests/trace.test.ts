import test from "node:test";
import assert from "node:assert/strict";
import { TraceParser } from "../server/trace.ts";
import { inspect } from "../src/live/inspect.ts";

test("trace parser joins interleaved unfinished calls by PID and preserves observed results", () => {
  const parser = new TraceParser();
  assert.equal(
    parser.parse("12 read(3</work/hello.txt>,  <unfinished ...>"),
    null,
  );
  const error = parser.parse(
    '13 openat(AT_FDCWD, "absent", O_RDONLY) = -1 ENOENT (No such file or directory)',
  )!;
  assert.equal(error.error, true);
  assert.equal(error.category, "files");
  const read = parser.parse('12 <... read resumed>"hello\\n", 6) = 6')!;
  assert.equal(read.args, '3</work/hello.txt>,  "hello\\n", 6');
  assert.equal(read.result, "6");
  assert.equal(read.pid, 12);
  assert.equal(read.id, 2);
  const sig = parser.parse("12 11:22:14.123456 --- SIGCHLD {si_signo=SIGCHLD, si_code=CLD_EXITED} ---")!;
  assert.equal(sig.category, "signal");
  assert.equal(sig.name, "SIGCHLD");
  assert.equal(sig.error, false);
  assert.equal(sig.timestamp, "11:22:14.123456");
  assert.equal(parser.parse("strace: diagnostic"), null);
});

test("trace parser captures strace -tt -T timestamps, durations, and fatal signals", () => {
  const parser = new TraceParser();
  const timed = parser.parse(
    '7 10:00:01.000250 read(3</work/hello.txt>, "hello\\n", 6) = 6 <0.000142>',
  )!;
  assert.equal(timed.timestamp, "10:00:01.000250");
  assert.equal(timed.durationUs, 142);
  assert.equal(timed.result, "6");
  const term = parser.parse(
    "7 10:00:01.001000 --- SIGTERM {si_signo=SIGTERM} ---",
  )!;
  assert.equal(term.category, "signal");
  assert.equal(term.error, true);
  assert.equal(term.signal?.name, "SIGTERM");
});

test("observed process tree follows exec, child inheritance, opens, closes, memory regions, and timing", () => {
  const parser = new TraceParser();
  const lines = [
    '4 10:00:00.000010 execve("/bin/bash", ["bash"], 0x0) = 0 <0.000500>',
    '4 10:00:00.000600 openat(AT_FDCWD, "hello.txt", O_RDONLY) = 3</work/hello.txt> <0.000040>',
    '4 10:00:00.000700 mmap(NULL, 8192, PROT_READ|PROT_EXEC, MAP_PRIVATE, 3</usr/lib/libc.so.6>, 0) = 0x7f0000001000 <0.000080>',
    "4 10:00:00.000800 mprotect(0x7f0000001000, 8192, PROT_READ) = 0 <0.000020>",
    "4 10:00:00.000850 brk(NULL) = 0x550000001000 <0.000010>",
    "4 10:00:00.000900 brk(0x550000005000) = 0x550000005000 <0.000030>",
    "4 10:00:00.001000 clone(child_stack=NULL, flags=SIGCHLD) = 5 <0.000120>",
    '5 10:00:00.001200 execve("/usr/bin/cat", ["cat", "hello.txt"], 0x0) = 0 <0.000300>',
    "5 10:00:00.001600 close(3</work/hello.txt>) = 0 <0.000015>",
    "4 10:00:00.001700 munmap(0x7f0000001000, 8192) = 0 <0.000025>",
    "5 10:00:00.001800 +++ exited with 0 +++",
  ];
  const observed = inspect(lines.map((line) => parser.parse(line)!));
  const parent = observed.processes.find((process) => process.pid === 4)!;
  const child = observed.processes.find((process) => process.pid === 5)!;
  assert.equal(parent.name, "bash");
  assert.equal(parent.fds.get(3), "/work/hello.txt");
  assert.equal(parent.fdOrigins.get(3), "opened");
  assert.equal(child.name, "cat");
  assert.equal(child.parent, 4);
  assert.equal(child.fds.has(3), false);
  assert.equal(child.state, "exited with 0");
  assert.equal(observed.memoryRegions.length, 2);
  assert.equal(observed.memoryRegions[0].active, false);
  assert.equal(observed.memoryRegions[0].prot, "PROT_READ");
  assert.equal(observed.memoryRegions[1].kind, "brk");
  assert.equal(observed.memoryRegions[1].size, 16384);
  assert.equal(observed.activeMemoryBytes, 16384);
  assert.equal(observed.timing.timedCount, 10);
  assert.equal(observed.timing.hotspots[0].name, "execve");
  assert.equal(observed.timing.hotspots[0].durationUs, 500);
});
