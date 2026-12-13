import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import "./style.css";
import { escape } from "../ui/render.ts";
import {
  inspect,
  describe,
  formatBytes,
  formatDuration,
  formatProtShort,
} from "./inspect.ts";
import type {
  Category,
  FaultInjection,
  InjectableError,
  InjectableSyscall,
  ServerMessage,
  Syscall,
  WorkspaceFile,
} from "./types.ts";
import { mountWorld } from "../world/view.ts";
import { isStoryEvent, matchesPick } from "../world/model.ts";
import type { WorldPick } from "../world/model.ts";
import { countSyscallOccurrence } from "../world/diff.ts";
import type { CapturedRun } from "../world/diff.ts";
import {
  defaultErrorForSyscall,
  formatFaultBadge,
  INJECTABLE_SYSCALLS,
  renderComparison,
} from "./compare.ts";
import {
  cloneFiles,
  DEFAULT_FILES,
  GUIDED_EXPERIMENTS,
} from "./experiments.ts";
import {
  formatOctalMode,
  isValidWorkspaceName,
  renderWorkspacePanel,
} from "./workspace.ts";

const eventTitle = (event: Syscall) =>
  event.signal
    ? `Signal ${escape(event.signal.name)}`
    : event.name === "process_exit"
      ? "Process exit"
      : `${escape(event.name)}()`;

