import type { ComputerScene } from "./scene.ts";
import {
  deriveWorld,
  isStoryEvent,
  matchesPick,
  pickLabel,
  storyIndices,
} from "./model.ts";
import type { WorldPick, Zone } from "./model.ts";
import { parseRecording, StoryReplay } from "./recording.ts";
import type { Recording } from "./recording.ts";
import type { Syscall } from "../live/types.ts";
import { escape } from "../ui/render.ts";
import "./style.css";

interface State {
  events: Syscall[];
  selected: number;
  running: boolean;
  command: string;
  pickFilter: WorldPick | null;
}
export function mountWorld(
  host: HTMLElement,
  callbacks: {
    get(): State;
    select(index: number): void;
    setPickFilter(pick: WorldPick | null): void;
    loaded(recording: Recording): void;
    redraw(): void;
  },
) {
  host.innerHTML = `<section class="world-section" aria-label="Walk inside the computer"><header class="world-heading"><div><span class="eyebrow">ENTER THE MACHINE / REAL TRACE, SYMBOLIC SPACE</span><h2>A command becomes a place.</h2></div><div class="world-view-controls"><button id="world-overview" type="button">Overview</button><button id="world-walk" type="button">Walk inside ↗</button><button id="world-fullscreen" type="button">Expand ⛶</button></div></header><div class="world-stage-shell" id="world-stage-shell"><div id="world-stage" class="world-stage"></div><div class="world-camera-status"><span id="world-camera">Overview</span><span id="world-event-count">No recording yet</span></div><div class="world-caption" id="world-caption" role="status">Run a command, then replay its story to follow the action.</div><div class="world-movement" role="group" aria-label="Walk controls"><button type="button" data-move="forward" aria-label="Move forward">↑</button><button type="button" data-move="left" aria-label="Move left">←</button><button type="button" data-move="back" aria-label="Move backward">↓</button><button type="button" data-move="right" aria-label="Move right">→</button></div></div><div class="world-legend"><span class="process-key">● Processes</span><span class="kernel-key">● Kernel</span><span class="file-key">● Files</span><span class="memory-key">● Memory</span><span class="pipe-key">● Pipes</span><span class="terminal-key">● Terminal</span><small>Click any 3D object or label to jump & filter. Geometry is illustrative; IDs, calls & bytes come from the trace.</small></div><div class="world-pick-bar" id="world-pick-bar" hidden><span id="world-pick-summary"></span><div><button id="world-pick-filter" type="button">Filter trace</button><button id="world-pick-clear" type="button">Clear</button></div></div><div class="world-navigation" role="group" aria-label="Visit a place">${(["process", "kernel", "files", "memory", "terminal", "network"] as Zone[]).map((zone) => `<button type="button" data-zone="${zone}">${zone === "process" ? "Process bay" : zone[0].toUpperCase() + zone.slice(1)}</button>`).join("")}<label for="world-process">Follow process <select id="world-process"><option value="">Choose a PID</option></select></label></div><div class="world-playback"><div><button id="world-replay" type="button" class="primary" disabled>Replay command story ▷</button><button id="world-pause" type="button" disabled>Pause replay</button><label>Speed <select id="world-speed"><option value="1000">Slow</option><option value="650" selected>Normal</option><option value="250">Fast</option></select></label></div><div><button id="world-open" type="button">Open recording ↑</button><input id="world-recording-file" type="file" accept=".json,application/json" hidden/><span id="world-recording-status">Replay inspects a recording; it never runs the command again.</span></div></div><p class="world-help">Click any 3D pod, file tower, pipe, memory bank, or zone to inspect & filter · Drag to orbit · Scroll to zoom · Walk inside: drag to look, W A S D or arrows to move, Q / E for height · Escape for overview.</p></section>`;
  const element = <T extends HTMLElement>(id: string) =>
    document.getElementById(id) as T;
  const replay = new StoryReplay();
  let scene: ComputerScene | null = null,
    processSignature = "",
    activePick: WorldPick | null = null,
    disposed = false;
  void (async () => {
    try {
      const { createComputerScene } = await import("./scene.ts");
      if (disposed) return;
      scene = createComputerScene(
        element("world-stage"),
        (pick) => {
          replay.stop();
          activePick = pick;
          const state = callbacks.get();
          let matched = -1;
          for (let index = state.selected; index >= 0; index--) {
            if (matchesPick(state.events[index], pick)) {
              matched = index;
              break;
            }
          }
          if (matched === -1) {
            for (let index = state.events.length - 1; index >= 0; index--) {
              if (matchesPick(state.events[index], pick)) {
                matched = index;
                break;
              }
            }
          }
          if (matched >= 0) callbacks.select(matched);
          if (pick.kind === "process")
            element<HTMLSelectElement>("world-process").value = String(
              pick.pid,
            );
          callbacks.redraw();
        },
        (label) => {
          element("world-camera").textContent = label;
          if (!label.startsWith("Following"))
            element<HTMLSelectElement>("world-process").value = "";
        },
      );
      callbacks.redraw();
    } catch {
      if (disposed) return;
      element("world-stage").innerHTML =
        '<div class="world-unavailable"><strong>3D needs WebGL.</strong><p>The recording, replay controls, and accessible process panels below still work. Enable browser graphics acceleration to enter the interior.</p></div>';
      element("world-stage").dataset.renderer = "unavailable";
      for (const id of ["world-overview", "world-walk", "world-fullscreen"])
        element<HTMLButtonElement>(id).disabled = true;
    }
  })();
  function update() {
    const state = callbacks.get();
    const world = deriveWorld(state.events.slice(0, state.selected + 1));
    scene?.update(world);
    const event = state.events[state.selected];
    const transfer = world.transfer;
    element("world-event-count").textContent = event
      ? `EVENT ${event.id} / ${state.events.length}`
      : "No recording yet";
    element("world-caption").textContent = transfer
      ? `${transfer.title} · ${transfer.detail}${transfer.preview ? ` · “${transfer.preview}”` : ""}`
      : "Run a command, then replay its story to follow the action.";
    element("world-caption").classList.toggle("world-error", !!transfer?.error);
    element("world-caption").dataset.event = event?.name || "";
    element("world-caption").dataset.bytes = String(transfer?.bytes ?? "");
    element("world-caption").dataset.route =
      transfer?.route.map((endpoint) => endpoint.zone).join("→") || "";
    const pickBar = element("world-pick-bar");
    const displayPick = state.pickFilter || activePick;
    if (displayPick && state.events.length) {
      const count = state.events.filter((item) =>
        matchesPick(item, displayPick),
      ).length;
      const filtering =
        !!state.pickFilter &&
        JSON.stringify(state.pickFilter) === JSON.stringify(displayPick);
      pickBar.hidden = false;
      element("world-pick-summary").textContent =
        `3D Focus: ${pickLabel(displayPick)} · ${count} matching ${count === 1 ? "event" : "events"}${filtering ? " (trace filtered)" : ""}`;
      element("world-pick-filter").textContent = filtering
        ? "Show all events"
        : "Filter trace to this";
    } else {
      pickBar.hidden = true;
    }
    const signature = JSON.stringify(
      world.processes.map((process) => [process.pid, process.name]),
    );
    if (signature !== processSignature) {
      processSignature = signature;
      const select = element<HTMLSelectElement>("world-process");
      const previous = select.value;
      select.innerHTML =
        '<option value="">Choose a PID</option>' +
        world.processes
          .map(
            (process) =>
              `<option value="${process.pid}">${escape(process.name)} · PID ${process.pid}</option>`,
          )
          .join("");
      select.value = previous;
    }
    element<HTMLButtonElement>("world-replay").disabled = !storyIndices(
      state.events,
    ).length;
    element<HTMLButtonElement>("world-pause").disabled = !replay.playing;
    element("world-replay").textContent = replay.playing
      ? "Restart story ↺"
      : "Replay command story ▷";
    element<HTMLButtonElement>("world-open").disabled = state.running;
    host.dataset.replaying = String(replay.playing);
    host.dataset.storyEvents = String(state.events.filter(isStoryEvent).length);
  }
  host.addEventListener("click", (event) => {
    const button = (event.target as HTMLElement).closest<HTMLButtonElement>(
      "button",
    );
    if (!button || button.disabled) return;
    if (button.dataset.zone) {
      scene?.visit(button.dataset.zone as Zone);
      element("world-stage").scrollIntoView({ block: "center" });
    }
    if (button.dataset.move) scene?.move(button.dataset.move);
    if (button.id === "world-pick-filter") {
      const state = callbacks.get();
      const target = state.pickFilter || activePick;
      if (
        state.pickFilter &&
        target &&
        JSON.stringify(state.pickFilter) === JSON.stringify(target)
      ) {
        callbacks.setPickFilter(null);
      } else if (target) {
        callbacks.setPickFilter(target);
      }
      callbacks.redraw();
    }
    if (button.id === "world-pick-clear") {
      activePick = null;
      callbacks.setPickFilter(null);
      callbacks.redraw();
    }
    if (button.id === "world-overview") {
      scene?.overview();
      element<HTMLSelectElement>("world-process").value = "";
    }
    if (button.id === "world-walk") {
      scene?.walk();
      element("world-stage").scrollIntoView({ block: "center" });
    }
    if (button.id === "world-fullscreen") {
      const stage = element("world-stage-shell");
      if (document.fullscreenElement) void document.exitFullscreen();
      else
        void stage.requestFullscreen().catch(() => {
          element("world-recording-status").textContent =
            "Fullscreen is unavailable in this browser.";
        });
    }
    if (button.id === "world-replay") {
      element("world-stage").scrollIntoView({ block: "center" });
      replay.play(
        callbacks.get().events,
        callbacks.select,
        callbacks.redraw,
        Number(element<HTMLSelectElement>("world-speed").value),
      );
      callbacks.redraw();
    }
    if (button.id === "world-pause") {
      replay.stop();
      callbacks.redraw();
    }
    if (button.id === "world-open")
      element<HTMLInputElement>("world-recording-file").click();
  });
  element<HTMLSelectElement>("world-process").addEventListener(
    "change",
    (event) => {
      const value = (event.target as HTMLSelectElement).value;
      if (value) {
        scene?.follow(Number(value));
        element("world-stage").scrollIntoView({ block: "center" });
      } else scene?.follow(null);
    },
  );
  element<HTMLInputElement>("world-recording-file").addEventListener(
    "change",
    async (event) => {
      const input = event.target as HTMLInputElement;
      const file = input.files?.[0];
      if (!file) return;
      try {
        if (callbacks.get().running)
          throw new Error(
            "Stop the running command before opening a recording.",
          );
        if (file.size > 24 * 1024 * 1024)
          throw new Error("Choose a recording smaller than 24 MiB.");
        const recording = parseRecording(JSON.parse(await file.text()));
        if (callbacks.get().running)
          throw new Error(
            "Stop the running command before opening a recording.",
          );
        replay.stop();
        activePick = null;
        callbacks.setPickFilter(null);
        callbacks.loaded(recording);
        scene?.overview();
        element("world-recording-status").textContent =
          `Opened ${file.name}. The saved command was not executed.`;
      } catch (error) {
        element("world-recording-status").textContent =
          error instanceof Error
            ? error.message
            : "Could not open this recording.";
      } finally {
        input.value = "";
      }
    },
  );
  return {
    update,
    focusPick(pick: WorldPick) {
      activePick = pick;
      scene?.focusPick(pick);
    },
    pause() {
      replay.stop();
    },
    newRun() {
      replay.stop();
      activePick = null;
      callbacks.setPickFilter(null);
      element("world-recording-status").textContent =
        "Replay inspects a recording; it never runs the command again.";
    },
    dispose() {
      disposed = true;
      replay.stop();
      scene?.dispose();
    },
  };
}
