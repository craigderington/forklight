# Walk-Inside Computer

Run real Linux commands in an isolated local sandbox and inspect their processes, files, descriptors, memory mapping calls, and system calls. The original deterministic permission experiment remains available under **Permission lab**.

## Start locally

Requires Linux, Node.js 22.18+ with native TypeScript stripping, npm, `bubblewrap` (`bwrap`), Python 3, and strace. The source bootstrap additionally needs a C compiler, make, tar with xz support, and internet access for the download.

```sh
npm install
npm run setup:runtime
npm run dev
```

Open **http://127.0.0.1:3400/**. If that port is occupied, use `PORT=3401 npm run dev`. The app listens only on loopback.

`setup:runtime` uses an existing `/usr/bin/strace` or builds the pinned [official strace 7.3 release](https://github.com/strace/strace/releases/tag/v7.3), with SHA-256 verification, into ignored `.runtime/tools/`. It does not install system packages. Install missing system prerequisites through your normal Linux package manager. The original permission lab can still run when the real runtime is unavailable; the live view explains which prerequisite is missing. Real execution never falls back to an unrestricted host shell.

For the built app:

```sh
npm run build
npm start
```

`npm run preview` also serves the built app with the local command runtime. Restart the dev server after changing backend files; Vite updates frontend files automatically.

## Try real commands

The default view accepts Bash command strings without a command whitelist. Programs must be installed and available inside the sandbox. Examples:

```sh
cat hello.txt
cat numbers.txt | sort | wc -l
printf 'new file\n' > note.txt; cat note.txt
python3 -c 'print(sum(range(100)))'
node -e 'console.log(2 ** 8)'
for n in 1 2 3; do printf '%s\n' "$n"; done
bash
```

Every run starts in a fresh `/work` with `hello.txt` and `numbers.txt`. Files and `cd` state persist within that run, including an interactive `bash` session, and are discarded when it ends. Click the terminal to type into a running command. Enter sends input, Ctrl+C interrupts, and **Stop** terminates the sandbox. Terminal dimensions follow the viewport. The PTY combines stdout and stderr as a normal interactive terminal does; traced `write()` calls still identify their descriptors.

Installed programs and libraries under `/usr`, `/bin`, `/lib`, and `/lib64` are mounted read-only. The user's home directory, project, credentials, host environment, host processes, and host network are not mounted or inherited. `/tmp` and the sandbox home are ephemeral. Internet commands cannot reach the network. There are no host project mounts, accounts, telemetry, or remote execution services.

The runtime currently limits a run to 60 seconds, 20,000 trace events / 8 MiB of trace data, and 1 MiB of terminal output. It limits open descriptors, process counts, core dumps and individual file size. This is a local single-user experiment using namespaces, not a full virtual machine or a service intended to run untrusted multi-user workloads. GUI programs, host services, privilege escalation, and commands needing the host's files or internet will not work as on your ordinary terminal.

## Inspect the recording

- The terminal streams real PTY output. strace follows the shell and its descendants.
- The spatial panels reconstruct observations up to the selected event. Files and descriptors show last observed information; this is not a filesystem browser or a full kernel snapshot.
- **Pause view** freezes the selected observation. The command continues to execute. **First event**, **Next event**, the event slider, and trace rows inspect the recording. **Follow live** returns to the newest observation.
- Filters show process, file, I/O, memory, network, or other calls, and errors. Errors can be ordinary program probes; an `ENOENT` event does not necessarily mean the command failed.
- The list renders at most 100 matching rows at once. The slider and step controls can reach every retained event.
- **Save trace** downloads the recorded events, original command, and raw terminal output chunks as JSON.

These are real observations, not deterministic model transitions. PIDs, addresses, scheduling and event order can change between runs. The trace parser joins interleaved unfinished/resumed calls by PID and records completed calls and exit notifications. strace truncates decoded strings to 160 bytes. CPU instructions, application variables, every memory access, and syscall-entry breakpoints are outside this view. Memory blocks are explicitly a symbolic activity indicator. The live runtime has no checkpoint forks or time travel.

## Permission lab

Open the **Permission lab** link or visit `/#lab`. This separate teaching model supports only `cat hello.txt`. Choose **Run demo → Fork here → Revoke owner read → Step both** to pin `fd 3` versus `EACCES`, then **Play both** to finish. An unchanged fork reports **No divergence**. Reset cancels playback and restores the fixture. The model is not real command execution; its stdout and stderr are stored separately.

## Verify

```sh
npm test
npm run typecheck
npm run build
```

The 15 runtime, controller, parser, and server tests cover modeled outcomes, checkpoint isolation, actual pipelines and file writes, Python, command-not-found, interactive PTY input and resize, process cancellation, fresh-run isolation, host environment and network separation, PID-aware parsing, process reconstruction, and local HTTP/WebSocket origin and token checks. Sandbox integration tests are explicitly skipped if prerequisites are missing; they ran on the development machine.

With `agent-browser` and its Chromium installed, keep the app running in another terminal:

```sh
npm run test:browser:live
npm run test:browser
# For a different port:
BASE_URL=http://127.0.0.1:3401/ npm run test:browser:live
```

The live smoke test checks actual terminal output, keyboard submission, pipeline and Python execution, interactive input, trace history, Stop, command errors, 390px and 320px viewports, and the link back to the permission lab. The original smoke test walks the full modeled counterfactual, including keyboard controls and reset during playback. Screenshots go to ignored `.browser-artifacts/`.

## Code map

- `server/`: loopback HTTP/WebSocket server, bubblewrap lifecycle, Python PTY transport, strace parser.
- `src/live/`: real-terminal UI, trace types, observed process/file reconstruction, inspector.
- `src/machine/`: pure deterministic fixture and stepper for the permission lab.
- `src/session/`: model checkpoints, forks, divergence and playback cancellation.
- `src/ui/`, `src/lab.ts`: permission lab rendering and browser controller.
- `scripts/`: optional runtime bootstrap and both browser smoke tests.
- `tests/`: Node's built-in test runner, with real sandbox integration when available.

Generated bundles, downloaded tools, builds, sessions, and screenshots are ignored by Git. No deployment is required.
