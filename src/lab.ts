import "./style.css";
import {
  Playback,
  advance,
  forkHere,
  freshSession,
  revokeRead,
  start,
} from "./session/session.ts";
import { render } from "./ui/render.ts";

let session = freshSession();
let command = "cat hello.txt";
let error = "";
const app = document.querySelector<HTMLDivElement>("#app")!;
const playback = new Playback(
  () => session,
  (next) => {
    session = next;
    paint();
  },
);

function paint() {
  const focused = document.activeElement?.id;
  app.innerHTML = render(session, playback.playing, command, error);
  if (focused) document.getElementById(focused)?.focus({ preventScroll: true });
}

app.addEventListener("input", (event) => {
  if (event.target instanceof HTMLInputElement && event.target.id === "command")
    command = event.target.value;
});
app.addEventListener("submit", (event) => {
  event.preventDefault();
  if (session.started) return;
  if (command.trim() !== "cat hello.txt") {
    error =
      "This experiment supports cat hello.txt. Try that command to inspect its permission check.";
    paint();
    return;
  }
  error = "";
  session = start(session, command);
  paint();
  document.getElementById("fork")?.focus({ preventScroll: true });
});
app.addEventListener("click", (event) => {
  const target = (event.target as HTMLElement).closest<HTMLButtonElement>(
    "button",
  );
  if (!target || target.disabled || target.type === "submit") return;
  switch (target.id) {
    case "reset":
      playback.stop();
      session = freshSession();
      command = "cat hello.txt";
      error = "";
      break;
    case "fork":
      playback.stop();
      session = forkHere(session);
      break;
    case "revoke":
      playback.stop();
      session = revokeRead(session);
      break;
    case "step":
      playback.stop();
      session = advance(session);
      break;
    case "play":
      if (playback.playing) playback.stop();
      else playback.play();
      break;
    case "inspect-divergence":
      playback.stop();
      session = {
        ...session,
        original: { ...session.original, selected: session.divergence!.index },
        fork: { ...session.fork!, selected: session.divergence!.index },
      };
      break;
    case "live-original":
      session = {
        ...session,
        original: { ...session.original, selected: null },
      };
      break;
    case "live-fork":
      session = { ...session, fork: { ...session.fork!, selected: null } };
      break;
    default: {
      const run = target.dataset.run;
      if (run === "original" || run === "fork") {
        playback.stop();
        session = {
          ...session,
          [run]: { ...session[run]!, selected: Number(target.dataset.index) },
        };
      }
    }
  }
  paint();
  if (target.id === "fork")
    document.getElementById("revoke")?.focus({ preventScroll: true });
  if (target.id === "revoke")
    document.getElementById("step")?.focus({ preventScroll: true });
  if (target.id === "reset")
    document.getElementById("command")?.focus({ preventScroll: true });
});
paint();