const categoryLabels: Record<Category, string> = {
  process: "Processes",
  files: "Files",
  io: "I/O",
  memory: "Memory",
  network: "Network",
  signal: "Signals",
  other: "Other",
};
export async function mountLive(app: HTMLElement) {
  app.innerHTML = `<div class="live-page"><header class="masthead"><a class="wordmark" href="./"><span class="logo">⌘</span> WALK-INSIDE COMPUTER</a><nav aria-label="Experiments"><a href="#live" aria-current="page">Real commands</a><a href="#lab">Permission lab ↗</a></nav><span class="local-label"><i></i> LOCAL LINUX</span></header>
    <main><section class="live-intro"><div><span class="eyebrow">FOLLOW A COMMAND INTO THE MACHINE</span><h1>Step inside.<br><em>Follow the command.</em></h1><p>Walk through a computer built from your real command. Follow a process, watch bytes travel, and replay the story.</p></div><div class="runtime-card"><span class="eyebrow">INSIDE THIS COMPUTER</span><strong>Real Bash. Real processes.</strong><p>A fresh sandbox for each run, with installed Linux programs, a writable <code>/work</code> directory, and an interactive terminal.</p><p class="runtime-limits">Home files & network are isolated · 60 seconds per run</p></div></section>
    <form id="live-command-form" class="live-command-form"><label for="live-command">Terminal command</label><div class="live-command-row"><span aria-hidden="true">$</span><input id="live-command" autocomplete="off" spellcheck="false" value="cat hello.txt" aria-describedby="live-command-help"/><button id="live-run" class="primary" type="submit" disabled>Run command ↵</button><button id="live-stop" type="button" disabled>Stop</button></div><div id="live-command-help">Bash syntax works: pipelines, redirects, loops, and installed programs. Try <code>bash</code> for an interactive shell.</div><div class="command-examples" role="group" aria-label="Example commands"><button type="button" data-command="cat hello.txt">Read a file</button><button type="button" data-command="cat numbers.txt | sort | wc -l">Follow a pipeline</button><button type="button" data-command="python3 -c 'print(sum(range(100)))'">Run Python</button><button type="button" data-command="printf 'new file\n' > note.txt; cat note.txt">Write, then read</button><button type="button" data-command="bash">Open a shell</button></div><details id="fault-details" class="fault-details"><summary>Counterfactual &amp; Syscall Fault Injection (strace -e inject)</summary><div class="fault-controls"><label>Syscall <select id="fault-syscall"><option value="">None (normal)</option>${INJECTABLE_SYSCALLS.map((s) => `<option value="${s}">${s}()</option>`).join("")}</select></label><label>Error <select id="fault-error"><option value="">None</option><option value="EACCES">EACCES (denied)</option><option value="ENOENT">ENOENT (missing)</option><option value="EIO">EIO (I/O error)</option><option value="ENOMEM">ENOMEM (no mem)</option><option value="ENOSPC">ENOSPC (disk full)</option><option value="EPIPE">EPIPE (broken pipe)</option><option value="EPERM">EPERM (not permitted)</option></select></label><label>Delay ms <input id="fault-delay" type="number" min="0" max="500" step="10" value="0"/></label><label>On call # <input id="fault-when" type="number" min="1" max="500" placeholder="any"/></label><button id="live-counterfactual" type="button" disabled>Pin &amp; run counterfactual ⇄</button></div><p class="fault-note">Runs the real command in bubblewrap with strace syscall fault/delay injection and diffs against your pinned baseline.</p></details></form>
    <div class="studio-drawers"><details id="workspace-details" class="studio-drawer"><summary id="workspace-summary">Workspace /work Editor (2 files · edit content &amp; chmod permissions)</summary><div id="live-workspace" class="live-workspace"></div></details><details id="experiments-details" class="studio-drawer"><summary>Guided Experiments (${GUIDED_EXPERIMENTS.length} real-Linux walkthroughs)</summary><div id="live-experiments" class="live-experiments"></div></details></div>
    <section class="live-toolbar" aria-label="Trace controls"><span id="live-status" role="status">Connecting to the local runtime…</span><div><button id="live-first" type="button" disabled>First event</button><button id="live-follow" type="button">Pause view</button><button id="live-step" type="button" disabled>Next event →</button><button id="live-pin-baseline" type="button" disabled>Pin baseline</button><button id="live-export" type="button" disabled>Save trace ↓</button></div></section>
    <section id="live-compare" class="live-compare" aria-label="Real trace comparison" hidden></section>
    <div id="computer-world"></div>
    <div class="live-grid"><section class="live-terminal-card" aria-label="Interactive terminal"><header><span id="live-terminal-kind" class="eyebrow">TERMINAL / REAL PTY</span><span id="live-terminal-note">stdout + stderr share this terminal</span></header><div id="live-terminal"></div><p>Click the terminal to type. Enter sends input; Ctrl+C interrupts the command. Changes stay within this run.</p></section><section id="live-machine" class="live-machine" aria-label="Observed computer"></section></div>
    <section class="live-trace-area"><header><div><span class="eyebrow">SYSTEM CALL RECORDING</span><h2>Every crossing has a reason.</h2></div><label>Show <select id="live-filter"><option value="all">All system calls</option>${Object.entries(
      categoryLabels,
    )
      .map(([value, label]) => `<option value="${value}">${label}</option>`)
      .join(
        "",
      )}<option value="errors">Errors only</option></select></label></header><label class="live-scrub" for="live-scrub">Inspect event<input id="live-scrub" type="range" min="1" max="1" value="1" disabled/><output id="live-scrub-value">0 / 0</output></label><div class="trace-explainer">Pausing and stepping inspect the recording. Commands keep running until they exit or you press Stop. Scheduling and PIDs vary between runs.</div><div id="live-telemetry" class="live-telemetry" hidden></div><div class="live-trace-grid"><div><label class="story-toggle"><input id="live-story" type="checkbox" checked/> Command story · group routine setup calls</label><div id="live-story-summary" class="story-summary"></div><div id="live-events" class="live-events" role="group" aria-label="Recorded system calls"></div></div><aside id="live-inspector" class="live-inspector" aria-label="System call inspector"></aside></div></section></main><footer><span>REAL EXECUTION. OBSERVED AT THE KERNEL BOUNDARY.</span><span>Linux sandbox · Local connection · Recorded inspection</span></footer></div>`;
  const element = <T extends HTMLElement>(id: string) =>
    document.getElementById(id) as T;
  const commandInput = element<HTMLInputElement>("live-command");
  const runButton = element<HTMLButtonElement>("live-run");
  const stopButton = element<HTMLButtonElement>("live-stop");
  const status = element("live-status");
  const terminal = new Terminal({
    cursorBlink: true,
    screenReaderMode: true,
    fontFamily: "'Courier New', monospace",
    fontSize: 13,
    scrollback: 3000,
    theme: {
      background: "#17382f",
      foreground: "#e0eadb",
      cursor: "#e2be80",
      selectionBackground: "#708d6955",
    },
  });
  const fit = new FitAddon();
  terminal.loadAddon(fit);
  terminal.open(element("live-terminal"));
  fit.fit();
  let socket: WebSocket | null = null;
  let events: Syscall[] = [],
    running = false,
    follow = true,
    selected = -1,
    filter = "all",
    story = true,
    imported = false;
  let pickFilter: WorldPick | null = null;
  let output: string[] = [],
    lastCommand = "",
    lastExitCode: number | null = null,
    lastFault: FaultInjection | null = null,
    baseline: CapturedRun | null = null,
    viewingBaseline = false,
    workspaceFiles: WorkspaceFile[] = cloneFiles(DEFAULT_FILES),
    selectedWorkspaceFile = "hello.txt",
    persistWorkspace = false,
    activeExperimentId: string | null = null,
    raf = 0,
    disposed = false;
  const drawWorkspace = () => {
    element("workspace-summary").textContent =
      `Workspace /work Editor (${workspaceFiles.length} ${workspaceFiles.length === 1 ? "file" : "files"} · ${workspaceFiles.map((f) => `${f.name} ${formatOctalMode(f.mode)}`).slice(0, 3).join(", ")}${workspaceFiles.length > 3 ? "…" : ""})`;
    element("live-workspace").innerHTML = renderWorkspacePanel(
      workspaceFiles,
      selectedWorkspaceFile,
      persistWorkspace,
      running,
    );
  };
  const drawExperiments = () => {
    const canRun = !running && socket?.readyState === WebSocket.OPEN;
    element("live-experiments").innerHTML = `<div class="exp-grid">${GUIDED_EXPERIMENTS.map(
      (exp) => {
        const isCurrent = activeExperimentId === exp.id;
        const checksHtml = isCurrent
          ? `<ul class="exp-checks">${exp.checks
              .map((chk) => {
                const ok = chk.passed(events, lastExitCode);
                return `<li class="${ok ? "chk-pass" : ""}">${ok ? "✓" : "○"} ${escape(chk.label)}</li>`;
              })
              .join("")}</ul>`
          : "";
        return `<article class="exp-card ${isCurrent ? "is-active" : ""}">
          <div class="exp-head"><span class="eyebrow">${escape(exp.tag)}</span><h3>${escape(exp.title)}</h3></div>
          <p>${escape(exp.summary)}</p>
          <code class="exp-cmd">$ ${escape(exp.command)}</code>
          ${checksHtml}
          <div class="exp-actions">
            <button type="button" class="primary" data-exp-run="${escape(exp.id)}" ${!canRun ? "disabled" : ""}>Run experiment ▷</button>
            ${
              exp.counterfactual
                ? `<button type="button" data-exp-counterfactual="${escape(exp.id)}" ${!canRun ? "disabled" : ""}>${escape(exp.counterfactual.buttonLabel)}</button>`
                : ""
            }
          </div>
        </article>`;
      },
    ).join("")}</div>`;
  };
  const activeEvents = () =>
    viewingBaseline && baseline ? baseline.events : events;
  const activeCommand = () =>
    viewingBaseline && baseline ? baseline.command : lastCommand;
  const makeCurrentRun = (): CapturedRun => ({
    label: "Comparison",
    command: lastCommand,
    exitCode: lastExitCode,
    events: [...events],
    terminalBase64: [...output],
    fault: lastFault,
  });
  const readFaultForm = (): FaultInjection | null => {
    const syscall = element<HTMLSelectElement>("fault-syscall").value as
      | InjectableSyscall
      | "";
    if (!syscall) return null;
    const errorVal = element<HTMLSelectElement>("fault-error").value as
      | InjectableError
      | "";
    const delayMs = Number(element<HTMLInputElement>("fault-delay").value || 0);
    const whenRaw = element<HTMLInputElement>("fault-when").value.trim();
    const when = whenRaw ? Number(whenRaw) : undefined;
    const fault: FaultInjection = { syscall };
    if (errorVal) fault.error = errorVal;
    if (Number.isInteger(delayMs) && delayMs > 0 && delayMs <= 500)
      fault.delayMs = delayMs;
    if (
      when !== undefined &&
      Number.isInteger(when) &&
      when >= 1 &&
      when <= 500
    )
      fault.when = when;
    return fault.error || fault.delayMs ? fault : null;
  };
  const send = (message: object) => {
    if (socket?.readyState === WebSocket.OPEN)
      socket.send(JSON.stringify(message));
  };
  terminal.onData((data) => {
    if (running)
      send({
        type: "input",
        data: btoa(String.fromCharCode(...new TextEncoder().encode(data))),
      });
  });
  const resize = new ResizeObserver(() => {
    fit.fit();
    if (running)
      send({ type: "resize", cols: terminal.cols, rows: terminal.rows });
  });
  resize.observe(element("live-terminal"));
  const selectedEvent = () => activeEvents()[selected];
  function draw() {
    raf = 0;
    const viewEvents = activeEvents();
    element<HTMLButtonElement>("live-follow").textContent = follow
      ? "Pause view"
      : "Follow live";
    element<HTMLButtonElement>("live-step").disabled =
      selected >= viewEvents.length - 1 || viewEvents.length === 0;
    element<HTMLButtonElement>("live-export").disabled = !events.length;
    element<HTMLButtonElement>("live-first").disabled = !viewEvents.length;
    element<HTMLButtonElement>("live-pin-baseline").disabled =
      !events.length || running;
    element<HTMLButtonElement>("live-pin-baseline").textContent = baseline
      ? "Update baseline"
      : "Pin baseline";
    const scrub = element<HTMLInputElement>("live-scrub");
    scrub.disabled = !viewEvents.length;
    scrub.max = String(Math.max(1, viewEvents.length));
    scrub.value = String(selected + 1);
    element("live-scrub-value").textContent =
      `${selected + 1} / ${viewEvents.length}`;
    const focusedEvent = (document.activeElement as HTMLElement | null)?.dataset
      .event;
    const event = selectedEvent();
    const memoryCalls = viewEvents
      .slice(0, selected + 1)
      .filter((event) => event.category === "memory");
    const mappingCount = memoryCalls.filter(
      (event) => event.name === "mmap",
    ).length;
    const observed = inspect(viewEvents.slice(0, selected + 1));
    const fullObserved = inspect(viewEvents);
    const process = observed.processes.find(
      (process) => process.pid === event?.pid,
    );
    const activeRegions = observed.memoryRegions.filter((r) => r.active);
    const pidRegions = event
      ? activeRegions.filter((r) => r.pid === event.pid)
      : activeRegions;
    const shownRegions = (pidRegions.length ? pidRegions : activeRegions).slice(
      -5,
    );
    const route = !event
      ? "Process → Kernel → Resource"
      : event.signal
        ? `Kernel → PID ${event.pid} (${event.signal.name})`
        : event.name === "process_exit"
          ? "Kernel → Process status"
          : event.category === "memory"
            ? "Process → Kernel → Virtual memory"
            : event.category === "network"
              ? "Process → Kernel → Socket"
              : /^(read|pread)/.test(event.name)
                ? "Descriptor → Kernel → Process"
                : /^(write|pwrite)/.test(event.name)
                  ? "Process → Kernel → Descriptor"
                  : event.category === "files"
                    ? "Process → Kernel → Filesystem"
                    : "Process → Kernel";
    const userPaths = observed.paths.filter(
      ([path]) =>
        !path.startsWith("/") ||
        path.startsWith("/work") ||
        path.startsWith("/tmp"),
    );
    const paths = userPaths.length ? userPaths : observed.paths.slice(-5);
    element("live-machine").innerHTML =
      `<div class="observed-heading"><span class="eyebrow">${viewingBaseline ? "VIEWING BASELINE (RUN A)" : follow ? "FOLLOWING THE RECORDING" : "INSPECTING HISTORY"}</span><span>${viewEvents.length ? `Event ${selected + 1} / ${viewEvents.length}` : "Waiting for execution"}</span></div><div class="observed-places"><section class="observed-process ${event?.category === "process" || event?.category === "signal" ? "lit" : ""}"><span class="eyebrow">01 / PROCESSES</span><div class="process-tree">${observed.processes.length ? observed.processes.map((item) => `<div class="${item.pid === event?.pid ? "current-process" : ""}"><strong>${item.parent ? "↳ " : ""}${escape(item.name === "process_exit" ? "exit status" : item.name)}</strong><code>PID ${item.pid}${item.parent ? ` ← ${item.parent}` : ""}</code><small>${escape(item.state)}</small></div>`).join("") : "<p>The shell and its children will appear here.</p>"}</div></section><section class="observed-kernel lit"><span class="eyebrow">02 / KERNEL</span><h3>${event ? eventTitle(event) : "A boundary, made visible."}</h3><p>${event ? (event.signal ? `Kernel delivers ${escape(event.signal.name)} to PID ${event.pid}.` : event.name === "process_exit" ? "Linux reports that this process has ended." : `PID ${event.pid} asks Linux to act.${event.durationUs !== undefined ? ` (${formatDuration(event.durationUs)})` : ""}`) : "Real calls will appear as your command executes."}</p><code class="observed-result ${event?.error ? "error-result" : ""}">${escape(event?.result || "Return value pending")}</code></section><div class="observed-route">${escape(route)}<small>${follow ? "Latest observed event" : "Saved observation · command execution continues"}</small></div><section class="observed-files ${event?.category === "files" ? "lit" : ""}"><span class="eyebrow">03 / FILES & DESCRIPTORS</span><div class="observed-paths">${
        paths.length
          ? paths
              .slice(-6)
              .map(
                ([path, value]) =>
                  `<div><code>${escape(path)}</code><small class="${value.error ? "error-result" : ""}">${escape(value.operation)} → ${escape(value.result)}</small></div>`,
              )
              .join("")
          : "<p>Each run starts with hello.txt and numbers.txt in /work.</p>"
      }</div>${process ? `<details><summary>PID ${process.pid} · ${process.fds.size} observed descriptors</summary>${[...process.fds].map(([fd, target]) => `<div class="observed-fd"><code>${fd}</code><span>${escape(target)}</span><em class="fd-origin fd-${process.fdOrigins.get(fd) || "opened"}">${escape(process.fdOrigins.get(fd) || "opened")}</em></div>`).join("")}</details>` : ""}</section><section class="observed-memory ${event?.category === "memory" ? "lit" : ""}"><span class="eyebrow">04 / VIRTUAL MEMORY</span><h3>${activeRegions.length}<small>${activeRegions.length ? `active regions · ${formatBytes(observed.activeMemoryBytes)}` : `${memoryCalls.length} mapping calls`}</small></h3>${shownRegions.length ? `<div class="memory-regions">${shownRegions.map((region) => `<div class="memory-region"><code class="mem-prot">${escape(formatProtShort(region.prot))}</code><span title="${escape(region.address)}">${escape(region.backing)}</span><small>${escape(formatBytes(region.size))}</small></div>`).join("")}</div>` : `<p>${event?.category === "memory" ? escape(`${event.name} → ${event.result}`) : "Observed mmap, mprotect, munmap, and brk regions appear here."}</p><div class="memory-blocks" aria-hidden="true">${Array.from({ length: 18 }, (_, index) => `<i class="${index < Math.min(18, mappingCount) ? "used" : ""}"></i>`).join("")}</div>`}<small>Reconstructed from observed mmap/mprotect/munmap/brk calls.</small></section></div>`;
    const telemetry = element("live-telemetry");
    if (fullObserved.timing.timedCount > 0 || fullObserved.signals.length > 0) {
      telemetry.hidden = false;
      const hotspotsHtml = fullObserved.timing.hotspots.length
        ? `<div class="telemetry-hotspots"><span>Slowest calls:</span>${fullObserved.timing.hotspots
            .map(
              (item) =>
                `<button type="button" class="hotspot-pill" data-event="${item.id}">${escape(item.name)}() · ${escape(formatDuration(item.durationUs))}</button>`,
            )
            .join("")}</div>`
        : "";
      const signalsHtml = fullObserved.signals.length
        ? `<div class="telemetry-signals"><span>Signals (${fullObserved.signals.length}):</span>${fullObserved.signals
            .slice(-5)
            .map(
              (sig) =>
                `<button type="button" class="signal-pill ${sig.error ? "signal-fatal" : ""}" data-event="${sig.id}">${escape(sig.name)} → PID ${sig.pid}</button>`,
            )
            .join("")}</div>`
        : "";
      telemetry.innerHTML = `<div class="telemetry-stats"><strong>Syscall time:</strong> ${escape(formatDuration(fullObserved.timing.totalUs))} across ${fullObserved.timing.timedCount} timed calls · <strong>Mapped peak:</strong> ${escape(formatBytes(fullObserved.activeMemoryBytes))} (${fullObserved.memoryRegions.length} regions)</div>${hotspotsHtml}${signalsHtml}`;
    } else {
      telemetry.hidden = true;
    }
    const compareHost = element("live-compare");
    if (baseline) {
      compareHost.hidden = false;
      compareHost.innerHTML = renderComparison(
        baseline,
        makeCurrentRun(),
        viewingBaseline,
        story,
      );
    } else {
      compareHost.hidden = true;
      compareHost.innerHTML = "";
    }
    drawExperiments();
    worldView.update();
    const storyCount = viewEvents.filter(isStoryEvent).length;
    element("live-story-summary").textContent = story
      ? `${storyCount} story events · ${viewEvents.length - storyCount} routine setup and system events grouped. Uncheck to see every call. The selected event is always shown.`
      : `${viewEvents.length} raw observations · no events grouped.`;
    const shown = viewEvents.filter(
      (item) =>
        (filter === "all" ||
          (filter === "errors" ? item.error : item.category === filter)) &&
        (!pickFilter || matchesPick(item, pickFilter) || item.id === event?.id) &&
        (!story || isStoryEvent(item) || !!pickFilter || item.id === event?.id),
    );
    let rows = shown.slice(-100);
    if (!follow && event && shown.includes(event)) {
      const index = shown.indexOf(event);
      rows = shown.slice(Math.max(0, index - 40), index + 60);
    }
    element("live-events").innerHTML =
      `<div class="event-count">${shown.length} matching events · showing ${rows.length}${!follow ? " around selection" : " most recent"}${viewEvents.length ? ` · ${viewEvents.length} total` : ""}</div>${rows.length ? rows.map((item) => `<button type="button" data-event="${item.id}" aria-pressed="${item.id === event?.id}" class="syscall-row ${item.error ? "syscall-error" : ""} ${item.signal ? "syscall-signal" : ""} ${item.id === event?.id ? "chosen" : ""}"><span>${String(item.id).padStart(3, "0")}</span><code>${item.pid}</code><strong>${escape(item.name === "process_exit" ? "exit status" : item.name)}</strong><em class="syscall-dur">${item.durationUs !== undefined ? escape(formatDuration(item.durationUs)) : item.signal ? "sig" : ""}</em><code>${escape(item.result)}</code></button>`).join("") : '<p class="no-events">Run a command to see its actual system calls. Startup includes library loading and other setup.</p>'}`;
    if (follow) {
      const list = element("live-events");
      list.scrollTop = list.scrollHeight;
    }
    const injectable =
      event &&
      !running &&
      socket?.readyState === WebSocket.OPEN &&
      INJECTABLE_SYSCALLS.includes(event.name as InjectableSyscall);
    const injectWhen = injectable
      ? countSyscallOccurrence(viewEvents, selected)
      : 0;
    const injectErr = injectable
      ? defaultErrorForSyscall(event.name as InjectableSyscall)
      : "";
    element("live-inspector").innerHTML = event
      ? `<span class="eyebrow">EVENT ${event.id} / PID ${event.pid} / ${categoryLabels[event.category].toUpperCase()}${event.timestamp ? ` / ${escape(event.timestamp)}` : ""}</span><h3>${eventTitle(event)}</h3><p>${describe(event)}</p>${injectable ? `<div class="inspector-counterfactual"><button type="button" id="inspect-inject-here" data-inject-syscall="${escape(event.name)}" data-inject-error="${escape(injectErr)}" data-inject-when="${injectWhen}">Pin baseline &amp; inject ${escape(injectErr)} here (when=${injectWhen}) ⇄</button></div>` : ""}<dl><dt>Arguments</dt><dd>${escape(event.args || "(none)")}</dd><dt>Return value</dt><dd class="${event.error ? "error-result" : ""}">${escape(event.result)}</dd>${event.durationUs !== undefined ? `<dt>Kernel duration</dt><dd>${escape(formatDuration(event.durationUs))}</dd>` : ""}</dl><details open><summary>Raw strace observation</summary><pre>${escape(event.raw)}</pre></details><p class="observation-note">Arguments are decoded by strace and strings are capped at 160 bytes. Timing comes from strace -T; this is a completed-call observation, not an instruction-by-instruction debugger.</p>`
      : '<span class="eyebrow">INSPECTOR</span><h3>Follow the first request.</h3><p>Select a recorded call to inspect its PID, arguments, actual result, timing, and place in the computer.</p>';
    if (focusedEvent)
      app
        .querySelector<HTMLButtonElement>(
          `button[data-event="${focusedEvent}"]`,
        )
        ?.focus({ preventScroll: true });
  }
  const queueDraw = () => {
    if (!raf && !disposed) raf = requestAnimationFrame(draw);
  };
  const worldView = mountWorld(element("computer-world"), {
    get: () => ({
      events: activeEvents(),
      selected,
      running,
      command: activeCommand(),
      pickFilter,
    }),
    select(index) {
      follow = false;
      selected = index;
      queueDraw();
    },
    setPickFilter(pick) {
      pickFilter = pick;
      queueDraw();
    },
    redraw: queueDraw,
    loaded(recording) {
      events = recording.events;
      output = recording.terminalBase64;
      lastCommand = recording.command;
      selected = events.length ? 0 : -1;
      follow = false;
      imported = true;
      commandInput.value = lastCommand;
      terminal.reset();
      element("live-terminal-kind").textContent = "TERMINAL / SAVED OUTPUT";
      element("live-terminal-note").textContent =
        "Full recording output · independent of replay position";
      for (const chunk of output)
        terminal.write(
          Uint8Array.from(atob(chunk), (char) => char.charCodeAt(0)),
        );
      status.textContent = `Opened recording · ${events.length} events · command was not executed.`;
      queueDraw();
    },
  });
  const connectionState = () => {
    const canRun = !running && socket?.readyState === WebSocket.OPEN;
    runButton.disabled = !canRun;
    element<HTMLButtonElement>("live-counterfactual").disabled = !canRun;
    stopButton.disabled = !running;
    commandInput.disabled = running;
    drawWorkspace();
    drawExperiments();
  };
  const startRun = (
    commandText: string,
    faultOverride?: FaultInjection | null,
    filesOverride?: WorkspaceFile[],
  ) => {
    if (running || socket?.readyState !== WebSocket.OPEN) return;
    if (!commandText.trim()) {
      status.textContent = "Enter a shell command to run.";
      return;
    }
    const fault = faultOverride !== undefined ? faultOverride : readFaultForm();
    const runFiles = filesOverride ?? workspaceFiles;
    worldView.newRun();
    viewingBaseline = false;
    element("live-terminal-kind").textContent = "TERMINAL / REAL PTY";
    element("live-terminal-note").textContent = fault
      ? `${formatFaultBadge(fault)} · stdout + stderr share this terminal`
      : "stdout + stderr share this terminal";
    imported = false;
    lastCommand = commandText;
    lastExitCode = null;
    lastFault = fault;
    events = [];
    output = [];
    selected = -1;
    follow = true;
    running = true;
    terminal.reset();
    connectionState();
    status.textContent = fault
      ? `Starting counterfactual (${formatFaultBadge(fault)})…`
      : "Starting an isolated command…";
    send({
      type: "run",
      command: lastCommand,
      cols: terminal.cols,
      rows: terminal.rows,
      files: runFiles,
      ...(fault ? { fault } : {}),
    });
    queueDraw();
    element("world-stage").scrollIntoView({ block: "center" });
    terminal.focus();
  };
  element("live-command-form").addEventListener("submit", (event) => {
    event.preventDefault();
    startRun(commandInput.value);
  });
  app.addEventListener("click", (event) => {
    const target = (event.target as HTMLElement).closest<HTMLButtonElement>(
      "button",
    );
    if (!target || target.disabled) return;
    if (target.dataset.command && !running) {
      commandInput.value = target.dataset.command;
      commandInput.focus();
    }
    if (target.dataset.event) {
      worldView.pause();
      follow = false;
      selected = Number(target.dataset.event) - 1;
      queueDraw();
    }
    if (target.id === "live-stop") {
      send({ type: "stop" });
      status.textContent = "Stopping the sandbox…";
    }
    if (target.id === "live-first") {
      worldView.pause();
      follow = false;
      selected = 0;
      queueDraw();
    }
    if (target.id === "live-follow") {
      worldView.pause();
      follow = !follow;
      if (follow) selected = activeEvents().length - 1;
      queueDraw();
    }
    if (target.id === "live-step" && selected < activeEvents().length - 1) {
      worldView.pause();
      follow = false;
      selected++;
      queueDraw();
    }
    if (target.id === "live-pin-baseline" && events.length && !running) {
      baseline = { ...makeCurrentRun(), label: "Baseline" };
      viewingBaseline = false;
      status.textContent =
        "Baseline pinned (Run A). Edit the command, permissions, or inject a fault and run again to compare.";
      queueDraw();
    }
    if (target.id === "live-counterfactual" && !running) {
      if (events.length && !baseline) {
        baseline = { ...makeCurrentRun(), label: "Baseline" };
      }
      const fault = readFaultForm();
      startRun(commandInput.value, fault);
    }
    if (target.id === "inspect-inject-here" && !running) {
      const syscall = target.dataset.injectSyscall as InjectableSyscall;
      const err = target.dataset.injectError as InjectableError;
      const when = Number(target.dataset.injectWhen);
      if (events.length) {
        baseline = { ...makeCurrentRun(), label: "Baseline" };
      }
      element<HTMLSelectElement>("fault-syscall").value = syscall;
      element<HTMLSelectElement>("fault-error").value = err;
      element<HTMLInputElement>("fault-when").value = String(when);
      element<HTMLDetailsElement>("fault-details").open = true;
      startRun(lastCommand || commandInput.value, { syscall, error: err, when });
    }
    if (target.id === "compare-view-baseline" && baseline) {
      worldView.pause();
      viewingBaseline = true;
      follow = false;
      selected = Math.min(selected, Math.max(0, baseline.events.length - 1));
      queueDraw();
    }
    if (target.id === "compare-view-current") {
      worldView.pause();
      viewingBaseline = false;
      follow = false;
      selected = Math.min(selected, Math.max(0, events.length - 1));
      queueDraw();
    }
    if (target.id === "compare-swap" && baseline && !running) {
      const prevBaseline = baseline;
      baseline = { ...makeCurrentRun(), label: "Baseline" };
      events = prevBaseline.events;
      output = prevBaseline.terminalBase64;
      lastCommand = prevBaseline.command;
      lastExitCode = prevBaseline.exitCode;
      lastFault = prevBaseline.fault ?? null;
      viewingBaseline = false;
      follow = false;
      selected = events.length ? 0 : -1;
      queueDraw();
    }
    if (target.id === "compare-clear") {
      baseline = null;
      viewingBaseline = false;
      selected = Math.min(selected, Math.max(0, events.length - 1));
      queueDraw();
    }
    if (target.dataset.compareSide && target.dataset.compareIndex) {
      worldView.pause();
      viewingBaseline = target.dataset.compareSide === "baseline";
      follow = false;
      selected = Number(target.dataset.compareIndex);
      queueDraw();
    }
    // Workspace Editor controls
    if (target.dataset.wsSelect) {
      selectedWorkspaceFile = target.dataset.wsSelect;
      drawWorkspace();
    }
    if (target.dataset.wsDelete && !running) {
      workspaceFiles = workspaceFiles.filter(
        (file) => file.name !== target.dataset.wsDelete,
      );
      if (!workspaceFiles.some((f) => f.name === selectedWorkspaceFile)) {
        selectedWorkspaceFile = workspaceFiles[0]?.name ?? "";
      }
      drawWorkspace();
    }
    if (target.dataset.wsPreset && !running) {
      const mode = Number(target.dataset.wsPreset);
      const file = workspaceFiles.find((f) => f.name === selectedWorkspaceFile);
      if (file) {
        file.mode = mode;
        drawWorkspace();
      }
    }
    if (target.id === "ws-add-file" && !running) {
      const nameInput = element<HTMLInputElement>("ws-new-name");
      const name = nameInput.value.trim();
      if (!isValidWorkspaceName(name)) {
        status.textContent =
          "Enter a valid filename (letters, numbers, dot, dash, underscore; no slashes).";
        return;
      }
      if (workspaceFiles.length >= 24) {
        status.textContent = "Workspace limit reached (24 files).";
        return;
      }
      if (!workspaceFiles.some((f) => f.name === name)) {
        workspaceFiles.push({ name, content: "", mode: 0o644 });
      }
      selectedWorkspaceFile = name;
      drawWorkspace();
    }
    if (target.id === "ws-reset" && !running) {
      workspaceFiles = cloneFiles(DEFAULT_FILES);
      selectedWorkspaceFile = "hello.txt";
      drawWorkspace();
      status.textContent = "Workspace reset to hello.txt (0644) and numbers.txt (0644).";
    }
    // Guided Experiments controls
    if (target.dataset.expRun && !running) {
      const exp = GUIDED_EXPERIMENTS.find((e) => e.id === target.dataset.expRun);
      if (exp) {
        activeExperimentId = exp.id;
        workspaceFiles = cloneFiles(exp.files);
        selectedWorkspaceFile = workspaceFiles[0]?.name ?? "";
        commandInput.value = exp.command;
        element<HTMLSelectElement>("fault-syscall").value =
          exp.fault?.syscall ?? "";
        element<HTMLSelectElement>("fault-error").value =
          exp.fault?.error ?? "";
        element<HTMLInputElement>("fault-delay").value = String(
          exp.fault?.delayMs ?? 0,
        );
        element<HTMLInputElement>("fault-when").value = exp.fault?.when
          ? String(exp.fault.when)
          : "";
        drawWorkspace();
        startRun(exp.command, exp.fault ?? null, workspaceFiles);
      }
    }
    if (target.dataset.expCounterfactual && !running) {
      const exp = GUIDED_EXPERIMENTS.find(
        (e) => e.id === target.dataset.expCounterfactual,
      );
      if (exp?.counterfactual) {
        activeExperimentId = exp.id;
        if (events.length) {
          baseline = { ...makeCurrentRun(), label: "Baseline" };
        }
        workspaceFiles = cloneFiles(exp.counterfactual.files);
        selectedWorkspaceFile = workspaceFiles[0]?.name ?? "";
        commandInput.value = exp.counterfactual.command;
        const cfFault = exp.counterfactual.fault ?? null;
        element<HTMLSelectElement>("fault-syscall").value =
          cfFault?.syscall ?? "";
        element<HTMLSelectElement>("fault-error").value = cfFault?.error ?? "";
        element<HTMLInputElement>("fault-delay").value = String(
          cfFault?.delayMs ?? 0,
        );
        element<HTMLInputElement>("fault-when").value = cfFault?.when
          ? String(cfFault.when)
          : "";
        drawWorkspace();
        startRun(exp.counterfactual.command, cfFault, workspaceFiles);
      }
    }
    if (target.id === "live-export") {
      const blob = new Blob(
        [
          JSON.stringify(
            {
              format: "walk-inside-strace-v1",
              command: lastCommand,
              events,
              terminalBase64: output,
              limits: { stringBytes: 160 },
            },
            null,
            2,
          ),
        ],
        { type: "application/json" },
      );
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = "walk-inside-trace.json";
      anchor.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
  });
  element<HTMLInputElement>("live-scrub").addEventListener("input", (event) => {
    worldView.pause();
    follow = false;
    selected = Number((event.target as HTMLInputElement).value) - 1;
    queueDraw();
  });
  element<HTMLInputElement>("live-story").addEventListener(
    "change",
    (event) => {
      story = (event.target as HTMLInputElement).checked;
      queueDraw();
    },
  );
  element<HTMLSelectElement>("live-filter").addEventListener(
    "change",
    (event) => {
      filter = (event.target as HTMLSelectElement).value;
      queueDraw();
    },
  );
  element("live-workspace").addEventListener("change", (event) => {
    const input = event.target as HTMLInputElement;
    if (input.id === "ws-persist-toggle") {
      persistWorkspace = input.checked;
      return;
    }
    if (input.id === "ws-content" && !running) {
      const file = workspaceFiles.find((f) => f.name === selectedWorkspaceFile);
      if (file) file.content = (input as unknown as HTMLTextAreaElement).value;
      return;
    }
    if (input.dataset.wsBit && !running) {
      const bit = Number(input.dataset.wsBit);
      const file = workspaceFiles.find((f) => f.name === selectedWorkspaceFile);
      if (file) {
        if (input.checked) file.mode |= bit;
        else file.mode &= ~bit;
        drawWorkspace();
      }
    }
  });
  element("live-workspace").addEventListener("input", (event) => {
    const target = event.target as HTMLElement;
    if (target.id === "ws-content" && !running) {
      const file = workspaceFiles.find((f) => f.name === selectedWorkspaceFile);
      if (file) file.content = (target as HTMLTextAreaElement).value;
    }
  });
  drawWorkspace();
  draw();
  try {
    const response = await fetch("/api/session");
    if (!response.ok)
      throw new Error("Local runtime unavailable. Start with npm run dev.");
    const config = await response.json();
    if (disposed) return;
    if (!config.available) throw new Error(config.reason);
    socket = new WebSocket(
      `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/api/terminal?token=${encodeURIComponent(config.token)}`,
    );
    socket.onmessage = (message) => {
      const data = JSON.parse(message.data) as ServerMessage;
      if (data.type === "ready") {
        if (!imported)
          status.textContent = data.available
            ? "Runtime ready. Run any installed command inside the sandbox."
            : data.reason;
        connectionState();
      }
      if (data.type === "started") {
        status.textContent =
          "Running · recording real system calls. Click the terminal to interact.";
      }
      if (data.type === "terminal") {
        output.push(data.data);
        terminal.write(
          Uint8Array.from(atob(data.data), (char) => char.charCodeAt(0)),
        );
      }
      if (data.type === "events") {
        events.push(...data.events);
        if (follow) selected = events.length - 1;
        queueDraw();
      }
      if (data.type === "exit") {
        running = false;
        lastExitCode = data.code;
        if (persistWorkspace && data.workspace) {
          workspaceFiles = cloneFiles(data.workspace);
          if (!workspaceFiles.some((f) => f.name === selectedWorkspaceFile)) {
            selectedWorkspaceFile = workspaceFiles[0]?.name ?? "";
          }
        }
        status.textContent = `Exited ${data.code} · ${data.reason} ${events.length} events recorded.`;
        connectionState();
        queueDraw();
      }
      if (data.type === "error") {
        running = false;
        status.textContent = data.message;
        connectionState();
      }
    };
    socket.onclose = () => {
      running = false;
      connectionState();
      if (!imported)
        status.textContent =
          "Runtime disconnected. Reload to reconnect. Recorded events remain inspectable.";
    };
    socket.onerror = () => {
      status.textContent =
        "Could not connect to the local runtime. Start with npm run dev.";
    };
  } catch (error) {
    status.textContent = error instanceof Error ? error.message : String(error);
  }
  const cleanup = () => {
    disposed = true;
    cancelAnimationFrame(raf);
    resize.disconnect();
    socket?.close();
    terminal.dispose();
    worldView.dispose();
  };
  window.addEventListener("beforeunload", cleanup, { once: true });
  return cleanup;
}
