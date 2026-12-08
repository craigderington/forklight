import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import assert from "node:assert/strict";

const session = execFileSync(
  "agent-browser",
  [
    "session",
    "id",
    "--scope",
    "worktree",
    "--prefix",
    "walk-inside-world-smoke",
  ],
  { encoding: "utf8" },
).trim();
const baseUrl = process.env.BASE_URL || "http://127.0.0.1:3400/";
function browser(...args) {
  const result = JSON.parse(
    execFileSync("agent-browser", ["--session", session, "--json", ...args], {
      encoding: "utf8",
      timeout: 35000,
    }),
  );
  assert.equal(result.success, true, JSON.stringify(result.error));
  return result.data;
}
const evaluate = (expression) => browser("eval", expression).result;
const wait = (expression) => browser("wait", "--fn", expression);
const check = (expression, message) => {
  wait(expression);
  assert.equal(evaluate(expression), true, message);
};
const click = (id) => browser("click", `#${id}`);
mkdirSync(".browser-artifacts", { recursive: true });
try {
  browser("open", baseUrl);
  browser("set", "viewport", "1440", "1050");
  wait(
    'document.querySelector("#world-stage").dataset.renderer === "webgl" && !document.querySelector("#live-run").disabled',
  );
  click("live-run");
  browser("wait", "--text", "Exited 0");
  check(
    'Number(document.querySelector("#computer-world").dataset.storyEvents) < Number(document.querySelector("#live-scrub").max)',
    "routine setup calls are grouped",
  );
  const readId = evaluate(
    'Array.from(document.querySelectorAll(".syscall-row")).find(row => row.querySelector("strong").textContent === "read" && row.lastElementChild.textContent === "6").dataset.event',
  );
  browser("click", `button[data-event="${readId}"]`);
  check(
    'document.querySelector("#world-caption").dataset.route === "files→kernel→process" && document.querySelector("#world-caption").dataset.bytes === "6"',
    "actual six-byte read drives the 3D transfer",
  );
  check(
    'document.querySelector("#world-caption").textContent.includes("hello")',
    "observed byte preview appears",
  );
  browser("scrollintoview", "#world-stage");
  browser("screenshot", "--full", ".browser-artifacts/world-read.png");
  click("world-walk");
  check(
    'document.querySelector("#world-stage").dataset.camera === "walk"',
    "walk mode enters the computer",
  );
  const before = evaluate(
    'document.querySelector("#world-stage").dataset.position',
  );
  browser("focus", "#world-stage canvas");
  browser("press", "w");
  check(
    `document.querySelector('#world-stage').dataset.position !== ${JSON.stringify(before)}`,
    "keyboard motion changes the camera",
  );
  browser("screenshot", ".browser-artifacts/world-inside.png");
  browser("press", "Escape");
  check(
    'document.querySelector("#world-stage").dataset.camera === "overview"',
    "Escape returns to overview",
  );
  const pid = evaluate(
    'document.querySelector("#world-process option:nth-child(2)").value',
  );
  browser("select", "#world-process", pid);
  check(
    `document.querySelector('#world-stage').dataset.camera === ${JSON.stringify("pid-" + pid)}`,
    "camera follows the observed PID",
  );
  browser("select", "#world-speed", "250");
  click("world-replay");
  wait(
    'document.querySelector("#computer-world").dataset.replaying === "false"',
  );
  check(
    'document.querySelector("#world-caption").dataset.event === "process_exit"',
    "story replay reaches the real final observation",
  );
  click("world-replay");
  click("world-pause");
  const paused = evaluate(
    'document.querySelector("#world-stage").dataset.eventId',
  );
  evaluate("window.worldSmokePaused = performance.now()");
  wait("performance.now() - window.worldSmokePaused > 500");
  check(
    `document.querySelector('#world-stage').dataset.eventId === ${JSON.stringify(paused)}`,
    "paused replay cannot leak queued steps",
  );
  browser("fill", "#live-command", "cat numbers.txt | sort | wc -l");
  click("live-run");
  browser("wait", "--text", "Exited 0");
  check(
    'Number(document.querySelector("#world-stage").dataset.pipes) >= 2 && document.querySelectorAll(".pipe-label").length >= 2',
    "shared actual pipe IDs create pipeline geometry",
  );
  browser("scrollintoview", "#world-stage");
  browser("screenshot", "--full", ".browser-artifacts/world-pipeline.png");
  // Capture the Blob created by the actual Save trace control and reopen that exact recording.
  evaluate(
    "window.worldSavedBlob = null; window.worldOriginalCreateURL = URL.createObjectURL; URL.createObjectURL = blob => { window.worldSavedBlob = blob; return window.worldOriginalCreateURL(blob); }",
  );
  click("live-export");
  const recording = evaluate("window.worldSavedBlob.text().then(JSON.parse)");
  assert.equal(recording.command, "cat numbers.txt | sort | wc -l");
  writeFileSync(
    ".browser-artifacts/reopen-trace.json",
    JSON.stringify(recording),
  );
  browser(
    "upload",
    "#world-recording-file",
    resolve(".browser-artifacts/reopen-trace.json"),
  );
  browser("wait", "--text", "command was not executed");
  check(
    `document.querySelector('#live-scrub').max === ${JSON.stringify(String(recording.events.length))}`,
    "all saved events reopen",
  );
  check(
    'document.querySelector("#world-stage").dataset.eventId === "1" && document.querySelector("#live-stop").disabled',
    "opening the recording selects history without starting a process",
  );
  click("world-replay");
  wait(
    'document.querySelector("#computer-world").dataset.replaying === "false"',
  );
  check(
    'Number(document.querySelector("#world-stage").dataset.pipes) >= 2',
    "reopened run reconstructs the same pipe network",
  );
  for (const width of [390, 320]) {
    browser("set", "viewport", String(width), "844");
    wait("document.documentElement.scrollWidth <= innerWidth");
    browser("scrollintoview", "#world-stage");
    browser(
      "screenshot",
      "--full",
      `.browser-artifacts/world-mobile-${width}.png`,
    );
    click("world-walk");
    browser("find", "role", "button", "click", "--name", "Move forward");
    check(
      'document.querySelector("#world-stage").dataset.camera === "walk"',
      "touch movement controls work",
    );
  }
  const errors = browser("errors").errors ?? [];
  assert.deepEqual(errors, [], "no browser exceptions");
  console.log(
    "World browser smoke passed: WebGL, real byte routes, walking, following a PID, replay cancellation, pipelines, save/reopen and narrow layouts.",
  );
} catch (error) {
  browser("screenshot", "--full", ".browser-artifacts/world-failure.png");
  throw error;
} finally {
  browser("close");
}
