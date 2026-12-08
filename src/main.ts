import "./style.css";

window.addEventListener("hashchange", () => location.reload());
if (location.hash === "#lab") {
  void import("./lab.ts");
} else {
  const { mountLive } = await import("./live/app.ts");
  await mountLive(document.querySelector<HTMLDivElement>("#app")!);
}
