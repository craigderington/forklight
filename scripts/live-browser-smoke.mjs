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
    "walk-inside-real-smoke",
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
const check = (expression, message) => {
  wait(expression);
  assert.equal(evaluate(expression), true, message);
};
const click = (id) => browser("click", `#${id}`);
const wait = (expression) => browser("wait", "--fn", expression);
function run(command, code = 0) {
  browser("fill", "#live-command", command);
  click("live-run");
  browser("wait", "--text", `Exited ${code}`);
  browser("scrollintoview", "#live-terminal");
}
mkdirSync(".browser-artifacts", { recursive: true });
try {
  browser("open", baseUrl);
  browser("set", "viewport", "1440", "1000");
  wait('!document.querySelector("#live-run").disabled');
  browser("focus", "#live-command");
  browser("press", "Enter");
  browser("wait", "--text", "Exited 0");
  browser("scrollintoview", "#live-terminal");
  wait('document.querySelector(".xterm-rows").textContent.includes("hello")');
  check(
    'document.querySelectorAll(".syscall-row").length > 0',
    "real trace is visible",
  );
  click("live-first");
  wait(
    'document.querySelector("#live-inspector h3").textContent === "execve()"',
  );
  check(
    'document.querySelector("#live-inspector").textContent.includes("/bin/bash")',
    "trace begins with real Bash exec",
  );
  click("live-step");
  check(
    'document.querySelector("#live-scrub-value").textContent.startsWith("2 /")',
    "step advances observation",
  );
  browser("focus", "#live-scrub");
  browser("press", "End");
  check(
    'document.querySelector("#live-inspector h3").textContent === "Process exit"',
    "scrub reaches actual exit",
  );
  run(
    "printf 'one\\ntwo\\nthree\\n' > result.txt; cat result.txt | wc -l; python3 -c 'print(2**8)'",
  );
  wait('document.querySelector(".xterm-rows").textContent.includes("256")');
  check(
    'document.querySelectorAll(".process-tree > div").length >= 3',
    "pipeline process tree appears",
  );
  browser("select", "#live-filter", "files");
  check(
    'document.querySelector(".event-count").textContent.includes("matching events")',
    "category filter available",
  );
  browser("screenshot", "--full", ".browser-artifacts/real-desktop.png");
  browser(
    "fill",
    "#live-command",
    "printf 'INPUT:'; read -r word; printf 'GOT:%s\\n' \"$word\"",
  );
  click("live-run");
  browser("scrollintoview", "#live-terminal");
  wait('document.querySelector(".xterm-rows").textContent.includes("INPUT:")');
  click("live-follow");
  wait('document.querySelector("#live-follow").textContent === "Follow live"');
  const frozen = evaluate(
    'document.querySelector("#live-scrub-value").textContent.split(" /")[0]',
  );
  browser("focus", ".xterm-helper-textarea");
  for (const key of "testing") browser("press", key);
  browser("press", "Enter");
  browser("wait", "--text", "Exited 0");
  browser("scrollintoview", "#live-terminal");
  wait(
    'document.querySelector(".xterm-rows").textContent.includes("GOT:testing")',
  );
  check(
    `document.querySelector('#live-scrub-value').textContent.startsWith(${JSON.stringify(frozen + " /")})`,
    "paused view remains anchored while command finishes",
  );
  click("live-follow");
  check(
    'document.querySelector("#live-inspector h3").textContent === "Process exit"',
    "follow returns to latest observation",
  );
  browser("fill", "#live-command", "printf ready-to-stop; sleep 30");
  click("live-run");
  browser("scrollintoview", "#live-terminal");
  wait(
    'document.querySelector(".xterm-rows").textContent.includes("ready-to-stop")',
  );
  click("live-stop");
  browser("wait", "--text", "Stopped by you.");
  run("walk_inside_missing_command", 127);
  wait(
    'document.querySelector(".xterm-rows").textContent.includes("command not found")',
  );
  for (const width of [390, 320]) {
    browser("set", "viewport", String(width), "844");
    wait("document.documentElement.scrollWidth <= innerWidth");
    browser(
      "screenshot",
      "--full",
      `.browser-artifacts/real-mobile-${width}.png`,
    );
  }
  browser("find", "role", "link", "click", "--name", "Permission lab ↗");
  browser("wait", "#command");
  click("run");
  click("fork");
  click("revoke");
  click("step");
  check(
    'document.querySelector(".comparison").textContent.includes("EACCES")',
    "permission lab remains functional",
  );
  const errors = browser("errors").errors ?? [];
  assert.deepEqual(errors, [], "no browser exceptions");
  console.log(
    "Real-command browser smoke passed: actual terminal output, keyboard, pipeline, Python, interactive stdin, history, stop, errors, narrow viewports and permission lab.",
  );
} finally {
  browser("close");
}
