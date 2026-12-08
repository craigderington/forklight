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
  assert.equal(parser.parse("12 --- SIGCHLD {si_signo=SIGCHLD} ---"), null);
  assert.equal(parser.parse("strace: diagnostic"), null);
});

test("observed process tree follows exec, child inheritance, opens, closes and exit status", () => {
  const parser = new TraceParser();
  const lines = [
    '4 execve("/bin/bash", ["bash"], 0x0) = 0',
    '4 openat(AT_FDCWD, "hello.txt", O_RDONLY) = 3</work/hello.txt>',
    "4 clone(child_stack=NULL, flags=SIGCHLD) = 5",
    '5 execve("/usr/bin/cat", ["cat", "hello.txt"], 0x0) = 0',
    "5 close(3</work/hello.txt>) = 0",
    "5 +++ exited with 0 +++",
  ];
  const observed = inspect(lines.map((line) => parser.parse(line)!));
  const parent = observed.processes.find((process) => process.pid === 4)!;
  const child = observed.processes.find((process) => process.pid === 5)!;
  assert.equal(parent.name, "bash");
  assert.equal(parent.fds.get(3), "/work/hello.txt");
  assert.equal(child.name, "cat");
  assert.equal(child.parent, 4);
  assert.equal(child.fds.has(3), false);
  assert.equal(child.state, "exited with 0");
});
