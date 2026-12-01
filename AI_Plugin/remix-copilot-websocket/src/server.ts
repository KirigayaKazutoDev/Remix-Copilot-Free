import { CopilotClient } from "@github/copilot-sdk";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { extname, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { createClient, type WS } from "@remix-project/plugin-ws";
import WebSocket from "ws";

type RemixApi = {
  getCurrentFile: () => Promise<string>;
  readFile: (path: string) => Promise<string>;
  writeFile: (path: string, content: string) => Promise<void>;
  compile: (path: string) => Promise<void>;
  getCompilationResult: () => Promise<unknown>;
};
const host = "127.0.0.1";
const httpPort = Number(process.env.HTTP_PORT ?? 3002);
const wsPort = Number(process.env.WS_PORT ?? 3003);
const root = resolve(fileURLToPath(new URL("../", import.meta.url)));
const staticRoot = resolve(root, "dist");
let remixApi: RemixApi | undefined;
let activeSocket: WebSocket | undefined;
let connected = false;
let remixFileAccess: "disconnected" | "pending" | "ready" | "no-file" | "denied" = "disconnected";
let copilot: CopilotClient | undefined;
let session: Awaited<ReturnType<CopilotClient["createSession"]>> | undefined;
let requestTail = Promise.resolve();

function json(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  response.end(JSON.stringify(body));
}

async function readJson(request: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    length += buffer.length;
    if (length > 32_768) throw new Error("Anfrage ist zu groß.");
    chunks.push(buffer);
  }
  const value: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Ungültiger JSON-Request.");
  return value as Record<string, unknown>;
}

function requireRemix(): RemixApi {
  if (!connected || !remixApi) throw new Error("Remix-WebSocket ist nicht verbunden. Plugin in Remix öffnen und erneut versuchen.");
  return remixApi;
}

async function currentFile(client: RemixApi, candidate?: unknown): Promise<string> {
  if (candidate !== undefined) {
    if (typeof candidate !== "string" || !candidate.trim()) {
      throw new Error("path muss ein nicht leerer Textwert sein.");
    }
    return candidate;
  }
  const path = await client.getCurrentFile();
  if (!path) throw new Error("In Remix ist keine Datei geöffnet.");
  return path;
}

function toolDefinitions() {
  return [
    {
      name: "read_current_file",
      description: "Liest die in Remix geöffnete Datei oder eine angegebene Datei.",
      parameters: { type: "object", properties: { path: { type: "string", description: "Optionaler Remix-Dateipfad" } } },
      handler: async (args: Record<string, unknown>) => {
        const remix = requireRemix();
        const path = await currentFile(remix, args.path);
        const content = await remix.readFile(path);
        return { path, content };
      },
    },
    {
      name: "write_file",
      description: "Schreibt Text in eine Datei im Remix-Workspace.",
      parameters: { type: "object", properties: { path: { type: "string" }, content: { type: "string" } }, required: ["path", "content"] },
      handler: async (args: Record<string, unknown>) => {
        if (typeof args.path !== "string" || !args.path.trim() || typeof args.content !== "string") {
          throw new Error("write_file benötigt path und einen Textwert content.");
        }
        await requireRemix().writeFile(args.path, args.content);
        return { path: args.path, written: true };
      },
    },
    {
      name: "compile_contract",
      description: "Kompiliert einen Solidity-Vertrag im Remix-Compiler.",
      parameters: { type: "object", properties: { path: { type: "string", description: "Optionaler Solidity-Dateipfad" } } },
      handler: async (args: Record<string, unknown>) => {
        const remix = requireRemix();
        const path = await currentFile(remix, args.path);
        if (!path.toLowerCase().endsWith(".sol")) throw new Error(`Die aktuelle Datei ist kein Solidity-Vertrag: ${path}`);
        await remix.compile(path);
        const result = await remix.getCompilationResult();
        return { path, result };
      },
    },
  ];
}

function responseText(value: unknown): string {
  if (value === undefined || value === null) {
    throw new Error("Copilot hat keine Assistant-Antwort geliefert.");
  }
  if (typeof value === "string") return value;
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    if (typeof record.content === "string") return record.content;
    if (record.data && typeof record.data === "object" && typeof (record.data as Record<string, unknown>).content === "string") {
      return (record.data as Record<string, string>).content;
    }
  }
  return JSON.stringify(value);
}

