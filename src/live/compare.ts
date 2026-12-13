import { compareRuns } from "../world/diff.ts";
import type { CapturedRun } from "../world/diff.ts";
import { formatDuration } from "./inspect.ts";
import type { FaultInjection, InjectableError, InjectableSyscall } from "./types.ts";
import { escape } from "../ui/render.ts";

export const INJECTABLE_SYSCALLS: InjectableSyscall[] = [
  "openat",
  "read",
  "write",
  "mmap",
  "clone",
  "socket",
];

export function defaultErrorForSyscall(
  syscall: InjectableSyscall,
): InjectableError {
  switch (syscall) {
    case "openat":
      return "EACCES";
    case "read":
      return "EIO";
    case "write":
      return "ENOSPC";
    case "mmap":
      return "ENOMEM";
    case "clone":
    case "socket":
      return "EPERM";
  }
}

export function formatFaultBadge(fault: FaultInjection | null | undefined): string {
  if (!fault) return "Normal execution";
  const parts: string[] = [fault.syscall];
  if (fault.error) parts.push(fault.error);
  if (fault.delayMs) parts.push(`+${fault.delayMs}ms`);
  if (fault.when) parts.push(`when=${fault.when}`);
  return `Inject: ${parts.join(" · ")}`;
}

export function renderComparison(
  baseline: CapturedRun | null,
  current: CapturedRun,
  viewingBaseline: boolean,
  storyOnly: boolean,
): string {
  if (!baseline) return "";
  const diff = compareRuns(baseline, current, storyOnly);
  const { summary, firstDivergence } = diff;
  const deltaUs = summary.rightDurationUs - summary.leftDurationUs;
  const deltaSign = deltaUs >= 0 ? "+" : "-";
  const banner = diff.identical
    ? `<div class="compare-banner compare-identical"><strong>No behavioral divergence</strong><span>All ${diff.sharedPrefixLength} normalized ${storyOnly ? "story" : "trace"} events matched (ignoring PIDs, pipe IDs, and hex addresses).</span></div>`
    : `<div class="compare-banner compare-diverged"><strong>First divergence pinned at step ${firstDivergence!.step}</strong><span>${escape(firstDivergence!.reason)}</span></div>`;

  const rowsHtml = diff.alignedRows
    .map((row) => {
      const leftCell = row.left
        ? `<button type="button" class="compare-cell ${row.left.error ? "cell-err" : ""}" data-compare-side="baseline" data-compare-index="${row.left.eventIndex}"><code>${escape(row.left.actor)}</code> <strong>${escape(row.left.operation)}</strong> <span>${escape(row.left.target)}</span> <em>${escape(row.left.outcome)}</em></button>`
        : `<div class="compare-cell compare-empty">—</div>`;
      const rightCell = row.right
        ? `<button type="button" class="compare-cell ${row.right.error ? "cell-err" : ""}" data-compare-side="current" data-compare-index="${row.right.eventIndex}"><code>${escape(row.right.actor)}</code> <strong>${escape(row.right.operation)}</strong> <span>${escape(row.right.target)}</span> <em>${escape(row.right.outcome)}</em></button>`
        : `<div class="compare-cell compare-empty">—</div>`;
      return `<div class="compare-row ${row.isFirstDivergence ? "first-divergence" : row.diverged ? "row-diverged" : ""}"><span class="compare-step">${row.isFirstDivergence ? "★ " : ""}${row.step}</span>${leftCell}${rightCell}</div>`;
    })
    .join("");

  return `<header class="compare-header">
    <div>
      <span class="eyebrow">COUNTERFACTUAL / REAL TRACE COMPARISON</span>
      <h2>Compare two real Linux runs.</h2>
    </div>
    <div class="compare-actions">
      <button type="button" id="compare-view-baseline" aria-pressed="${viewingBaseline}">View Run A in 3D</button>
      <button type="button" id="compare-view-current" aria-pressed="${!viewingBaseline}">View Run B in 3D</button>
      <button type="button" id="compare-swap">Swap A ⇄ B</button>
      <button type="button" id="compare-clear">Clear</button>
    </div>
  </header>
  <div class="compare-runs-meta">
    <div class="compare-run-card ${viewingBaseline ? "is-viewing" : ""}">
      <span class="eyebrow">RUN A · BASELINE</span>
      <code>${escape(baseline.command || "(empty)")}</code>
      <small>${escape(formatFaultBadge(baseline.fault))} · Exit ${summary.leftExit ?? "?"} · ${summary.leftStory} story / ${summary.leftTotal} total · ${summary.leftErrors} errors · ${escape(formatDuration(summary.leftDurationUs))}</small>
    </div>
    <div class="compare-run-card ${!viewingBaseline ? "is-viewing" : ""}">
      <span class="eyebrow">RUN B · COMPARISON</span>
      <code>${escape(current.command || "(empty)")}</code>
      <small>${escape(formatFaultBadge(current.fault))} · Exit ${summary.rightExit ?? "?"} · ${summary.rightStory} story / ${summary.rightTotal} total · ${summary.rightErrors} errors · ${escape(formatDuration(summary.rightDurationUs))} (${deltaSign}${escape(formatDuration(Math.abs(deltaUs)))})</small>
    </div>
  </div>
  ${banner}
  <div class="compare-table" role="region" aria-label="Aligned syscall comparison">
    <div class="compare-table-head"><span>#</span><span>Run A · Baseline</span><span>Run B · Comparison</span></div>
    ${rowsHtml || '<p class="compare-empty-msg">Run a second command (or inject a fault) to compare traces side by side.</p>'}
  </div>
  <p class="compare-note">PIDs (P1, P2…), pipe IDs, PTY paths, and hex addresses are normalized so scheduling noise does not mask real behavioral changes. Click any step to inspect it in 3D.</p>`;
}
