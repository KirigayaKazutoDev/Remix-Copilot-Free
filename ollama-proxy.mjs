import http from "node:http";

const TARGET_HOST = "127.0.0.1";
const TARGET_PORT = 11434;
const LISTEN_PORT = 11435;

const server = http.createServer((req, res) => {
    // Header setzen, die Electron/Chromium für Private Network Access (PNA) verlangt
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Private-Network", "true");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", req.headers["access-control-request-headers"] || "*");

    // Preflight-Anfragen (OPTIONS) sofort positiv beantworten
    if (req.method === "OPTIONS") {
        res.writeHead(204);
        res.end();
        return;
    }

    // Alle anderen Anfragen 1:1 an Ollama (11434) durchreichen
    const proxyReq = http.request(
        {
            hostname: TARGET_HOST,
            port: TARGET_PORT,
            path: req.url,
            method: req.method,
            headers: { ...req.headers, host: `${TARGET_HOST}:${TARGET_PORT}` },
        },
        (proxyRes) => {
            // Eventuelle doppelte CORS-Header von Ollama überschreiben
            const headers = { ...proxyRes.headers };
            headers["access-control-allow-origin"] = "*";
            headers["access-control-allow-private-network"] = "true";

            res.writeHead(proxyRes.statusCode || 200, headers);
            proxyRes.pipe(res, { end: true });
        }
    );

    proxyReq.on("error", (err) => {
        res.writeHead(502, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "Ollama auf 11434 nicht erreichbar", details: err.message }));
    });

    req.pipe(proxyReq, { end: true });
});

server.listen(LISTEN_PORT, "127.0.0.1", () => {
    console.log(`Ollama-PNA-Proxy läuft auf http://127.0.0.1:${LISTEN_PORT} -> 11434`);
});