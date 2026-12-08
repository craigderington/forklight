import test from "node:test";
import assert from "node:assert/strict";
import { copy, fixture, step } from "../src/machine/runtime.ts";
import {
  advance,
  advanceRun,
  finished,
  forkHere,
  freshSession,
  revokeRead,
  start,
} from "../src/session/session.ts";
import type { Session } from "../src/session/session.ts";

function complete(initial: Session): Session {
  let session = initial;
  for (let i = 0; i < 30 && !finished(session); i++) session = advance(session);
  assert.ok(finished(session));
  return session;
}
function freezeDeep(value: unknown) {
  if (value && typeof value === "object") {
    Object.freeze(value);
    Object.values(value).forEach(freezeDeep);
  }
}

test("breakpoint precedes open and the fork is isolated from the original and checkpoint", () => {
  const checkpoint = start(freshSession(), "  cat hello.txt \n");
  const saved = copy(checkpoint);
  freezeDeep(checkpoint);
  assert.equal(checkpoint.original.state.pc, "open");
  assert.equal(checkpoint.original.state.shell, "waiting");
  assert.deepEqual(Object.keys(checkpoint.original.state.descriptors), [
    "0",
    "1",
    "2",
  ]);
  assert.equal(checkpoint.original.state.stdout, "");
  assert.equal(checkpoint.original.state.stderr, "");
  const branched = forkHere(checkpoint);
  assert.deepEqual(branched.fork, checkpoint.original);
  assert.notEqual(branched.fork, checkpoint.original);
  const edited = revokeRead(branched);
  assert.equal(edited.fork!.state.file.mode, 0o244);
  assert.equal(edited.original.state.file.mode, 0o644);
  assert.deepEqual(checkpoint, saved);
  assert.deepEqual(edited.fork!.trace, checkpoint.original.trace);
});

test("same rules produce success and EACCES; the first execution difference stays pinned at open", () => {
  let session = revokeRead(forkHere(start(freshSession(), "cat hello.txt")));
  session = advance(session);
  assert.equal(session.divergence?.original.operation, "open");
  assert.equal(session.divergence?.original.result, "fd 3");
  assert.equal(session.divergence?.fork.result, "-1 · EACCES");
  assert.deepEqual(session.original.state.descriptors[3], {
    target: "hello.txt",
    offset: 0,
  });
  assert.equal(session.fork!.state.descriptors[3], undefined);
  const pinned = copy(session.divergence);
  const done = complete(session);
  assert.deepEqual(done.divergence, pinned);
  assert.equal(done.original.state.stdout, "hello\n");
  assert.equal(done.original.state.stderr, "");
  assert.equal(done.original.state.process.exitCode, 0);
  assert.equal(done.fork!.state.stdout, "");
  assert.equal(done.fork!.state.stderr, "cat: hello.txt: Permission denied\n");
  assert.equal(done.fork!.state.process.exitCode, 1);
  assert.equal(
    done.fork!.trace.some((entry) => entry.event.operation === "read"),
    false,
  );
  assert.deepEqual(
    done.original.trace
      .filter((entry) => entry.event.operation === "read")
      .map((entry) => entry.event.values.bytes),
    [6, 0],
  );
  assert.equal(done.fork!.state.descriptors[3], undefined);
});

test("unedited control experiment produces identical events, state and no divergence", () => {
  const done = complete(forkHere(start(freshSession(), "cat hello.txt")));
  assert.deepEqual(done.original, done.fork);
  assert.equal(done.divergence, null);
});

test("read uses the descriptor and offset even after path permissions change", () => {
  const dispatched = step(fixture())!.state;
  const opened = step(dispatched)!.state;
  opened.file.mode = 0;
  const read = step(opened)!;
  assert.equal(read.event.values.bytes, 6);
  assert.equal(read.state.descriptors[3].offset, 6);
  assert.equal(opened.descriptors[3].offset, 0);
  const written = step(read.state)!;
  assert.equal(written.state.stdout, "hello\n");
  const eof = step(written.state)!;
  assert.equal(eof.event.values.bytes, 0);
});

test("shorter completed branch stays unchanged while original advances", () => {
  let session = revokeRead(forkHere(start(freshSession(), "cat hello.txt")));
  while (session.fork!.state.pc !== "done") session = advance(session);
  const branch = session.fork;
  assert.notEqual(session.original.state.pc, "done");
  session = advance(session);
  assert.equal(session.fork, branch);
  assert.equal(advanceRun(branch!), branch);
});

test("input validation, single-run continuation and anchored intervention", () => {
  const initial = freshSession();
  assert.equal(start(initial, "ls"), initial);
  assert.equal(advance(initial), initial);
  assert.equal(forkHere(initial), initial);
  const control = advance(forkHere(start(initial, "cat hello.txt")));
  assert.equal(revokeRead(control), control);
  assert.equal(
    complete(start(initial, "cat hello.txt")).original.state.process.exitCode,
    0,
  );
});
