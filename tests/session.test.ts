import test from "node:test";
import assert from "node:assert/strict";
import {
  Playback,
  advance,
  finished,
  forkHere,
  freshSession,
  revokeRead,
  start,
} from "../src/session/session.ts";
import type { Scheduler } from "../src/session/session.ts";

function fakeScheduler() {
  const callbacks: (() => void)[] = [];
  const scheduler: Scheduler = {
    set(callback) {
      callbacks.push(callback);
      return callback;
    },
    clear() {
      /* Deliberately keep queued work to test invalidation. */
    },
  };
  return { callbacks, scheduler };
}

test("autoplay and manual paired stepping reach exactly the same state and trace", () => {
  const initial = revokeRead(forkHere(start(freshSession(), "cat hello.txt")));
  let manual = initial;
  while (!finished(manual)) manual = advance(manual);
  let current = initial;
  const { callbacks, scheduler } = fakeScheduler();
  const player = new Playback(
    () => current,
    (next) => {
      current = next;
    },
    scheduler,
  );
  player.play();
  for (let i = 0; i < 30 && callbacks.length; i++) callbacks.shift()!();
  assert.equal(player.playing, false);
  assert.deepEqual(current, manual);
});

test("reset during playback prevents queued steps leaking into a fresh session", () => {
  let current = start(freshSession(), "cat hello.txt");
  const { callbacks, scheduler } = fakeScheduler();
  const player = new Playback(
    () => current,
    (next) => {
      current = next;
    },
    scheduler,
  );
  player.play();
  const queued = callbacks.shift()!;
  player.stop();
  current = freshSession();
  queued();
  assert.deepEqual(current, freshSession());
  assert.equal(player.playing, false);
});

test("pause and resume invalidates old callbacks without an extra execution event", () => {
  let current = start(freshSession(), "cat hello.txt");
  const { callbacks, scheduler } = fakeScheduler();
  const player = new Playback(
    () => current,
    (next) => {
      current = next;
    },
    scheduler,
  );
  player.play();
  const old = callbacks.shift()!;
  player.stop();
  player.play();
  old();
  assert.equal(current.original.trace.length, 1);
  callbacks.shift()!();
  assert.equal(current.original.trace.length, 2);
  player.stop();
});
