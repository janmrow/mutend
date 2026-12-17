import { createServer } from "node:http";
import { validateReading } from "./src/validate.js";

const server = createServer((req, res) => {
  if (req.url === "/" && req.method === "GET") {
    res.writeHead(200, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" });
    res.end("masked-guard service");
    return;
  }
  if (req.url === "/reading" && req.method === "POST") {
    let body = "";
    req.on("data", (chunk) => { body += chunk; });
    req.on("end", () => {
      let value = null;
      try { value = JSON.parse(body); } catch { value = null; }
      const result = validateReading(value);
      res.writeHead(result.ok ? 200 : 422, { "content-type": "application/json", "cache-control": "no-store" });
      res.end(JSON.stringify(result));
    });
    return;
  }
  res.writeHead(404, { "content-type": "text/plain" });
  res.end("not found");
});

server.listen(4175, "127.0.0.1");
