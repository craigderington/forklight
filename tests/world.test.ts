import test from "node:test";
import assert from "node:assert/strict";
import { TraceParser } from "../server/trace.ts";
import { deriveWorld, isStoryEvent, matchesPick } from "../src/world/model.ts";
import { parseRecording, StoryReplay } from "../src/world/recording.ts";
import type { ReplayScheduler } from "../src/world/recording.ts";

function trace(lines: string[]) {
  const parser = new TraceParser();
  return lines.map((line) => parser.parse(line)!);
}
const cat = () =>
  trace([
    '4 execve("/usr/bin/cat", ["cat", "hello.txt"], 0x0) = 0',
    '4 openat(AT_FDCWD</work>, "/usr/lib/libc.so.6", O_RDONLY) = 3</usr/lib/libc.so.6>',
    '4 read(3</usr/lib/libc.so.6>, "ELF", 832) = 832',
    "4 close(3</usr/lib/libc.so.6>) = 0",
    '4 openat(AT_FDCWD</work>, "hello.txt", O_RDONLY) = 3</work/hello.txt>',
    '4 read(3</work/hello.txt>, "hello\\n", 6) = 6',
    '4 write(1</dev/pts/0>, "hello\\n", 6) = 6',
    '4 read(3</work/hello.txt>, "", 6) = 0',
    "4 +++ exited with 0 +++",
  ]);

test("command story folds loader work while retaining file, byte transfer and process evidence", () => {
  assert.deepEqual(
    cat()
      .filter(isStoryEvent)
      .map((event) => event.id),
    [1, 5, 6, 7, 8, 9],
  );
  assert.equal(cat().length, 9, "story projection does not remove raw events");
});

test("world projection follows real descriptors; EOF and failed reads move no bytes", () => {
  const events = cat();
  const read = deriveWorld(events.slice(0, 6));
  assert.equal(read.transfer!.bytes, 6);
  assert.equal(read.transfer!.preview, "hello\\n");
  assert.deepEqual(
    read.transfer!.route.map((endpoint) => endpoint.zone),
    ["files", "kernel", "process"],
  );
  assert.equal(read.transfer!.route[0].key, "/work/hello.txt");
  const write = deriveWorld(events.slice(0, 7));
  assert.deepEqual(
    write.transfer!.route.map((endpoint) => endpoint.zone),
    ["process", "kernel", "terminal"],
  );
  assert.equal(write.transfer!.bytes, 6);
  const eof = deriveWorld(events.slice(0, 8));
  assert.equal(eof.transfer!.bytes, 0);
  assert.equal(eof.transfer!.preview, "");
  const failure = deriveWorld(
    trace([
      '4 openat(AT_FDCWD</work>, "hello.txt", O_RDONLY) = -1 EACCES (Permission denied)',
    ]),
  );
  assert.equal(failure.transfer!.bytes, null);
  assert.equal(failure.transfer!.error, true);
  assert.match(failure.transfer!.detail, /no descriptor allocated/);
});

test("pipeline connections require shared observed pipe identities and do not become files", () => {
  const events = trace([
    "4 pipe2([3<pipe:[701]>, 4<pipe:[701]>], 0) = 0",
    '5 write(1<pipe:[701]>, "one\\n", 4) = 4',
    '6 read(0<pipe:[701]>, "one\\n", 128) = 4',
    '7 read(0<pipe:[702]>, "two\\n", 128) = 4',
  ]);
  const world = deriveWorld(events);
  assert.deepEqual(world.pipes[0], { id: "701", readers: [6], writers: [5] });
  assert.deepEqual(world.pipes[1], { id: "702", readers: [7], writers: [] });
  assert.deepEqual(world.files, []);
  assert.equal(
    world.processes.find((process) => process.pid === 6)!.fds.get(0),
    "pipe:[701]",
  );
  assert.deepEqual(world.transfer!.route[0], { zone: "pipe", key: "702" });
});

test("opening a recording validates event order and output and preserves the saved command as data", () => {
  const recording = {
    format: "walk-inside-strace-v1",
    command: "cat hello.txt",
    events: cat(),
    terminalBase64: [Buffer.from("hello\r\n").toString("base64")],
  };
  const loaded = parseRecording(recording);
  assert.deepEqual(loaded.events, recording.events);
  assert.equal(loaded.command, recording.command);
  assert.throws(
    () =>
      parseRecording({
        ...recording,
        events: [{ ...recording.events[0], id: 10 }],
      }),
    /invalid/,
  );
  assert.throws(
    () => parseRecording({ ...recording, terminalBase64: ["%%%"] }),
    /invalid/,
  );
  assert.throws(
    () => parseRecording({ ...recording, format: "execute-this" }),
    /supported/,
  );
});

test("story replay visits only retained story events and cancellation invalidates queued work", () => {
  const callbacks: (() => void)[] = [];
  const scheduler: ReplayScheduler = {
    set(callback) {
      callbacks.push(callback);
      return callback;
    },
    clear() {},
  };
  const player = new StoryReplay(scheduler);
  const visited: number[] = [];
  let done = false;
  player.play(
    cat(),
    (index) => visited.push(index),
    () => {
      done = true;
    },
  );
  while (callbacks.length) callbacks.shift()!();
  assert.deepEqual(visited, [0, 4, 5, 6, 7, 8]);
  assert.equal(done, true);
  assert.equal(player.playing, false);
  player.play(
    cat(),
    (index) => visited.push(index),
    () => {},
  );
  const pending = callbacks.shift()!;
  const count = visited.length;
  player.stop();
  pending();
  assert.equal(visited.length, count);
});

test("3D entity pick matching filters events by process, file, pipe, memory, and signals", () => {
  const events = trace([
    '4 10:00:00.000100 openat(AT_FDCWD</work>, "hello.txt", O_RDONLY) = 3</work/hello.txt> <0.000030>',
    '4 10:00:00.000200 read(3</work/hello.txt>, "hello\\n", 6) = 6 <0.000015>',
    '5 10:00:00.000300 write(1<pipe:[900]>, "ok\\n", 3) = 3 <0.000020>',
    "4 10:00:00.000400 mmap(NULL, 4096, PROT_READ|PROT_WRITE, MAP_PRIVATE|MAP_ANONYMOUS, -1, 0) = 0x7f1000 <0.000010>",
    "4 10:00:00.000500 --- SIGCHLD {si_signo=SIGCHLD} ---",
  ]);
  assert.equal(
    events.filter((e) => matchesPick(e, { kind: "file", path: "/work/hello.txt" })).length,
    2,
  );
  assert.equal(
    events.filter((e) => matchesPick(e, { kind: "pipe", id: "900" })).length,
    1,
  );
  assert.equal(
    events.filter((e) => matchesPick(e, { kind: "zone", zone: "memory" })).length,
    1,
  );
  const world = deriveWorld(events);
  assert.equal(world.memoryRegions.length, 1);
  assert.equal(world.activeMemoryBytes, 4096);
  assert.equal(world.transfer!.title, "Signal SIGCHLD");
  assert.deepEqual(
    world.transfer!.route.map((e) => e.zone),
    ["kernel", "process"],
  );
});
