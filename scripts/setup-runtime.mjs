import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { resolve, join } from "node:path";
import { availableParallelism } from "node:os";

const runtime = resolve(".runtime");
const prefix = join(runtime, "tools");
if (process.platform !== "linux")
  throw new Error("The real command runtime currently requires Linux.");
for (const binary of ["bwrap", "python3", "make", "cc", "tar"]) {
  if (spawnSync("which", [binary]).status !== 0)
    throw new Error(
      `Missing ${binary}. Install the prerequisite listed in README.md.`,
    );
}
if (existsSync(join(prefix, "bin/strace")) || existsSync("/usr/bin/strace")) {
  console.log("strace is ready. Start with npm run dev.");
} else {
  const version = "7.3";
  const sha256 =
    "529634c40910895a9a1f3c5c1e65da2ca9ed72fb158dfc4bcc89efdf05e39b72";
  const archive = join(runtime, `strace-${version}.tar.xz`);
  mkdirSync(runtime, { recursive: true });
  console.log("Downloading the pinned official strace source release…");
  const response = await fetch(
    `https://github.com/strace/strace/releases/download/v${version}/strace-${version}.tar.xz`,
  );
  if (!response.ok) throw new Error(`Download failed: ${response.status}`);
  writeFileSync(archive, new Uint8Array(await response.arrayBuffer()));
  if (
    createHash("sha256").update(readFileSync(archive)).digest("hex") !== sha256
  )
    throw new Error("strace archive checksum mismatch.");
  execFileSync("tar", ["-xJf", archive, "-C", runtime], { stdio: "inherit" });
  const build = join(runtime, "build");
  mkdirSync(build, { recursive: true });
  execFileSync(
    join(runtime, `strace-${version}/configure`),
    [
      "--enable-mpers=no",
      "--with-libunwind=no",
      "--with-libdw=no",
      `--prefix=${prefix}`,
    ],
    { cwd: build, stdio: "inherit" },
  );
  execFileSync("make", [`-j${Math.min(4, availableParallelism())}`], {
    cwd: build,
    stdio: "inherit",
  });
  execFileSync("make", ["install"], { cwd: build, stdio: "inherit" });
  console.log("Runtime ready. Start with npm run dev.");
}
