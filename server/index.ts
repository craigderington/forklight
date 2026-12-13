import { createServer } from "node:http";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { resolve, extname, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { WebSocketServer, WebSocket } from "ws";
import {
  availability,
  runSandbox,
  validateFault,
  validateWorkspaceFiles,
} from "./sandbox.ts";
import type { ServerMessage } from "../src/live/types.ts";

export async function createAppServer({ development = false } = {}) {
  const token = randomBytes(32).toString("hex");
  const webSockets = new WebSocketServer({
    noServer: true,
    maxPayload: 512 * 1024,
  });
  let vite:
    Awaited<ReturnType<(typeof import("vite"))["createServer"]>> | undefined;
  const clients = new Set<WebSocket>();
  function trustedHost(host: string | undefined) {
    return (
      !!host &&
      /^(127\.0\.0\.1|localhost):\d+$/.test(host) &&
      Number(host.split(":")[1]) ===
        (server.address() as { port: number } | null)?.port
    );
  }
  const server = createServer((request, response) => {
    if (!trustedHost(request.headers.host)) {
      response.writeHead(403).end("Local access only.");
      return;
    }
    const url = new URL(request.url!, `http://${request.headers.host}`);
    if (url.pathname.startsWith("/api/")) {
      response.setHeader("Cache-Control", "no-store");
      const origin = request.headers.origin;
      if (
        (origin && origin !== `http://${request.headers.host}`) ||
        request.headers["sec-fetch-site"] === "cross-site"
      ) {
        response.writeHead(403).end();
        return;
      }
      if (url.pathname === "/api/session" && request.method === "GET") {
        const reason = availability();
        response.setHeader("Content-Type", "application/json");
        response.end(JSON.stringify({ token, available: !reason, reason }));
        return;
      }
      response.writeHead(404).end();
      return;
    }
    if (vite) {
      vite.middlewares(request, response);
      return;
    }
    const dist = resolve(import.meta.dirname, "../dist");
    let filename: string;
    try {
      filename = resolve(dist, "." + decodeURIComponent(url.pathname));
    } catch {
      response.writeHead(400).end();
      return;
    }
    if (!filename.startsWith(dist + sep) && filename !== dist) {
      response.writeHead(403).end();
      return;
    }
    if (!extname(filename)) filename = resolve(dist, "index.html");
    if (!existsSync(filename)) {
      response.writeHead(404).end("Build the app with npm run build.");
      return;
    }
    const type =
      (
        {
          ".html": "text/html",
          ".js": "text/javascript",
          ".css": "text/css",
          ".svg": "image/svg+xml",
        } as Record<string, string>
      )[extname(filename)] || "application/octet-stream";
    response.setHeader("Content-Type", type);
    response.end(readFileSync(filename));
  });
  server.on("upgrade", (request, socket, head) => {
    const url = new URL(
      request.url!,
      `http://${request.headers.host || "localhost"}`,
    );
    if (url.pathname !== "/api/terminal") {
      if (!development) socket.destroy();
      return;
    }
    const supplied = Buffer.from(url.searchParams.get("token") || "");
    const expected = Buffer.from(token);
    if (
      !trustedHost(request.headers.host) ||
      request.headers.origin !== `http://${request.headers.host}` ||
      supplied.length !== expected.length ||
      !timingSafeEqual(supplied, expected)
    ) {
      socket.write("HTTP/1.1 403 Forbidden\r\n\r\n");
      socket.destroy();
      return;
    }
    webSockets.handleUpgrade(request, socket, head, (client) =>
      webSockets.emit("connection", client, request),
    );
  });
  webSockets.on("connection", (client) => {
    clients.add(client);
    let run: ReturnType<typeof runSandbox> | null = null;
    const send = (message: ServerMessage) => {
      if (client.readyState === WebSocket.OPEN) {
        if (client.bufferedAmount > 4 * 1024 * 1024) {
          client.close(1008, "Client is too slow.");
          run?.stop("Client disconnected.");
        } else client.send(JSON.stringify(message));
      }
    };
    const reason = availability();
    send({ type: "ready", available: !reason, reason });
    client.on("message", (bytes) => {
      try {
        const message = JSON.parse(bytes.toString());
        const dimension = (value: unknown, fallback: number) =>
          typeof value === "number" &&
          Number.isInteger(value) &&
          value >= 2 &&
          value <= 500
            ? value
            : fallback;
        if (message.type === "run") {
          if (run) {
            send({
              type: "error",
              message: "Stop the active command before starting another.",
            });
            return;
          }
          const problem = availability();
          if (problem) {
            send({ type: "error", message: problem });
            return;
          }
          if (
            typeof message.command !== "string" ||
            !message.command.trim() ||
            message.command.length > 8192 ||
            message.command.includes("\0")
          ) {
            send({
              type: "error",
              message: "Enter a command of 1–8192 characters.",
            });
            return;
          }
          const fault = message.fault ? validateFault(message.fault) : null;
          if (message.fault && !fault) {
            send({
              type: "error",
              message: "Invalid fault injection configuration.",
            });
            return;
          }
          const files =
            message.files !== undefined
              ? validateWorkspaceFiles(message.files)
              : null;
          if (message.files !== undefined && !files) {
            send({
              type: "error",
              message:
                "Invalid workspace files (max 24 regular files, safe names, 256 KiB total).",
            });
            return;
          }
          run = runSandbox(
            message.command,
            dimension(message.cols, 90),
            dimension(message.rows, 22),
            send,
            () => {
              run = null;
            },
            { fault, files },
          );
        } else if (
          message.type === "input" &&
          typeof message.data === "string" &&
          message.data.length <= 90000
        )
          run?.input(message.data);
        else if (message.type === "resize")
          run?.resize(dimension(message.cols, 90), dimension(message.rows, 22));
        else if (message.type === "stop") run?.stop();
      } catch {
        send({ type: "error", message: "Invalid terminal request." });
      }
    });
    client.on("close", () => {
      run?.stop("Client disconnected.");
      clients.delete(client);
    });
    client.on("error", () => {
      run?.stop("Terminal connection failed.");
    });
  });
  if (development) {
    const { createServer: createViteServer } = await import("vite");
    vite = await createViteServer({
      server: { middlewareMode: true, hmr: { server } },
      appType: "spa",
    });
  }
  return {
    server,
    async close() {
      for (const client of clients) client.terminate();
      await vite?.close();
      await new Promise<void>((resolve) => webSockets.close(() => resolve()));
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  const development = process.argv.includes("--dev");
  const port = Number(process.env.PORT || 3400);
  const app = await createAppServer({ development });
  app.server.on("error", (error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
  app.server.listen(port, "127.0.0.1", () => {
    console.log(`Walk-Inside Computer: http://127.0.0.1:${port}/`);
    const reason = availability();
    if (reason) console.log(reason);
  });
  for (const signal of ["SIGINT", "SIGTERM"] as const)
    process.on(signal, () => {
      void app.close().then(() => process.exit());
    });
}