async function serveStatic(pathname: string, response: ServerResponse): Promise<void> {
  const relative = pathname === "/" ? "index.html" : decodeURIComponent(pathname).replace(/^\/+/, "");
  const target = resolve(staticRoot, relative);
  if (target !== staticRoot && !target.startsWith(staticRoot + sep)) {
    json(response, 403, { error: "Ungültiger Pfad." });
    return;
  }
  try {
    const metadata = await stat(target);
    if (!metadata.isFile()) {
      json(response, 404, { error: "Nicht gefunden." });
      return;
    }
    const type = ({ ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml" } as Record<string, string>)[extname(target)] ?? "application/octet-stream";
    response.writeHead(200, { "content-type": type, "content-length": metadata.size });
    createReadStream(target).pipe(response);
  } catch {
    json(response, 404, { error: "Begleit-UI fehlt. Zuerst npm run build ausführen." });
  }
}

async function handleHttp(request: IncomingMessage, response: ServerResponse): Promise<void> {
  const url = new URL(request.url ?? "/", `http://${host}:${httpPort}`);
  if (request.method === "GET" && url.pathname === "/api/health") {
    json(response, 200, { ok: true, remixConnected: connected, remixFileAccess });
    return;
  }
  if (request.method === "POST" && url.pathname === "/api/chat") {
    const body = await readJson(request);
    if (typeof body.prompt !== "string" || !body.prompt.trim() || body.prompt.length > 10_000) {
      json(response, 400, { error: "prompt muss zwischen 1 und 10000 Zeichen enthalten." });
      return;
    }
    if (!session) {
      json(response, 503, { error: "Copilot-Session ist nicht verfügbar. Server-Log auf Authentifizierungsfehler prüfen." });
      return;
    }
    const operation = requestTail.then(async () => {
      const result = await session!.sendAndWait({ prompt: body.prompt as string });
      json(response, 200, { answer: responseText(result) });
    });
    requestTail = operation.catch(() => undefined);
    await operation;
    return;
  }
  if (request.method === "GET") {
    await serveStatic(url.pathname, response);
    return;
  }
  json(response, 404, { error: "Route nicht gefunden." });
}

function adaptSocket(socket: WebSocket): WS {
  return {
    send(data: string) {
      if (socket.readyState !== socket.OPEN) throw new Error("Remix-WebSocket ist nicht offen.");
      socket.send(data);
    },
    on(_event: "message", callback: (event: string) => unknown) {
      socket.on("message", (data) => callback(data.toString()));
      return this;
    },
  };
}

function createCopilotClient(): CopilotClient {
  const gitHubToken = process.env.COPILOT_GITHUB_TOKEN ?? process.env.GH_TOKEN ?? process.env.GITHUB_TOKEN;
  return gitHubToken
    ? new CopilotClient({ mode: "copilot-cli", gitHubToken })
    : new CopilotClient({ mode: "copilot-cli", useLoggedInUser: true });
}

async function main(): Promise<void> {
  copilot = createCopilotClient();
  await copilot.start();
  session = await copilot.createSession({
    tools: toolDefinitions(),
    systemMessage: {
      mode: "append",
      content: [
        "For questions about the user's Remix workspace, use the provided Remix tools; the server's local filesystem is not the Remix workspace.",
        "Read project files with read_current_file before giving project-specific answers.",
        "Only use write_file when the user explicitly asks for code changes, and use compile_contract after Solidity changes.",
        "If a Remix tool reports a permission error, explain which permission was denied and ask the user to allow it in Remix.",
      ].join(" "),
    },
  });

  const defaultOrigins = [
    "https://app.remix.live",
    "https://alpha.remix.live",
    "https://remix.ethereum.org",
    "http://remix-alpha.ethereum.org",
    "file://",
  ];
  const allowedOrigins = new Set(
    (process.env.ALLOWED_ORIGINS ?? defaultOrigins.join(","))
      .split(",")
      .map((origin) => origin.trim())
      .filter(Boolean),
  );
  const websocketServer = new WebSocket.Server({
    host,
    port: wsPort,
    verifyClient: (info, done) => {
      const origin = info.origin || info.req.headers.origin || "(kein Origin-Header)";
      const allowed = allowedOrigins.has(origin);
      if (!allowed) {
        console.warn(`WebSocket-Verbindung von nicht erlaubtem Origin abgewiesen: ${origin}`);
      }
      done(allowed, 403, "WebSocket origin not allowed");
    },
  });
  websocketServer.on("connection", (socket) => {
    connected = false;
    remixFileAccess = "pending";
    activeSocket = socket;
    const current = createClient(adaptSocket(socket));
    void current.onload(() => {
      if (activeSocket === socket) {
        remixApi = {
          getCurrentFile: () => current.call("fileManager", "getCurrentFile"),
          readFile: async (path) => {
            const content = await current.call("fileManager", "readFile", path);
            if (activeSocket === socket) remixFileAccess = "ready";
            return content;
          },
          writeFile: (path, content) => current.call("fileManager", "writeFile", path, content),
          compile: (path) => current.call("solidity", "compile", path),
          getCompilationResult: () => current.call("solidity", "getCompilationResult"),
        };
        connected = true;
      }
      console.log("Remix-Plugin-WebSocket verbunden.");
      void (async () => {
        try {
          const path = await current.call("fileManager", "getCurrentFile");
          if (!path) {
            if (activeSocket === socket) remixFileAccess = "no-file";
            return;
          }
          await current.call("fileManager", "readFile", path);
          if (activeSocket === socket) remixFileAccess = "ready";
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          if (/no file selected/i.test(message)) {
            if (activeSocket === socket) remixFileAccess = "no-file";
            console.info("Remix ist verbunden, aber es ist keine Datei ausgewählt. Öffne eine Datei im Editor.");
            return;
          }
          if (activeSocket === socket) remixFileAccess = "denied";
          console.error("Remix-Dateizugriff nicht erlaubt:", error);
        }
      })();
    }).catch((error: unknown) => {
      if (activeSocket === socket) {
        connected = false;
        remixApi = undefined;
        remixFileAccess = "disconnected";
      }
      console.error("Remix-Plugin-Handshake fehlgeschlagen:", error);
    });
    socket.on("close", () => {
      if (activeSocket === socket) {
        connected = false;
        remixApi = undefined;
        activeSocket = undefined;
        remixFileAccess = "disconnected";
      }
      console.warn("Remix-WebSocket getrennt; Copilot-Tools schlagen bis zur Wiederverbindung fehl.");
    });
    socket.on("error", (error) => console.error("Remix-WebSocket-Fehler:", error));
  });
  websocketServer.on("error", (error) => console.error("WebSocket-Serverfehler:", error));

  const httpServer = createServer((request, response) => {
    void handleHttp(request, response).catch((error: unknown) => {
      console.error("HTTP-Request fehlgeschlagen:", error);
      const message = error instanceof Error ? error.message : String(error);
      const status = error instanceof SyntaxError || message === "Anfrage ist zu groß." || message === "Ungültiger JSON-Request." ? 400 : 500;
      if (!response.headersSent) json(response, status, { error: message });
      else response.destroy(error instanceof Error ? error : new Error(String(error)));
    });
  });
  httpServer.listen(httpPort, host, () => {
    console.log(`WebSocket-Plugin bereit auf ws://${host}:${wsPort}`);
    console.log(`Chat-UI bereit unter http://${host}:${httpPort}/`);
    console.log(`Erlaubte Remix-Origins: ${Array.from(allowedOrigins).join(", ")}`);
  });

  const shutdown = async () => {
    httpServer.close();
    websocketServer.close();
    await session?.disconnect();
    await copilot?.stop();
  };
  process.once("SIGINT", () => void shutdown().finally(() => process.exit(0)));
  process.once("SIGTERM", () => void shutdown().finally(() => process.exit(0)));
}

void main().catch((error: unknown) => {
  console.error("Copilot-Host konnte nicht starten:", error);
  process.exitCode = 1;
});
