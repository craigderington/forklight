import type { WorkspaceFile } from "./types.ts";
import { escape } from "../ui/render.ts";

export function formatOctalMode(mode: number): string {
  return `0${(mode & 0o777).toString(8).padStart(3, "0")}`;
}

export function formatSymbolicMode(mode: number): string {
  const bits = [0o400, 0o200, 0o100, 0o040, 0o020, 0o010, 0o004, 0o002, 0o001];
  const chars = ["r", "w", "x", "r", "w", "x", "r", "w", "x"];
  return bits.map((bit, i) => ((mode & bit) !== 0 ? chars[i] : "-")).join("");
}

export function isValidWorkspaceName(name: string): boolean {
  return /^[A-Za-z0-9._-]{1,64}$/.test(name) && name !== "." && name !== "..";
}

export function renderWorkspacePanel(
  files: WorkspaceFile[],
  selectedName: string,
  persistAfterRun: boolean,
  disabled: boolean,
): string {
  const current = files.find((f) => f.name === selectedName) ?? files[0] ?? null;
  const listHtml = files
    .map(
      (file) =>
        `<div class="ws-file-item ${current?.name === file.name ? "is-selected" : ""}">
          <button type="button" class="ws-file-select" data-ws-select="${escape(file.name)}">
            <strong>${escape(file.name)}</strong>
            <code>${formatOctalMode(file.mode)} ${formatSymbolicMode(file.mode)}</code>
            <small>${new TextEncoder().encode(file.content).length} B</small>
          </button>
          <button type="button" class="ws-file-delete" data-ws-delete="${escape(file.name)}" aria-label="Delete ${escape(file.name)}" ${disabled ? "disabled" : ""}>×</button>
        </div>`,
    )
    .join("");

  const permBits: [string, number][] = [
    ["Owner r", 0o400],
    ["Owner w", 0o200],
    ["Owner x", 0o100],
    ["Group r", 0o040],
    ["Group w", 0o020],
    ["Other r", 0o004],
  ];

  const editorHtml = current
    ? `<div class="ws-editor">
        <div class="ws-editor-head">
          <code>/work/${escape(current.name)}</code>
          <span class="ws-mode-pill">${formatOctalMode(current.mode)} · ${formatSymbolicMode(current.mode)}</span>
        </div>
        <div class="ws-perms" role="group" aria-label="File permissions for ${escape(current.name)}">
          ${permBits
            .map(
              ([label, bit]) =>
                `<label class="ws-perm-toggle"><input type="checkbox" data-ws-bit="${bit}" ${(current.mode & bit) !== 0 ? "checked" : ""} ${disabled ? "disabled" : ""}/> ${label}</label>`,
            )
            .join("")}
        </div>
        <div class="ws-presets">
          <button type="button" data-ws-preset="${0o644}" ${disabled ? "disabled" : ""}>0644 (normal)</button>
          <button type="button" data-ws-preset="${0o244}" ${disabled ? "disabled" : ""}>0244 (no owner read)</button>
          <button type="button" data-ws-preset="${0o755}" ${disabled ? "disabled" : ""}>0755 (executable)</button>
        </div>
        <textarea id="ws-content" rows="4" spellcheck="false" aria-label="Contents of ${escape(current.name)}" ${disabled ? "disabled" : ""}>${escape(current.content)}</textarea>
      </div>`
    : `<p class="ws-empty">Workspace is empty. Add a file or reset defaults.</p>`;

  return `<div class="ws-top">
      <div class="ws-new-file">
        <input id="ws-new-name" type="text" placeholder="new-file.txt" aria-label="New file name" ${disabled ? "disabled" : ""}/>
        <button id="ws-add-file" type="button" ${disabled ? "disabled" : ""}>+ Add file</button>
        <button id="ws-reset" type="button" ${disabled ? "disabled" : ""}>Reset defaults</button>
      </div>
      <label class="ws-persist"><input id="ws-persist-toggle" type="checkbox" ${persistAfterRun ? "checked" : ""}/> Keep /work changes across runs</label>
    </div>
    <div class="ws-grid">
      <div class="ws-file-list" role="list">${listHtml}</div>
      ${editorHtml}
    </div>`;
}
