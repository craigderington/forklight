import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import assert from "node:assert/strict";

// Requires agent-browser and its Chromium installation; keep the dev server running separately.
const session = execFileSync(
  "agent-browser",
  ["session", "id", "--scope", "worktree", "--prefix", "walk-inside-smoke"],
  { encoding: "utf8" },
).trim();
const baseUrl = process.env.BASE_URL || "http://127.0.0.1:5173/";
function browser(...args) {
  const output = execFileSync(
    "agent-browser",
    ["--session", session, "--json", ...args],
    { encoding: "utf8", timeout: 35000 },
  );
  const result = JSON.parse(output);
  assert.equal(result.success, true, JSON.stringify(result.error));
  return result.data;
}
const evaluate = (expression) => browser("eval", expression).result;
const check = (expression, description) =>
  assert.equal(evaluate(expression), true, description);
const click = (id) => browser("click", `#${id}`);
const enter = () => browser("press", "Enter");
const text = (selector) =>
  `document.querySelector(${JSON.stringify(selector)}).textContent`;

mkdirSync(".browser-artifacts", { recursive: true });
try {
  browser("open", new URL("#lab", baseUrl).href);
  browser("set", "viewport", "1440", "1000");
  browser("focus", "#command");
  enter();
  check('document.activeElement.id === "fork"', "keyboard run focuses fork");
  check(
    'document.querySelectorAll(".original .fd-list > div").length === 3',
    "no fd 3 before open",
  );
  check(
    'document.querySelectorAll(".original .empty-output").length === 2',
    "no output before open",
  );
  enter();
  check(
    'document.activeElement.id === "revoke"',
    "keyboard fork focuses intervention",
  );
  enter();
  check(
    `${text(".original .file-mode")} === '0644' && ${text(".fork .file-mode")} === '0244'`,
    "fork mode isolated",
  );
  check(
    'document.activeElement.id === "step"',
    "intervention focuses paired step",
  );
  check(
    'document.querySelectorAll(".event").length === 2',
    "intervention is not an execution event",
  );
  enter();
  check(
    `${text(".comparison")} .includes('fd 3') && ${text(".comparison")}.includes('EACCES')`,
    "open divergence visible",
  );
  check(
    'document.querySelectorAll(".original .fd-list > div").length === 4 && document.querySelectorAll(".fork .fd-list > div").length === 3',
    "only successful open allocates fd",
  );
  check(
    'document.querySelector("#revoke").disabled',
    "intervention locked after first step",
  );
  browser("screenshot", "--full", ".browser-artifacts/desktop-open.png");
  click("step");
  check(
    `${text(".original .buffer code")} === ${JSON.stringify(JSON.stringify("hello\n"))}`,
    "read fills process buffer",
  );
  check(
    `${text(".original .transfer-path")}.includes('6 bytes')`,
    "byte transfer is visible",
  );
  click("play");
  browser("wait", "--text", "Experiment complete.");
  check(
    `${text(".original .stdout")} === ${JSON.stringify("hello\n")}`,
    "successful stdout exact",
  );
  check(
    `${text(".fork .stderr")} === ${JSON.stringify("cat: hello.txt: Permission denied\n")}`,
    "failure stderr exact",
  );
  check(
    'document.querySelectorAll(".fork .event[aria-label*=read]").length === 0',
    "failed branch never reads",
  );
  check(
    `${text(".original .state-badge")} === 'Exited 0' && ${text(".fork .state-badge")} === 'Exited 1'`,
    "exit statuses",
  );
  click("inspect-divergence");
  check(
    `${text(".original .request strong")}.startsWith('open(') && ${text(".fork .request strong")}.startsWith('open(')`,
    "pinned event inspection",
  );
  check(
    `${text(".original .stdout")} === ${JSON.stringify("hello\n")}`,
    "historical selection preserves live output",
  );
  for (const width of [390, 320]) {
    browser("set", "viewport", String(width), "844");
    check(
      "document.documentElement.scrollWidth <= innerWidth",
      `no overflow at ${width}px`,
    );
    check(
      'document.querySelector(".fork").getBoundingClientRect().top > document.querySelector(".original").getBoundingClientRect().bottom',
      "branches stack",
    );
    browser("screenshot", "--full", `.browser-artifacts/mobile-${width}.png`);
  }
  click("reset");
  click("run");
  click("fork");
  click("play");
  browser("wait", "--text", "No divergence");
  check(
    `${text(".original .stdout")} === ${text(".fork .stdout")}`,
    "unedited fork control",
  );
  click("reset");
  click("run");
  click("play");
  click("reset");
  browser(
    "wait",
    "--fn",
    'document.querySelector("#command").disabled === false',
  );
  // Wait longer than a pending playback tick without a fixed sleep.
  evaluate("window.smokeResetTime = performance.now()");
  browser("wait", "--fn", "performance.now() - window.smokeResetTime > 1100");
  check(
    'document.querySelectorAll(".event").length === 0 && document.querySelector("#command").value === "cat hello.txt"',
    "reset cancels pending playback",
  );
  browser("fill", "#command", "ls");
  click("run");
  check(
    `${text("#command-error")}.includes('supports cat hello.txt')`,
    "unsupported command explained",
  );
  browser("fill", "#command", "  cat hello.txt  ");
  click("run");
  click("play");
  browser("wait", "--text", "Run complete.");
  check(
    `${text(".original .stdout")} === ${JSON.stringify("hello\n")} && !document.querySelector('.fork')`,
    "single run without a fork",
  );
  assert.deepEqual(browser("errors").errors ?? [], [], "no browser errors");
  console.log(
    "Browser smoke passed: keyboard, divergence, byte flow, output, history, mobile, control experiment, reset and single run.",
  );
} finally {
  browser("close");
}
