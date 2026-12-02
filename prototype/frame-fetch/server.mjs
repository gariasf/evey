import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const framesDirectory = join(import.meta.dirname, "frames", "out");
const port = 8021;
const contentTypes = { ".png": "image/png", ".bin": "application/octet-stream" };

const server = createServer(async (request, response) => {
  const arrivedMs = performance.now();
  const url = new URL(request.url, "http://frame-server");
  const fileName = url.pathname.slice(1);
  const extension = fileName.slice(fileName.lastIndexOf("."));
  if (!/^[a-z0-9-]+\.(png|bin)$/.test(fileName)) {
    response.writeHead(404).end();
    return;
  }
  const delayMs = Number(url.searchParams.get("delay") ?? 0);
  try {
    const body = await readFile(join(framesDirectory, fileName));
    await sleep(delayMs);
    response.writeHead(200, { "Content-Type": contentTypes[extension], "Content-Length": body.length });
    response.end(body);
    console.log(`${new Date().toISOString()} ${request.socket.remoteAddress} ${fileName} delay_ms=${delayMs} bytes=${body.length} served_ms=${(performance.now() - arrivedMs).toFixed(1)}`);
  } catch {
    response.writeHead(404).end();
  }
});
server.keepAliveTimeout = 600_000;
server.headersTimeout = 601_000;
server.listen(port, () => console.log(`frame server on port ${port}, serving ${framesDirectory}`));
