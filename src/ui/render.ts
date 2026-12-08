import { decode, modeText } from "../machine/runtime.ts";
import type { Place } from "../machine/runtime.ts";
import { atBreakpoint, finished } from "../session/session.ts";
import type { Run, Session } from "../session/session.ts";

export const escape = (value: unknown) =>
  String(value).replace(
    /[&<>"']/g,
    (character) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        character
      ]!,
  );
const code = (value: unknown) => `<code>${escape(value)}</code>`;
const button = (id: string, label: string, disabled = false, style = "") =>
  `<button id="${id}" type="button" ${disabled ? "disabled" : ""} class="${style}">${label}</button>`;

function comparison(session: Session) {
  if (!session.fork) return "";
  const divergence = session.divergence;
  if (!divergence)
    return `<section class="comparison ${finished(session) ? "identical" : ""}" aria-label="Branch comparison"><span class="eyebrow">${finished(session) ? "CONTROL EXPERIMENT" : "COUNTERFACTUAL READY"}</span><h2>${finished(session) ? "No divergence" : "Same checkpoint. One possible change."}</h2><p>${finished(session) ? "Both runs executed identical events and produced the same output." : session.intervention ? "Owner read is revoked in the fork. Step both to execute open() and compare its result." : "Keep the fork unchanged for a control experiment, or revoke owner read before stepping."}</p></section>`;
  return `<section class="comparison diverged" aria-label="First divergence"><div class="comparison-heading"><span class="pin">↳</span><div><span class="eyebrow">FIRST DIVERGENCE · EVENT ${divergence.original.id} · PINNED</span><h2>One bit changes the answer.</h2></div>${button("inspect-divergence", "Inspect open() ↗", false, "quiet")}</div><div class="comparison-grid"><div><span class="comparison-label">Original</span><strong class="allowed">${escape(divergence.original.result)}</strong><span>mode ${code(divergence.original.values.mode)} · owner read ${code("1")}</span></div><div><span class="comparison-label">Fork</span><strong class="denied">${escape(divergence.fork.result)}</strong><span>mode ${code(divergence.fork.values.mode)} · owner read ${code("0")}</span></div><p>Effective UID ${code(divergence.original.values.euid)} = file owner ${code(divergence.original.values.owner)}.<br>The owner bits decide. Group and other read permissions cannot substitute.</p></div></section>`;
}

