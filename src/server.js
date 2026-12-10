import { createReadStream } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AppError } from './analysis.js';
import {
  answerClipQuestion,
  getClipById,
  listCatalog,
  toWebVtt,
  validateAuthoredMoments,
} from './replay-data.js';

const MODULE_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(MODULE_DIR, '..');
const PUBLIC_DIR = resolve(REPO_ROOT, 'public');
const MAX_JSON_BYTES = 128 * 1024;
const ALLOWED_LOCAL_HOSTNAMES = new Set(['127.0.0.1', 'localhost', '[::1]']);

const STATIC_ASSETS = new Map([
  ['/', { file: resolve(PUBLIC_DIR, 'index.html'), type: 'text/html; charset=utf-8' }],
  ['/index.html', { file: resolve(PUBLIC_DIR, 'index.html'), type: 'text/html; charset=utf-8' }],
  ['/app.js', { file: resolve(PUBLIC_DIR, 'app.js'), type: 'text/javascript; charset=utf-8' }],
  ['/styles.css', { file: resolve(PUBLIC_DIR, 'styles.css'), type: 'text/css; charset=utf-8' }],
]);

function setSecurityHeaders(res, isHtml = false) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  if (isHtml) {
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; media-src 'self' blob:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'"
    );
  }
}

function sendJson(res, status, payload) {
  setSecurityHeaders(res);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(payload));
}

function sendText(res, status, body, contentType, isHtml = false) {
  setSecurityHeaders(res, isHtml);
  res.writeHead(status, { 'Content-Type': contentType, 'Cache-Control': 'no-store' });
  res.end(body);
}

function isLocalOriginOrHost(rawValue, isOrigin = false) {
  if (!rawValue) return !isOrigin;
  try {
    const parsed = isOrigin ? new URL(rawValue) : new URL(`http://${rawValue}`);
    return ALLOWED_LOCAL_HOSTNAMES.has(parsed.hostname);
  } catch {
    return false;
  }
}

async function readJsonBody(req) {
  return new Promise((resolveBody, rejectBody) => {
    const chunks = [];
    let total = 0;
    let settled = false;
    const fail = (error) => {
      if (settled) return;
      settled = true;
      rejectBody(error);
    };
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > MAX_JSON_BYTES) {
        req.destroy();
        fail(new AppError('BODY_TOO_LARGE', 'Request JSON payload is too large.', 413));
        return;
      }
      chunks.push(chunk);
    });
    req.on('error', () => fail(new AppError('BAD_REQUEST', 'Unable to read request body.', 400)));
    req.on('end', () => {
      if (settled) return;
      settled = true;
      try {
        const text = Buffer.concat(chunks).toString('utf8');
        resolveBody(text ? JSON.parse(text) : {});
      } catch {
        rejectBody(new AppError('BAD_JSON', 'Request body must be valid JSON.', 400));
      }
    });
  });
}

function parseByteRange(rangeHeader, fileSize) {
  const match = /^bytes=(\d*)-(\d*)$/u.exec(rangeHeader.trim());
  if (!match) return null;
  const [, rawStart, rawEnd] = match;
  if (!rawStart && !rawEnd) return null;

  let start;
  let end;
  if (!rawStart) {
    const suffixLength = Number(rawEnd);
    if (!Number.isInteger(suffixLength) || suffixLength <= 0) return null;
    start = Math.max(0, fileSize - suffixLength);
    end = fileSize - 1;
  } else {
    start = Number(rawStart);
    end = rawEnd ? Number(rawEnd) : fileSize - 1;
  }
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || start > end || end >= fileSize) {
    return 'unsatisfiable';
  }
  return { start, end };
}

async function serveMedia(req, res, clipId, draftsDir) {
  const clip = getClipById(clipId, { draftsDir });
  if (!clip) {
    sendJson(res, 404, { code: 'NOT_FOUND', message: 'Clip not found.' });
    return;
  }
  const absPath = resolve(REPO_ROOT, clip.filePath);
  const info = await stat(absPath);
  const fileSize = info.size;
  setSecurityHeaders(res);

  const rangeHeader = req.headers.range;
  if (rangeHeader) {
    const parsed = parseByteRange(rangeHeader, fileSize);
    if (!parsed || parsed === 'unsatisfiable') {
      res.writeHead(416, { 'Content-Range': `bytes */${fileSize}` });
      res.end();
      return;
    }
    const chunkSize = parsed.end - parsed.start + 1;
    res.writeHead(206, {
      'Content-Range': `bytes ${parsed.start}-${parsed.end}/${fileSize}`,
      'Accept-Ranges': 'bytes',
      'Content-Length': String(chunkSize),
      'Content-Type': 'video/mp4',
      'Cache-Control': 'no-store',
    });
    const stream = createReadStream(absPath, { start: parsed.start, end: parsed.end });
    stream.on('error', () => {
      if (!res.headersSent) sendJson(res, 500, { code: 'MEDIA_READ_ERROR', message: 'Unable to read video segment.' });
      else res.destroy();
    });
    stream.pipe(res);
    return;
  }

  res.writeHead(200, {
    'Accept-Ranges': 'bytes',
    'Content-Length': String(fileSize),
    'Content-Type': 'video/mp4',
    'Cache-Control': 'no-store',
  });
  if (req.method === 'HEAD') {
    res.end();
    return;
  }
  const stream = createReadStream(absPath);
  stream.on('error', () => {
    if (!res.headersSent) sendJson(res, 500, { code: 'MEDIA_READ_ERROR', message: 'Unable to read video.' });
    else res.destroy();
  });
  stream.pipe(res);
}

