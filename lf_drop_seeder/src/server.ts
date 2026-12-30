import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import http, { type IncomingMessage, type ServerResponse } from "node:http";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import type { AdminDropItem, RegisterDropRequest } from "./shared.js";
import {
  generateSlug,
  sanitizeFilename,
  timingSafeEqualString,
  verifySignedToken
} from "./auth.js";
import type { SeederConfig } from "./config.js";
import type { SeederManager } from "./seeder.js";

interface UploadSession {
  uploadId: string;
  slug: string;
  name: string;
  size: number;
  mimeType: string;
  password: string | null;
  expiresAt: string | null;
  dir: string;
  chunks: Map<number, string>;
  createdAt: number;
}

const SLUG_RE = /^[a-zA-Z0-9_-]{3,48}$/;

function setCors(req: IncomingMessage, res: ServerResponse, allowedOrigins: string[]): void {
  const origin = req.headers.origin?.replace(/\/$/, "");
  if (origin && (allowedOrigins.includes("*") || allowedOrigins.includes(origin))) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
  }
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, X-Upload-Ticket, X-Seeder-Secret");
  res.setHeader("Access-Control-Max-Age", "86400");
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(payload)
  });
  res.end(payload);
}

async function readJsonBody<T>(req: IncomingMessage, maxBytes = 256 * 1024): Promise<T> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) {
      throw new Error("Request body too large");
    }
    chunks.push(buf);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8")) as T;
}

