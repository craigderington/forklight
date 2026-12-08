# Walk-Inside Computer

A local browser experiment in Unix file permissions. Pause just before `open()`, fork the entire modeled computer, and clear the owner-read bit in the fork. The two `open()` results reveal the first execution divergence.

This runs a deterministic teaching model, not a real kernel, emulator, shell, or executable. It has one command, one in-memory file, and no backend or external services. It never executes host commands or reads host files.

## Run locally

Requires Node.js 22.18+ (or a newer release with native TypeScript type stripping) and npm.

```sh
npm install
npm run dev
```

Open the local URL printed by Vite. Enter `cat hello.txt` or click **Run demo**, then **Fork here**, **Revoke owner read**, and **Step both**. The comparison pins `fd 3` versus `EACCES`. **Play both** completes the experiment. Leave the fork unchanged to see **No divergence**, or continue the original without forking.

Timeline buttons inspect saved snapshots. Terminal output always shows the live run and keeps stdout and stderr separate. **Reset** cancels pending playback and restores the initial fixture and command.

## Verify

```sh
npm test
npm run typecheck
npm run build
```

The tests cover the pre-open breakpoint, immutable checkpoint and branch isolation, permission outcomes, first divergence, an unedited control, descriptor offsets and EOF, reads after mode changes, the shorter finished branch, manual/playback equivalence, and cancellation of queued playback on reset.

With the `agent-browser` CLI and Chromium installed, keep the dev server running and run the automated browser smoke test in a second terminal:

```sh
npm run test:browser
# If Vite selected a different port:
BASE_URL=http://127.0.0.1:5174/ npm run test:browser
```

This checks the keyboard-only opening sequence, breakpoint and fork isolation, pinned divergence, visible byte transfers, exact terminal output and exit codes, historical inspection, 390px and 320px layouts, the unedited control, playback reset, unsupported input, and continuation without forking. Screenshots go to ignored `.browser-artifacts/`.

The production bundle is generated in ignored `dist/`. Use `npm run preview` to inspect it locally after building.

## Structure

- `src/machine/runtime.ts`: fixture, pure single-instruction transition, trace events.
- `src/session/session.ts`: breakpoint, state copying, intervention, paired stepping, pinned divergence, playback scheduling.
- `src/ui/render.ts`: spatial machine view, comparison, terminal, trace and inspector.
- `src/main.ts`: browser event handling and render updates.
- `tests/`: runtime and session tests using Node's built-in test runner.

## Deliberate limits

Only `cat hello.txt` is supported, with surrounding whitespace trimmed. The non-root child's effective UID is 1000, matching the file owner. Only the owner's read bit decides this fixture's open; group and other permissions cannot substitute. Path traversal, directory checks, groups, privilege overrides, general shell syntax, persistence, and real OS execution are outside this experiment. Run forks are copies of the teaching machine, not Unix `fork()` syscalls. Edits are allowed only before the first paired step. Logical event IDs and execution do not depend on timers; playback merely schedules the same step operation.
