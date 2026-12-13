import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { get } from "node:http";
import { WebSocket } from "ws";
import { createAppServer } from "../server/index.ts";
import { availability, runSandbox } from "../server/sandbox.ts";
import { deriveWorld } from "../src/world/model.ts";
import type {
  FaultInjection,
  ServerMessage,
  Syscall,
  WorkspaceFile,
} from "../src/live/types.ts";

const ready = availability() === "";
function execute(
  command: string,
  input?: string,
  stopWhenReady = false,
  options: { fault?: FaultInjection | null; files?: WorkspaceFile[] | null } = {},
) {
  return new Promise<{
    output: string;
    events: Syscall[];
    code: number;
    reason: string;
    workspace?: WorkspaceFile[];
  }>((resolve, reject) => {
    let output = "";
    const events: Syscall[] = [];
    let sent = false;
    const timer = setTimeout(() => {
      run.stop();
      reject(new Error("Test command timed out."));
    }, 10000);
    const run = runSandbox(
      command,
      80,
      24,
      (message) => {
        if (message.type === "terminal") {
          output += Buffer.from(message.data, "base64").toString();
          if (input && output.includes("INPUT:") && !sent) {
            sent = true;
            run.resize(100, 31);
            run.input(Buffer.from(input).toString("base64"));
          }
          if (stopWhenReady && output.includes("READY")) run.stop();
        }
        if (message.type === "events") events.push(...message.events);
        if (message.type === "exit") {
          clearTimeout(timer);
          resolve({
            output,
            events,
            code: message.code,
            reason: message.reason,
            workspace: message.workspace,
          });
        }
      },
      () => {},
      options,
    );
  });
}

test(
  "real pipelines, redirects, Python and missing commands execute with real traces",
  { skip: !ready, timeout: 15000 },
  async () => {
    const pipeline = await execute(
      "printf 'a\\nb\\nc\\n' > input.txt; cat input.txt | wc -l; python3 -c 'print(2+3)'",
    );
    assert.equal(pipeline.code, 0);
    assert.match(pipeline.output, /3\r?\n5\r?\n/);
    assert.ok(
      pipeline.events.some(
        (event) => event.name === "openat" && event.args.includes("input.txt"),
      ),
    );
    assert.ok(pipeline.events.some((event) => /^clone|fork/.test(event.name)));
    assert.ok(
      pipeline.events.some(
        (event) => event.name === "execve" && event.args.includes("python3"),
      ),
    );
    const world = deriveWorld(pipeline.events);
    assert.ok(
      world.pipes.some((pipe) => pipe.writers.length && pipe.readers.length),
      "the real pipeline produces a shared observed pipe",
    );
    const readIndex = pipeline.events.findIndex(
      (event) =>
        event.name === "read" &&
        event.args.includes("/work/input.txt") &&
        event.result === "6",
    );
    assert.ok(readIndex >= 0);
    const readWorld = deriveWorld(pipeline.events.slice(0, readIndex + 1));
    assert.equal(readWorld.transfer!.bytes, 6);
    assert.deepEqual(
      readWorld.transfer!.route.map((endpoint) => endpoint.zone),
      ["files", "kernel", "process"],
    );
    const missing = await execute("walk_inside_nonexistent_command");
    assert.equal(missing.code, 127);
    assert.match(missing.output, /command not found/);
  },
);

test(
  "PTY supports stdin and resize; stopping a run terminates descendants",
  { skip: !ready, timeout: 15000 },
  async () => {
    const interactive = await execute(
      "printf 'INPUT:'; read -r answer; printf 'got:%s\\n' \"$answer\"; test -t 0; stty size",
      "works\n",
    );
    assert.equal(interactive.code, 0);
    assert.match(interactive.output, /got:works/);
    assert.match(interactive.output, /31 100/);
    const stopped = await execute(
      "printf READY; sleep 30 & wait",
      undefined,
      true,
    );
    assert.equal(stopped.reason, "Stopped by you.");
    assert.notEqual(stopped.code, 0);
  },
);

