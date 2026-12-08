import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import "./style.css";
import { escape } from "../ui/render.ts";
import { inspect, describe } from "./inspect.ts";
import type { Category, ServerMessage, Syscall } from "./types.ts";
import { mountWorld } from "../world/view.ts";
import { isStoryEvent } from "../world/model.ts";

const eventTitle = (event: Syscall) =>
  event.name === "process_exit" ? "Process exit" : `${escape(event.name)}()`;

const categoryLabels: Record<Category, string> = {
  process: "Processes",
  files: "Files",
  io: "I/O",
  memory: "Memory",
  network: "Network",
  other: "Other",
};
export async function mountLive(app: HTMLElement) {
  app.innerHTML = `<div class="live-page"><header class="masthead"><a class="wordmark" href="./"><span class="logo">⌘</span> WALK-INSIDE COMPUTER</a><nav aria-label="Experiments"><a href="#live" aria-current="page">Real commands</a><a href="#lab">Permission lab ↗</a></nav><span class="local-label"><i></i> LOCAL LINUX</span></header>
    <main><section class="live-intro"><div><span class="eyebrow">FOLLOW A COMMAND INTO THE MACHINE</span><h1>Step inside.<br><em>Follow the command.</em></h1><p>Walk through a computer built from your real command. Follow a process, watch bytes travel, and replay the story.</p></div><div class="runtime-card"><span class="eyebrow">INSIDE THIS COMPUTER</span><strong>Real Bash. Real processes.</strong><p>A fresh sandbox for each run, with installed Linux programs, a writable <code>/work</code> directory, and an interactive terminal.</p><p class="runtime-limits">Home files & network are isolated · 60 seconds per run</p></div></section>
    <form id="live-command-form" class="live-command-form"><label for="live-command">Terminal command</label><div class="live-command-row"><span aria-hidden="true">$</span><input id="live-command" autocomplete="off" spellcheck="false" value="cat hello.txt" aria-describedby="live-command-help"/><button id="live-run" class="primary" type="submit" disabled>Run command ↵</button><button id="live-stop" type="button" disabled>Stop</button></div><div id="live-command-help">Bash syntax works: pipelines, redirects, loops, and installed programs. Try <code>bash</code> for an interactive shell.</div><div class="command-examples" role="group" aria-label="Example commands"><button type="button" data-command="cat hello.txt">Read a file</button><button type="button" data-command="cat numbers.txt | sort | wc -l">Follow a pipeline</button><button type="button" data-command="python3 -c 'print(sum(range(100)))'">Run Python</button><button type="button" data-command="printf 'new file\n' > note.txt; cat note.txt">Write, then read</button><button type="button" data-command="bash">Open a shell</button></div></form>
    <section class="live-toolbar" aria-label="Trace controls"><span id="live-status" role="status">Connecting to the local runtime…</span><div><button id="live-first" type="button" disabled>First event</button><button id="live-follow" type="button">Pause view</button><button id="live-step" type="button" disabled>Next event →</button><button id="live-export" type="button" disabled>Save trace ↓</button></div></section>
    <div id="computer-world"></div>
    <div class="live-grid"><section class="live-terminal-card" aria-label="Interactive terminal"><header><span id="live-terminal-kind" class="eyebrow">TERMINAL / REAL PTY</span><span id="live-terminal-note">stdout + stderr share this terminal</span></header><div id="live-terminal"></div><p>Click the terminal to type. Enter sends input; Ctrl+C interrupts the command. Changes stay within this run.</p></section><section id="live-machine" class="live-machine" aria-label="Observed computer"></section></div>
    <section class="live-trace-area"><header><div><span class="eyebrow">SYSTEM CALL RECORDING</span><h2>Every crossing has a reason.</h2></div><label>Show <select id="live-filter"><option value="all">All system calls</option>${Object.entries(
      categoryLabels,
    )
      .map(([value, label]) => `<option value="${value}">${label}</option>`)
      .join(
        "",
      )}<option value="errors">Errors only</option></select></label></header><label class="live-scrub" for="live-scrub">Inspect event<input id="live-scrub" type="range" min="1" max="1" value="1" disabled/><output id="live-scrub-value">0 / 0</output></label><div class="trace-explainer">Pausing and stepping inspect the recording. Commands keep running until they exit or you press Stop. Scheduling and PIDs vary between runs.</div><div class="live-trace-grid"><div><label class="story-toggle"><input id="live-story" type="checkbox" checked/> Command story · group routine setup calls</label><div id="live-story-summary" class="story-summary"></div><div id="live-events" class="live-events" role="group" aria-label="Recorded system calls"></div></div><aside id="live-inspector" class="live-inspector" aria-label="System call inspector"></aside></div></section></main><footer><span>REAL EXECUTION. OBSERVED AT THE KERNEL BOUNDARY.</span><span>Linux sandbox · Local connection · Recorded inspection</span></footer></div>`;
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
  let output: string[] = [],
    lastCommand = "",
    raf = 0,
    disposed = false;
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
  const selectedEvent = () => events[selected];
  function draw() {
    raf = 0;
    element<HTMLButtonElement>("live-follow").textContent = follow
      ? "Pause view"
      : "Follow live";
    element<HTMLButtonElement>("live-step").disabled =
      selected >= events.length - 1 || events.length === 0;
    element<HTMLButtonElement>("live-export").disabled = !events.length;
    element<HTMLButtonElement>("live-first").disabled = !events.length;
    const scrub = element<HTMLInputElement>("live-scrub");
    scrub.disabled = !events.length;
    scrub.max = String(Math.max(1, events.length));
    scrub.value = String(selected + 1);
    element("live-scrub-value").textContent =
      `${selected + 1} / ${events.length}`;
    const focusedEvent = (document.activeElement as HTMLElement | null)?.dataset
      .event;
    const event = selectedEvent();
    const memoryCalls = events
      .slice(0, selected + 1)
      .filter((event) => event.category === "memory");
    const mappingCount = memoryCalls.filter(
      (event) => event.name === "mmap",
    ).length;
    const observed = inspect(events.slice(0, selected + 1));
    const process = observed.processes.find(
      (process) => process.pid === event?.pid,
    );
    const route = !event
      ? "Process → Kernel → Resource"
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
      `<div class="observed-heading"><span class="eyebrow">${follow ? "FOLLOWING THE RECORDING" : "INSPECTING HISTORY"}</span><span>${events.length ? `Event ${selected + 1} / ${events.length}` : "Waiting for execution"}</span></div><div class="observed-places"><section class="observed-process ${event?.category === "process" ? "lit" : ""}"><span class="eyebrow">01 / PROCESSES</span><div class="process-tree">${observed.processes.length ? observed.processes.map((item) => `<div class="${item.pid === event?.pid ? "current-process" : ""}"><strong>${item.parent ? "↳ " : ""}${escape(item.name === "process_exit" ? "exit status" : item.name)}</strong><code>PID ${item.pid}${item.parent ? ` ← ${item.parent}` : ""}</code><small>${escape(item.state)}</small></div>`).join("") : "<p>The shell and its children will appear here.</p>"}</div></section><section class="observed-kernel lit"><span class="eyebrow">02 / KERNEL</span><h3>${event ? eventTitle(event) : "A boundary, made visible."}</h3><p>${event ? (event.name === "process_exit" ? "Linux reports that this process has ended." : `PID ${event.pid} asks Linux to act.`) : "Real calls will appear as your command executes."}</p><code class="observed-result ${event?.error ? "error-result" : ""}">${escape(event?.result || "Return value pending")}</code></section><div class="observed-route">${escape(route)}<small>${follow ? "Latest observed event" : "Saved observation · command execution continues"}</small></div><section class="observed-files ${event?.category === "files" ? "lit" : ""}"><span class="eyebrow">03 / FILES & DESCRIPTORS</span><div class="observed-paths">${
        paths.length
          ? paths
              .slice(-6)
              .map(
                ([path, value]) =>
                  `<div><code>${escape(path)}</code><small class="${value.error ? "error-result" : ""}">${escape(value.operation)} → ${escape(value.result)}</small></div>`,
              )
              .join("")
          : "<p>Each run starts with hello.txt and numbers.txt in /work.</p>"
      }</div>${process ? `<details><summary>PID ${process.pid} · ${process.fds.size} last observed descriptors</summary>${[...process.fds].map(([fd, target]) => `<div class="observed-fd"><code>${fd}</code><span>${escape(target)}</span></div>`).join("")}</details>` : ""}</section><section class="observed-memory ${event?.category === "memory" ? "lit" : ""}"><span class="eyebrow">04 / VIRTUAL MEMORY</span><h3>${memoryCalls.length}<small>mapping calls observed</small></h3><p>${event?.category === "memory" ? escape(`${event.name} → ${event.result}`) : "Watch programs map libraries, grow memory, and release regions."}</p><div class="memory-blocks" aria-hidden="true">${Array.from({ length: 18 }, (_, index) => `<i class="${index < Math.min(18, mappingCount) ? "used" : ""}"></i>`).join("")}</div><small>Symbolic activity indicator, not a memory dump.</small></section></div>`;
    worldView.update();
    const storyCount = events.filter(isStoryEvent).length;
    element("live-story-summary").textContent = story
      ? `${storyCount} story events · ${events.length - storyCount} routine setup and system events grouped. Uncheck to see every call. The selected event is always shown.`
      : `${events.length} raw observations · no events grouped.`;
    const shown = events.filter(
      (item) =>
        (filter === "all" ||
          (filter === "errors" ? item.error : item.category === filter)) &&
        (!story || isStoryEvent(item) || item.id === event?.id),
    );
    let rows = shown.slice(-100);
    if (!follow && event && shown.includes(event)) {
      const index = shown.indexOf(event);
      rows = shown.slice(Math.max(0, index - 40), index + 60);
    }
    element("live-events").innerHTML =
      `<div class="event-count">${shown.length} matching events · showing ${rows.length}${!follow ? " around selection" : " most recent"}${events.length ? ` · ${events.length} total` : ""}</div>${rows.length ? rows.map((item) => `<button type="button" data-event="${item.id}" aria-pressed="${item.id === event?.id}" class="syscall-row ${item.error ? "syscall-error" : ""} ${item.id === event?.id ? "chosen" : ""}"><span>${String(item.id).padStart(3, "0")}</span><code>${item.pid}</code><strong>${escape(item.name === "process_exit" ? "exit status" : item.name)}</strong><code>${escape(item.result)}</code></button>`).join("") : '<p class="no-events">Run a command to see its actual system calls. Startup includes library loading and other setup.</p>'}`;
    if (follow) {
      const list = element("live-events");
      list.scrollTop = list.scrollHeight;
    }
    element("live-inspector").innerHTML = event
      ? `<span class="eyebrow">EVENT ${event.id} / PID ${event.pid} / ${categoryLabels[event.category].toUpperCase()}</span><h3>${eventTitle(event)}</h3><p>${describe(event)}</p><dl><dt>Arguments</dt><dd>${escape(event.args || "(none)")}</dd><dt>Return value</dt><dd class="${event.error ? "error-result" : ""}">${escape(event.result)}</dd></dl><details open><summary>Raw strace observation</summary><pre>${escape(event.raw)}</pre></details><p class="observation-note">Arguments are decoded by strace and strings are capped at 160 bytes. This is a completed-call observation, not an instruction-by-instruction debugger.</p>`
      : '<span class="eyebrow">INSPECTOR</span><h3>Follow the first request.</h3><p>Select a recorded call to inspect its PID, arguments, actual result, and place in the computer.</p>';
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
    get: () => ({ events, selected, running, command: lastCommand }),
    select(index) {
      follow = false;
      selected = index;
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
    runButton.disabled = running || socket?.readyState !== WebSocket.OPEN;
    stopButton.disabled = !running;
    commandInput.disabled = running;
  };
  element("live-command-form").addEventListener("submit", (event) => {
    event.preventDefault();
    if (running || runButton.disabled) return;
    if (!commandInput.value.trim()) {
      status.textContent = "Enter a shell command to run.";
      return;
    }
    worldView.newRun();
    element("live-terminal-kind").textContent = "TERMINAL / REAL PTY";
    element("live-terminal-note").textContent =
      "stdout + stderr share this terminal";
    imported = false;
    lastCommand = commandInput.value;
    events = [];
    output = [];
    selected = -1;
    follow = true;
    running = true;
    terminal.reset();
    connectionState();
    status.textContent = "Starting an isolated command…";
    send({
      type: "run",
      command: lastCommand,
      cols: terminal.cols,
      rows: terminal.rows,
    });
    queueDraw();
    element("world-stage").scrollIntoView({ block: "center" });
    terminal.focus();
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
      if (follow) selected = events.length - 1;
      queueDraw();
    }
    if (target.id === "live-step" && selected < events.length - 1) {
      worldView.pause();
      follow = false;
      selected++;
      queueDraw();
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