/** Create the local-only HTTP server for the accessible football replay prototype. */
export function createReplayServer({ draftsDir = null } = {}) {
  return createServer(async (req, res) => {
    try {
      const host = req.headers.host;
      if (!isLocalOriginOrHost(host, false)) {
        sendJson(res, 403, { code: 'FORBIDDEN_HOST', message: 'Localhost Host header required.' });
        return;
      }

      const url = new URL(req.url || '/', `http://${host || '127.0.0.1'}`);
      const path = url.pathname;
      const method = req.method || 'GET';

      if (method === 'POST' && req.headers.origin && !isLocalOriginOrHost(req.headers.origin, true)) {
        sendJson(res, 403, { code: 'FORBIDDEN_ORIGIN', message: 'Cross-origin requests are blocked.' });
        return;
      }

      if ((method === 'GET' || method === 'HEAD') && STATIC_ASSETS.has(path)) {
        const asset = STATIC_ASSETS.get(path);
        const content = await readFile(asset.file);
        sendText(res, 200, method === 'HEAD' ? '' : content, asset.type, asset.type.startsWith('text/html'));
        return;
      }

      if (method === 'GET' && path === '/api/clips') {
        sendJson(res, 200, { clips: listCatalog({ draftsDir }) });
        return;
      }

      const clipDetailMatch = /^\/api\/clips\/([a-z0-9-]+)$/u.exec(path);
      if (method === 'GET' && clipDetailMatch) {
        const clip = getClipById(clipDetailMatch[1], { draftsDir });
        if (!clip) {
          sendJson(res, 404, { code: 'NOT_FOUND', message: 'Clip not found.' });
          return;
        }
        sendJson(res, 200, clip);
        return;
      }

      const vttMatch = /^\/api\/clips\/([a-z0-9-]+)\/vtt$/u.exec(path);
      if (method === 'GET' && vttMatch) {
        const clip = getClipById(vttMatch[1], { draftsDir });
        if (!clip) {
          sendJson(res, 404, { code: 'NOT_FOUND', message: 'Clip not found.' });
          return;
        }
        const kind = url.searchParams.get('kind') === 'chapters' ? 'chapters' : 'descriptions';
        sendText(res, 200, toWebVtt(clip.events, { kind }), 'text/vtt; charset=utf-8');
        return;
      }

      const answerMatch = /^\/api\/clips\/([a-z0-9-]+)\/answer$/u.exec(path);
      if (method === 'POST' && answerMatch) {
        const clip = getClipById(answerMatch[1], { draftsDir });
        if (!clip) {
          sendJson(res, 404, { code: 'NOT_FOUND', message: 'Clip not found.' });
          return;
        }
        const body = await readJsonBody(req);
        const momentIndex = Number.isInteger(body.momentIndex) ? body.momentIndex : 0;
        const kind = typeof body.kind === 'string' ? body.kind : '';
        sendJson(res, 200, { answer: answerClipQuestion(clip, kind, momentIndex) });
        return;
      }

      if (method === 'POST' && path === '/api/validate-moments') {
        const body = await readJsonBody(req);
        const events = validateAuthoredMoments(body.events, Number(body.durationSeconds));
        sendJson(res, 200, { events });
        return;
      }

      if (method === 'POST' && path === '/api/export-vtt') {
        const body = await readJsonBody(req);
        const kind = body.kind === 'chapters' ? 'chapters' : 'descriptions';
        const validated = validateAuthoredMoments(body.events, Number(body.durationSeconds));
        sendText(res, 200, toWebVtt(validated, { kind }), 'text/vtt; charset=utf-8');
        return;
      }

      const mediaMatch = /^\/media\/([a-z0-9-]+)$/u.exec(path);
      if ((method === 'GET' || method === 'HEAD') && mediaMatch) {
        await serveMedia(req, res, mediaMatch[1], draftsDir);
        return;
      }

      sendJson(res, 404, { code: 'NOT_FOUND', message: 'Route not found.' });
    } catch (error) {
      if (error instanceof AppError) {
        sendJson(res, error.status, { code: error.code, message: error.message });
        return;
      }
      sendJson(res, 500, { code: 'INTERNAL_ERROR', message: 'Unexpected server error.' });
    }
  });
}
