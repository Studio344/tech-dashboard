// `astro preview` plus the one Pages Function that readers navigate through.
//
// Astro only serves dist/, and /en/ pages are not files there: production
// builds them in web/functions/en/. Without this, reloading or going back to
// any English page in a local preview or an E2E run would be a 404. Requests
// under /en/ run the real Function; everything else is piped to Astro as is.
import { spawn } from "node:child_process";
import { createServer, request as httpRequest } from "node:http";
import { createServer as createNetServer } from "node:net";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const READY_TIMEOUT_MS = 60_000;

function requestHeaders(incoming) {
  const headers = new Headers();
  for (const [name, value] of Object.entries(incoming.headers)) {
    // Connection-level headers belong to the browser's own connection.
    if (["connection", "host", "keep-alive", "upgrade"].includes(name)) continue;
    headers.set(name, Array.isArray(value) ? value.join(", ") : value);
  }
  return headers;
}

export function createPreviewServer({ upstreamPort, onEnglishRequest }) {
  const upstreamOrigin = `http://127.0.0.1:${upstreamPort}`;
  const assets = {
    fetch: (request) => {
      const { pathname, search } = new URL(request.url);
      return fetch(`${upstreamOrigin}${pathname}${search}`, {
        headers: request.headers,
        redirect: request.redirect,
      });
    },
  };

  async function serveEnglish(incoming, outgoing) {
    const response = await onEnglishRequest({
      request: new Request(new URL(incoming.url, `http://${incoming.headers.host}`), {
        method: incoming.method,
        headers: requestHeaders(incoming),
      }),
      env: { ASSETS: assets },
    });
    const body = Buffer.from(await response.arrayBuffer());
    outgoing.writeHead(response.status, Object.fromEntries(response.headers));
    outgoing.end(body);
  }

  function pipeToAstro(incoming, outgoing) {
    const upstream = httpRequest({
      host: "127.0.0.1",
      port: upstreamPort,
      path: incoming.url,
      method: incoming.method,
      headers: incoming.headers,
      agent: false,
    }, (response) => {
      outgoing.writeHead(response.statusCode, response.headers);
      response.pipe(outgoing);
    });
    upstream.on("error", (error) => fail(outgoing, error));
    outgoing.on("close", () => upstream.destroy());
    incoming.pipe(upstream);
  }

  function fail(outgoing, error) {
    if (outgoing.destroyed) return;
    console.error("PREVIEW: request failed", error);
    if (outgoing.headersSent) {
      outgoing.destroy();
      return;
    }
    outgoing.writeHead(502, { "content-type": "text/plain; charset=utf-8" });
    outgoing.end("Preview upstream failed");
  }

  return createServer((incoming, outgoing) => {
    if (/^\/en(?=[/?]|$)/.test(incoming.url)) {
      serveEnglish(incoming, outgoing).catch((error) => fail(outgoing, error));
    } else {
      pipeToAstro(incoming, outgoing);
    }
  });
}

/**
 * The `astro` arguments of the upstream server.
 *
 * --ignore-lock: this script owns the child and its private port. Without it,
 * astro >= 7.5 started from an AI coding agent detaches the server into the
 * background and exits 0 (so this wrapper, and Playwright's webServer, exit
 * before anything listens), and a lock file left by any earlier preview of
 * this checkout refuses the start.
 */
export function astroPreviewArgs(upstreamPort) {
  return ["preview", "--host", "127.0.0.1", "--port", String(upstreamPort), "--ignore-lock"];
}

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = createNetServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

async function waitUntilReady(origin) {
  const deadline = Date.now() + READY_TIMEOUT_MS;
  while (Date.now() < deadline) {
    try {
      await fetch(origin, { method: "HEAD" });
      return;
    } catch {
      // Not listening yet.
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
  throw new Error(`astro preview did not start within ${READY_TIMEOUT_MS / 1000}s`);
}

async function main() {
  const { values } = parseArgs({
    options: {
      host: { type: "string", default: "localhost" },
      port: { type: "string", default: "4321" },
    },
  });
  const upstreamPort = await freePort();
  const isWindows = process.platform === "win32";
  const astro = spawn(
    isWindows ? "astro.cmd" : "astro",
    astroPreviewArgs(upstreamPort),
    // Its banner would advertise the internal port, so only errors pass.
    { stdio: ["ignore", "ignore", "inherit"], shell: isWindows },
  );
  astro.once("error", (error) => {
    console.error("PREVIEW: could not start astro preview", error);
    process.exit(1);
  });
  astro.once("exit", (code) => process.exit(code ?? 1));
  process.once("exit", () => astro.kill());
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
    process.once(signal, () => process.exit(0));
  }

  await waitUntilReady(`http://127.0.0.1:${upstreamPort}/`);
  const { onRequest } = await import("../functions/en/[[path]].ts");
  createPreviewServer({ upstreamPort, onEnglishRequest: onRequest })
    .listen(Number(values.port), values.host, () => {
      console.log(`PREVIEW: http://${values.host}:${values.port}/`);
    });
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  await main();
}