export function createSeederServer(config: SeederConfig, seeder: SeederManager): http.Server {
  const sessions = new Map<string, UploadSession>();

  const verifyUploadTicket = (req: IncomingMessage): boolean => {
    const header = req.headers["x-upload-ticket"];
    const token = Array.isArray(header) ? header[0] : header;
    const payload = verifySignedToken<{ scope?: string; exp?: number }>(
      token,
      config.sharedSecret
    );
    return payload?.scope === "upload";
  };

  return http.createServer(async (req, res) => {
    setCors(req, res, config.allowedOrigins);

    if (req.method === "OPTIONS") {
      res.writeHead(204);
      res.end();
      return;
    }

    try {
      const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
      const { pathname } = url;

      // 1. Health endpoint
      if (pathname === "/health" && req.method === "GET") {
        const telemetry = await seeder.getTelemetry();
        sendJson(res, 200, {
          ok: true,
          seederId: config.seederId,
          ...telemetry
        });
        return;
      }

      // 2. Chunked Upload: Init
      if (pathname === "/upload/init" && req.method === "POST") {
        if (!verifyUploadTicket(req)) {
          sendJson(res, 401, { error: "Ticket de subida inválido o expirado." });
          return;
        }

        const body = await readJsonBody<{
          name?: string;
          size?: number;
          mimeType?: string;
          slug?: string;
          password?: string;
          expiresAt?: string | null;
        }>(req);

        const size = Number(body.size ?? 0);
        if (!body.name || !Number.isFinite(size) || size < 0 || size > config.uploadMaxBytes) {
          sendJson(res, 400, { error: "Nombre o tamaño de archivo inválido." });
          return;
        }

        let slug = body.slug?.trim() || generateSlug(8);
        if (!SLUG_RE.test(slug)) {
          sendJson(res, 400, { error: "Slug inválido (solo letras, números, - y _)." });
          return;
        }
        if (seeder.getDrop(slug)) {
          slug = `${slug}-${generateSlug(4)}`;
        }

        const uploadId = crypto.randomUUID();
        const dir = path.join(seeder.getUploadsDir(), uploadId);
        await fsp.mkdir(dir, { recursive: true });

        sessions.set(uploadId, {
          uploadId,
          slug,
          name: sanitizeFilename(body.name),
          size,
          mimeType: body.mimeType || "application/octet-stream",
          password: body.password?.trim() ? body.password : null,
          expiresAt: body.expiresAt ?? null,
          dir,
          chunks: new Map(),
          createdAt: Date.now()
        });

        sendJson(res, 201, { uploadId, slug });
        return;
      }

      // 3. Chunked Upload: Stream single chunk directly to disk
      const chunkMatch = pathname.match(/^\/upload\/([a-zA-Z0-9-]+)\/chunk\/(\d+)$/);
      if (chunkMatch && req.method === "PUT") {
        if (!verifyUploadTicket(req)) {
          sendJson(res, 401, { error: "Ticket de subida inválido." });
          return;
        }
        const uploadId = chunkMatch[1]!;
        const chunkIndex = Number(chunkMatch[2]!);
        const session = sessions.get(uploadId);
        if (!session) {
          sendJson(res, 404, { error: "Sesión de subida no encontrada." });
          return;
        }

        const chunkPath = path.join(
          session.dir,
          `chunk-${String(chunkIndex).padStart(6, "0")}.part`
        );
        await pipeline(req, fs.createWriteStream(chunkPath));
        session.chunks.set(chunkIndex, chunkPath);

        sendJson(res, 200, { ok: true, index: chunkIndex });
        return;
      }

      // 4. Chunked Upload: Assemble, start WebTorrent seeding, register on Edge
      const completeMatch = pathname.match(/^\/upload\/([a-zA-Z0-9-]+)\/complete$/);
      if (completeMatch && req.method === "POST") {
        if (!verifyUploadTicket(req)) {
          sendJson(res, 401, { error: "Ticket de subida inválido." });
          return;
        }
        const uploadId = completeMatch[1]!;
        const session = sessions.get(uploadId);
        if (!session) {
          sendJson(res, 404, { error: "Sesión de subida no encontrada." });
          return;
        }

        const targetDir = path.join(seeder.getFilesDir(), session.slug);
        await fsp.mkdir(targetDir, { recursive: true });
        const finalPath = path.join(targetDir, session.name);

        const sortedIndices = [...session.chunks.keys()].sort((a, b) => a - b);
        const outStream = fs.createWriteStream(finalPath);

        try {
          for (const idx of sortedIndices) {
            const partPath = session.chunks.get(idx)!;
            await pipeline(fs.createReadStream(partPath), outStream, { end: false });
          }
          await new Promise<void>((resolve, reject) => {
            outStream.end(() => resolve());
            outStream.once("error", reject);
          });
        } catch (err) {
          outStream.destroy();
          await fsp.rm(targetDir, { recursive: true, force: true }).catch(() => undefined);
          throw err;
        } finally {
          sessions.delete(uploadId);
          await fsp.rm(session.dir, { recursive: true, force: true }).catch(() => undefined);
        }

        const stat = await fsp.stat(finalPath);
        const { record, torrentBase64 } = await seeder.seedNewFile({
          slug: session.slug,
          name: session.name,
          size: stat.size,
          mimeType: session.mimeType,
          filePath: finalPath,
          expiresAt: session.expiresAt
        });

        // Register drop metadata on Cloudflare Edge DropRegistry
        const registerPayload: RegisterDropRequest = {
          slug: record.slug,
          name: record.name,
          size: record.size,
          mimeType: record.mimeType,
          infoHash: record.infoHash,
          magnetUri: record.magnetUri,
          torrentBase64,
          password: session.password,
          expiresAt: record.expiresAt
        };

        const edgeRes = await fetch(`${config.edgeUrl}/api/seeder/register`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Seeder-Secret": config.sharedSecret
          },
          body: JSON.stringify(registerPayload)
        });

        if (!edgeRes.ok) {
          const text = await edgeRes.text();
          await seeder.removeDrop(record.slug);
          sendJson(res, 502, {
            error: `Seeder creó el torrent pero Edge falló (${edgeRes.status}): ${text}`
          });
          return;
        }

        const created = (await edgeRes.json()) as AdminDropItem;
        sendJson(res, 201, created);
        return;
      }

      // 5. Optional Signed HTTP Fallback Download (supports Range requests)
      const downloadMatch = pathname.match(/^\/download\/([a-zA-Z0-9_-]{3,64})$/);
      if (downloadMatch && req.method === "GET") {
        if (!config.enableHttpFallback) {
          sendJson(res, 404, { error: "Fallback HTTP deshabilitado." });
          return;
        }
        const slug = downloadMatch[1]!;
        const token = url.searchParams.get("token");
        const claims = verifySignedToken<{ scope?: string; slug?: string }>(
          token,
          config.sharedSecret
        );
        if (!claims || claims.scope !== "download" || claims.slug !== slug) {
          sendJson(res, 401, { error: "Token de descarga inválido o expirado." });
          return;
        }

        const drop = seeder.getDrop(slug);
        if (!drop || !fs.existsSync(drop.filePath)) {
          sendJson(res, 404, { error: "Archivo no disponible." });
          return;
        }

        const stat = await fsp.stat(drop.filePath);
        const total = stat.size;
        const encodedName = encodeURIComponent(drop.name);
        const commonHeaders: Record<string, string | number> = {
          "Content-Type": drop.mimeType || "application/octet-stream",
          "Content-Disposition": `attachment; filename*=UTF-8''${encodedName}`,
          "Accept-Ranges": "bytes",
          "Cache-Control": "private, no-store"
        };

        const rangeHeader = req.headers.range;
        if (rangeHeader) {
          const match = rangeHeader.match(/^bytes=(\d*)-(\d*)$/);
          if (!match) {
            res.writeHead(416, { "Content-Range": `bytes */${total}` });
            res.end();
            return;
          }
          const start = match[1] ? Number(match[1]) : 0;
          const end = match[2] ? Math.min(Number(match[2]), total - 1) : total - 1;
          if (start > end || start >= total) {
            res.writeHead(416, { "Content-Range": `bytes */${total}` });
            res.end();
            return;
          }
          res.writeHead(206, {
            ...commonHeaders,
            "Content-Range": `bytes ${start}-${end}/${total}`,
            "Content-Length": end - start + 1
          });
          fs.createReadStream(drop.filePath, { start, end }).pipe(res);
          return;
        }

        res.writeHead(200, {
          ...commonHeaders,
          "Content-Length": total
        });
        fs.createReadStream(drop.filePath).pipe(res);
        return;
      }

      // 6. Internal Delete webhook (from Edge Worker)
      const internalDeleteMatch = pathname.match(/^\/internal\/drops\/([a-zA-Z0-9_-]{3,64})$/);
      if (internalDeleteMatch && req.method === "DELETE") {
        const provided = req.headers["x-seeder-secret"];
        const secret = Array.isArray(provided) ? provided[0] : provided;
        if (!secret || !timingSafeEqualString(secret, config.sharedSecret)) {
          sendJson(res, 401, { error: "Unauthorized" });
          return;
        }
        const slug = internalDeleteMatch[1]!;
        await seeder.removeDrop(slug);
        sendJson(res, 200, { ok: true, slug });
        return;
      }

      sendJson(res, 404, { error: "Not found" });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Internal server error";
      console.error("[seeder] HTTP error:", err);
      if (!res.headersSent) {
        sendJson(res, 500, { error: msg });
      } else {
        res.end();
      }
    }
  });
}