function branch(run: Run, name: "original" | "fork", session: Session) {
  const selected = run.selected ?? run.trace.length - 1;
  const entry = run.trace[selected];
  const state = entry && run.selected !== null ? entry.snapshot : run.state;
  const event = entry?.event;
  const checkpoint = run.state.pc === "open" && run.selected === null;
  const route: Place[] = checkpoint
    ? ["process", "kernel", "file"]
    : (event?.route ?? []);
  const active = (place: Place) => (route.includes(place) ? "active" : "");
  const label = name === "original" ? "Original" : "Fork";
  const live = run.selected === null;
  const permission = (state.file.mode & 0o400) !== 0;
  const divergence = session.divergence;
  const pinned = divergence ? divergence[name] : null;
  return `<article class="branch ${name}" aria-label="${label} run">
    <header class="branch-header"><div><span class="branch-dot"></span><h2>${label}</h2><span class="branch-caption">${name === "original" ? "baseline" : session.intervention ? "owner read revoked" : "unchanged copy"}</span></div><span class="state-badge">${run.state.pc === "done" ? `Exited ${run.state.process.exitCode}` : checkpoint ? "Before open()" : session.started ? "In progress" : "Ready"}</span></header>
    ${pinned ? `<div class="branch-pin">↳ First divergence · open() → <strong>${escape(pinned.result)}</strong></div>` : ""}
    ${name === "fork" ? `<div class="intervention"><div><span class="eyebrow">INTERVENTION · NOT A SYSCALL</span><p>${session.intervention ? `${code("0644")} → ${code("0244")} · fork only` : "Clear one bit. Leave everything else."}</p></div>${button("revoke", "Revoke owner read", session.pairStepped || session.intervention, "edit")}</div>` : ""}
    <div class="machine">
      <section class="place process ${active("process")}" aria-label="${label} process"><div class="place-label"><span>01 / PROCESS</span><span class="glyph">▣</span></div><h3>${state.process.status === "not started" ? "shell → cat" : "cat"}</h3><dl><div><dt>PID / effective UID</dt><dd>${state.process.pid} / <mark>1000</mark></dd></div><div><dt>State</dt><dd>${state.process.status}</dd></div><div><dt>Shell</dt><dd>${state.shell}</dd></div></dl><div class="buffer"><span>PROCESS BUFFER</span>${code(state.buffer.length ? JSON.stringify(decode(state.buffer)) : "∅ empty")}</div></section>
      <section class="place kernel ${active("kernel")}" aria-label="${label} kernel"><div class="place-label"><span>02 / KERNEL</span><span class="glyph">◇</span></div><h3>The gatekeeper</h3><div class="fd-list">${Object.entries(
        state.descriptors,
      )
        .map(
          ([fd, descriptor]) =>
            `<div><span>${code(`fd ${fd}`)}</span><span>${descriptor.target === "terminal" ? (fd === "0" ? "stdin" : fd === "1" ? "stdout" : "stderr") : `hello.txt · offset ${descriptor.offset}`}</span></div>`,
        )
        .join("")}</div></section>
      <div class="request ${checkpoint || event?.operation === "open" ? "open-request" : ""}"><span>${checkpoint ? "PAUSED BEFORE EXECUTION" : !session.started ? "NEXT REQUEST" : live ? `EVENT ${event?.id} · ${event?.actor.toUpperCase()}` : `INSPECTING EVENT ${event?.id} · HISTORY`}</span><strong>${escape(checkpoint || !session.started ? 'open("hello.txt", O_RDONLY)' : event?.request)}</strong><span class="request-result">${checkpoint || !session.started ? "Return value pending" : escape(event?.result)}</span><div class="transfer-path" role="group" aria-label="Event path">${route.map((place) => `<span>${place === "process" && (event?.operation === "read" || event?.operation === "write") ? (event?.values.stream === "stderr" ? "Process diagnostic" : "Process buffer") : place[0].toUpperCase() + place.slice(1)}</span>`).join('<b aria-hidden="true">→</b>')}${event?.values.bytes !== undefined && !checkpoint ? `<small>${event.values.bytes} bytes</small>` : ""}</div></div>
      <section class="place terminal ${active("terminal")}" aria-label="${label} terminal"><div class="place-label"><span>03 / TERMINAL</span><span>LIVE OUTPUT</span></div><div class="output-prompt">$ cat hello.txt</div><div class="stream-label">STDOUT</div><pre class="stdout">${run.state.stdout ? escape(run.state.stdout) : '<span class="empty-output">No output</span>'}</pre><div class="stream-label">STDERR</div><pre class="stderr">${run.state.stderr ? escape(run.state.stderr) : '<span class="empty-output">No output</span>'}</pre></section>
      <section class="place file ${active("file")}" aria-label="${label} file"><div class="place-label"><span>04 / FILE</span><span class="glyph">▤</span></div><h3>hello.txt <small>6 bytes</small></h3><dl><div><dt>Owner UID</dt><dd><mark>1000</mark></dd></div><div><dt>Mode</dt><dd class="file-mode">${modeText(state.file.mode)}</dd></div></dl><div class="permission-bits"><div class="owner-bit ${permission ? "set" : "clear"}"><span>OWNER</span><strong>${permission ? "r w −" : "− w −"}</strong><span>read ${permission ? "1 · allow" : "0 · deny"}</span></div><div><span>GROUP</span><strong>r − −</strong></div><div><span>OTHER</span><strong>r − −</strong></div></div><div class="file-content">CONTENTS ${code('"hello\\n"')}</div></section>
    </div>
    <section class="trace" aria-label="${label} timeline"><div class="trace-heading"><span class="eyebrow">EXECUTION TRACE</span>${button(`live-${name}`, live ? "● Following live" : "Return to live ↗", live, "live-button")}</div><div class="timeline">${run.trace.length ? run.trace.map((item, index) => `<button type="button" id="event-${name}-${index}" data-run="${name}" data-index="${index}" class="event ${index === selected ? "selected" : ""} ${index === divergence?.index ? "divergence-event" : ""}" aria-pressed="${index === selected}" aria-label="${label} event ${item.event.id}: ${item.event.operation}"><span>${String(item.event.id).padStart(2, "0")}</span>${escape(item.event.operation)}${index === divergence?.index ? " ↳" : ""}</button>`).join("") : '<p class="trace-empty">Run the command to start a trace.</p>'}</div><div class="inspector"><span class="eyebrow">${checkpoint ? "BREAKPOINT" : event ? `${escape(event.operation)} · ${live ? "LIVE" : "SNAPSHOT"}` : "INSIDE THE MODEL"}</span><p>${checkpoint ? "cat is ready to ask the kernel for the file. No open has executed, no file descriptor exists, and nothing has been printed." : event ? escape(event.explanation) : "A tiny Unix-like machine. Every visible step is computed from its current state."}</p>${
      !checkpoint && event
        ? `<dl class="event-values">${Object.entries(event.values)
            .map(
              ([key, value]) =>
                `<div><dt>${escape(key)}</dt><dd>${escape(value)}</dd></div>`,
            )
            .join("")}</dl>`
        : ""
    }${!live ? '<p class="history-note">Inspecting a saved snapshot. The live machine has not changed.</p>' : ""}</div></section>
  </article>`;
}

