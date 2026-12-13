import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import assert from "node:assert/strict";

const session = execFileSync(
  "agent-browser",
  [
    "session",
    "id",
    "--scope",
    "worktree",
    "--prefix",
    "walk-inside-phase2-smoke",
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
const click = (selector) => browser("click", selector);

mkdirSync(".browser-artifacts", { recursive: true });
try {
  browser("open", baseUrl);
  browser("set", "viewport", "1440", "1050");
  wait(
    'document.querySelector("#world-stage").dataset.renderer === "webgl" && !document.querySelector("#live-run").disabled',
  );

  // 1. Run Guided Experiment: Permission Denied in Real Linux (0644 -> 0244 counterfactual diff)
  click("#experiments-details > summary");
  click('button[data-exp-run="real-eacces"]');
  browser("wait", "--text", "Exited 0");
  check(
    '!document.querySelector("#live-telemetry").hidden && document.querySelectorAll(".hotspot-pill").length > 0',
    "timing telemetry and slowest-call hotspots appear",
  );
  check(
    'document.querySelectorAll(".memory-region").length > 0',
    "real observed mmap/brk virtual memory regions render",
  );

  // 2. Click a 3D file label to jump & filter trace
  check(
    'document.querySelectorAll(".file-label").length > 0',
    "3D file tower label renders",
  );
  click(".file-label");
  check(
    '!document.querySelector("#world-pick-bar").hidden',
    "clicking 3D entity opens focus bar",
  );
  click("#world-pick-filter");
  check(
    'document.querySelector("#world-pick-summary").textContent.includes("(trace filtered)")',
    "3D focus can filter the trace",
  );
  click("#world-pick-clear");

  // 3. Run Step 2 Counterfactual (0244 mode) and verify real pinned divergence
  click('button[data-exp-counterfactual="real-eacces"]');
  browser("wait", "--text", "Exited 1");
  check(
    '!document.querySelector("#live-compare").hidden && document.querySelector(".compare-diverged")?.textContent.includes("First divergence pinned")',
    "real counterfactual pins first divergence",
  );
  check(
    'document.querySelector(".compare-table").textContent.includes("EACCES")',
    "pinned divergence table highlights EACCES",
  );
  click("#compare-view-baseline");
  check(
    'document.querySelector("#compare-view-baseline").getAttribute("aria-pressed") === "true"',
    "can switch 3D view to Baseline Run A",
  );
  click("#compare-clear");

  // 4. Signals Guided Experiment (executable 0755 script + SIGTERM/SIGCHLD)
  click('button[data-exp-run="signals-lifecycle"]');
  browser("wait", "--text", "Exited 0");
  wait('!document.querySelector("#live-run").disabled');
  check(
    'document.querySelectorAll(".signal-pill").length > 0',
    "real signals captured and shown in telemetry",
  );

  // 5. Editable Workspace /work Editor
  click("#workspace-details > summary");
  browser("fill", "#ws-new-name", "greeting.txt");
  click("#ws-add-file");
  browser("fill", "#ws-content", "phase2 works\n");
  browser("fill", "#live-command", "cat greeting.txt");
  click("#live-run");
  wait('!document.querySelector("#live-run").disabled && document.querySelector("#live-status").textContent.includes("Exited 0")');
  browser("scrollintoview", "#live-terminal");
  wait('document.querySelector(".xterm-rows").textContent.includes("phase2 works")');

  // 6. Verify narrow viewports (390px and 320px) with drawers open have zero horizontal overflow
  for (const width of [390, 320]) {
    browser("set", "viewport", String(width), "844");
    wait("document.documentElement.scrollWidth <= innerWidth");
  }

  const errors = browser("errors").errors ?? [];
  assert.deepEqual(errors, [], "no browser exceptions");
  console.log(
    "Phase 2 browser smoke passed: 3D click-to-filter, virtual memory regions, timing hotspots, real counterfactual diffing, signals, editable workspace, and narrow layouts.",
  );
} finally {
  browser("close");
}