test(
  "sandbox cannot access home, host environment or host network; runs are fresh",
  { skip: !ready, timeout: 15000 },
  async () => {
    const isolated = await execute(
      'set -e; test ! -e /home/cd; test -z "$AWS_ACCESS_KEY_ID"; test -z "$SSH_AUTH_SOCK"; test ! -e /var/run/docker.sock; test -z "$(ls -A /sys 2>/dev/null)"; printf isolated; printf secret > transient.txt; python3 -c \'import socket; s=socket.socket(); s.settimeout(.1); print(s.connect_ex(("127.0.0.1",3400)))\'',
    );
    assert.equal(isolated.code, 0);
    assert.match(isolated.output, /isolated111/);
    const fresh = await execute("test ! -e transient.txt && cat hello.txt");
    assert.equal(fresh.code, 0);
    assert.equal(fresh.output, "hello\r\n");
  },
);

test(
  "custom workspace modes, syscall timing, signals, and strace fault injection work end to end",
  { skip: !ready, timeout: 15000 },
  async () => {
    const denied = await execute("cat hello.txt", undefined, false, {
      files: [{ name: "hello.txt", content: "secret\n", mode: 0o244 }],
    });
    assert.equal(denied.code, 1);
    assert.match(denied.output, /Permission denied/);
    assert.ok(
      denied.events.some(
        (e) =>
          /^open/.test(e.name) &&
          e.args.includes("hello.txt") &&
          e.result.includes("EACCES"),
      ),
      "0244 file triggers real kernel EACCES",
    );
    assert.ok(
      denied.events.some((e) => e.durationUs !== undefined && e.timestamp),
      "strace -tt -T captures timestamps and microsecond durations",
    );
    assert.ok(
      denied.workspace?.some((f) => f.name === "hello.txt" && f.mode === 0o244),
      "workspace readback preserves file metadata even when owner-read is cleared",
    );

    const delayed = await execute("cat hello.txt", undefined, false, {
      fault: { syscall: "read", delayMs: 80, when: 1 },
    });
    assert.equal(delayed.code, 0);
    assert.ok(
      delayed.events.some(
        (e) => e.name === "read" && (e.durationUs ?? 0) >= 60_000,
      ),
      "strace fault injection applies real delay_enter latency",
    );
  },
);

test(
  "local HTTP and WebSocket endpoints reject foreign origins and incorrect tokens",
  { timeout: 15000 },
  async () => {
    const app = await createAppServer();
    app.server.listen(0, "127.0.0.1");
    await once(app.server, "listening");
    const port = (app.server.address() as { port: number }).port;
    const origin = `http://127.0.0.1:${port}`;
    try {
      assert.equal(
        (
          await fetch(`${origin}/api/session`, {
            headers: { Origin: "https://foreign.example" },
          })
        ).status,
        403,
      );
      assert.equal(
        (
          await fetch(`${origin}/api/session`, {
            headers: { "Sec-Fetch-Site": "cross-site" },
          })
        ).status,
        403,
      );
      const invalidHost = await new Promise<number | undefined>(
        (resolve, reject) => {
          get(
            `${origin}/api/session`,
            { headers: { Host: `foreign.example:${port}` } },
            (response) => {
              response.resume();
              resolve(response.statusCode);
            },
          ).on("error", reject);
        },
      );
      assert.equal(invalidHost, 403);
      const config = await (await fetch(`${origin}/api/session`)).json();
      for (const [token, suppliedOrigin] of [
        ["bad", origin],
        [config.token, "https://foreign.example"],
      ]) {
        const client = new WebSocket(
          `${origin.replace("http", "ws")}/api/terminal?token=${token}`,
          { origin: suppliedOrigin },
        );
        client.on("error", () => {});
        const [, response] = await once(client, "unexpected-response");
        // ws emits (request, response); close the rejected client explicitly.
        assert.equal(response.statusCode, 403);
        response.destroy();
        client.terminate();
      }
      if (ready) {
        const client = new WebSocket(
          `${origin.replace("http", "ws")}/api/terminal?token=${config.token}`,
          { origin },
        );
        const results: ServerMessage[] = [];
        await new Promise<void>((resolve, reject) => {
          client.on("error", reject);
          client.on("message", (data) => {
            const message = JSON.parse(data.toString()) as ServerMessage;
            results.push(message);
            if (message.type === "ready")
              client.send(
                JSON.stringify({ type: "run", command: "printf websocket-ok" }),
              );
            if (message.type === "exit") resolve();
          });
        });
        assert.ok(
          results.some(
            (message) => message.type === "events" && message.events.length,
          ),
        );
        assert.equal(
          results.find((message) => message.type === "exit")?.code,
          0,
        );
        client.close();
      }
    } finally {
      await app.close();
    }
  },
);