export function render(
  session: Session,
  playing: boolean,
  command: string,
  error: string,
) {
  const paired = !!session.fork;
  const done = finished(session);
  const status = !session.started
    ? "Start with a single command."
    : done
      ? paired
        ? session.divergence
          ? "Experiment complete. The first difference stays pinned at open()."
          : "Experiment complete. No divergence."
        : "Run complete. Reset to try a fork."
      : atBreakpoint(session)
        ? "Paused before open(). Fork this moment, or continue the original."
        : paired && !session.pairStepped
          ? "Both runs are paused. Edit the fork or continue the control experiment."
          : playing
            ? "Playing one model event at a time."
            : "Paused. Inspect the trace or take the next step.";
  return `<div class="page"><header class="masthead"><a class="wordmark" href="./"><span class="logo">⌘</span> WALK-INSIDE COMPUTER</a><a class="edition" href="#live">← Real commands</a><span class="local-label"><i></i> LOCAL MODEL</span></header>
    <main><section class="intro"><div><div class="eyebrow">A COMPUTER YOU CAN PAUSE, INSPECT & FORK</div><h1>Same command.<br><em>One bit of difference.</em></h1><p>Stop at the boundary between a process and its kernel.<br class="wide-break"> Change a permission. See exactly where the story splits.</p></div><div class="command-card"><div class="command-title"><span class="eyebrow">YOUR FIRST EXPERIMENT</span><span>01 → 02 → 03</span></div><form id="command-form"><label for="command">Terminal command</label><div class="command-input"><span aria-hidden="true">$</span><input id="command" name="command" value="${escape(command)}" spellcheck="false" autocomplete="off" ${session.started ? "disabled" : ""} aria-describedby="command-help ${error ? "command-error" : ""}"/></div><div class="command-bottom"><span id="command-help">${session.started ? "Command dispatched. Follow the machine below." : "Enter runs to the first breakpoint."}</span><button id="run" type="submit" class="primary" ${session.started ? "disabled" : ""}>Run demo <span aria-hidden="true">↵</span></button></div></form>${error ? `<p id="command-error" class="form-error" role="alert">${escape(error)}</p>` : ""}</div></section>
    <div class="model-note"><span class="info-icon">i</span><span>This is a deterministic Unix-like teaching model, not a real kernel, shell, or emulator. All files and processes live in your browser.</span></div>
    <section class="experiment-bar" aria-label="Experiment controls"><div class="experiment-status"><span class="status-light ${playing ? "playing" : ""}"></span><span id="experiment-status" role="status">${status}</span></div><div class="controls">${!paired ? button("fork", "⑂ Fork here", !atBreakpoint(session) || playing, "fork-button") : ""}${button("step", paired ? "Step both →" : "Step →", !session.started || done || playing, "secondary")}${button("play", playing ? "Pause" : paired ? "Play both ▷" : "Play ▷", !session.started || done, "primary")}${button("reset", "Reset", false, "quiet")}</div></section>
    ${comparison(session)}
    <div class="branches ${paired ? "paired" : "single"}">${branch(session.original, "original", session)}${session.fork ? branch(session.fork, "fork", session) : `<aside class="experiment-guide"><span class="eyebrow">LOOK CLOSER</span><h2>The interesting part<br>happens before<br>anything prints.</h2><ol><li><span>01</span><div><strong>Run to the boundary</strong><p>The shell starts cat. We pause just before the kernel checks permissions.</p></div></li><li><span>02</span><div><strong>Fork the moment</strong><p>Copy the entire machine. In the fork, clear the owner-read bit.</p></div></li><li><span>03</span><div><strong>Find the first difference</strong><p>Step both. Same UID, same file, different answer from open().</p></div></li></ol><div class="guide-foot">0644 <span>→</span> 0244<small>One permission bit. Two outcomes.</small></div></aside>`}</div>
    </main><footer><span>SMALL ENOUGH TO UNDERSTAND. REAL ENOUGH TO EXPLAIN.</span><span>Deterministic execution · No host access · No network</span></footer></div>`;
}
