import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { createHash } from 'node:crypto';

const ORIGIN = 'https://generativelanguage.googleapis.com';
const MAX_UPLOAD_BYTES = 30 * 1024 * 1024;
const MAX_RESPONSE_BYTES = 64 * 1024;
const OPERATION_TIMEOUT_MS = 120_000;
const FILE_NAME = /^files\/[a-z0-9][a-z0-9-]{0,39}$/;

export class GoogleFilesError extends Error {
  constructor(code, message, status = 502) {
    super(message);
    this.name = 'GoogleFilesError';
    this.code = code;
    this.status = status;
  }
}

const invalidResponse = () => new GoogleFilesError('FILES_RESPONSE', 'Google returned an invalid file-service response.');
const abortError = (signal) => new GoogleFilesError(
  signal.reason?.name === 'TimeoutError' ? 'FILES_TIMEOUT' : 'FILES_CANCELLED',
  signal.reason?.name === 'TimeoutError' ? 'The Google file request timed out.' : 'The Google file request was cancelled.',
  408,
);

function checkAbort(signal) {
  if (signal.aborted) throw abortError(signal);
}

function operationSignal(signal) {
  return AbortSignal.any([AbortSignal.timeout(OPERATION_TIMEOUT_MS), ...(signal ? [signal] : [])]);
}

// Native fetch honours the signal; this additional guard also bounds response
// readers and makes late completion unable to produce an accepted result.
function abortable(promise, signal) {
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(abortError(signal));
    signal.addEventListener('abort', onAbort, { once: true });
    if (signal.aborted) onAbort();
    Promise.resolve(promise).then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
  });
}

function discardBody(response) {
  if (response?.body && !response.body.locked) response.body.cancel().catch(() => {});
}

async function readBody(response, signal) {
  checkAbort(signal);
  const declaredLength = response.headers.get('content-length');
  if (declaredLength !== null && (!/^\d+$/.test(declaredLength) || Number(declaredLength) > MAX_RESPONSE_BYTES)) {
    discardBody(response);
    throw new GoogleFilesError('FILES_RESPONSE_TOO_LARGE', 'Google returned a file-service response that exceeded the size limit.');
  }
  if (!response.body) return Buffer.alloc(0);
  const reader = response.body.getReader();
  const cancelReader = () => { reader.cancel().catch(() => {}); };
  signal.addEventListener('abort', cancelReader, { once: true });
  const chunks = [];
  let length = 0;
  let complete = false;
  try {
    for (;;) {
      checkAbort(signal);
      const { done, value } = await abortable(reader.read(), signal);
      checkAbort(signal);
      if (done) { complete = true; break; }
      length += value.byteLength;
      if (length > MAX_RESPONSE_BYTES) {
        throw new GoogleFilesError('FILES_RESPONSE_TOO_LARGE', 'Google returned a file-service response that exceeded the size limit.');
      }
      chunks.push(Buffer.from(value));
    }
    return Buffer.concat(chunks, length);
  } finally {
    signal.removeEventListener('abort', cancelReader);
    if (!complete) cancelReader();
    reader.releaseLock();
  }
}

async function readJSON(response, signal, allowEmpty = false) {
  const bytes = await readBody(response, signal);
  checkAbort(signal);
  if (allowEmpty && bytes.length === 0) return {};
  try {
    const result = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    if (!result || typeof result !== 'object' || Array.isArray(result)) throw invalidResponse();
    return result;
  } catch {
    throw invalidResponse();
  }
}

function validatedName(name) {
  if (typeof name !== 'string' || !FILE_NAME.test(name)) {
    throw new GoogleFilesError('FILES_NAME', 'The Google file identifier is invalid.', 400);
  }
  return name;
}

function validatedUploadURL(value) {
  if (typeof value !== 'string' || value.length > 8192) throw invalidResponse();
  let url;
  try { url = new URL(value); } catch { throw invalidResponse(); }
  if (url.origin !== ORIGIN || url.username || url.password || url.hash) throw invalidResponse();
  // Send to the exact returned URL, including its opaque upload session token.
  // It is used only in memory and never attached to an error or log record.
  return value;
}

function normalizedFile(value, expectedName) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalidResponse();
  let name;
  try { name = validatedName(value.name); } catch { throw invalidResponse(); }
  if (expectedName && name !== expectedName) throw invalidResponse();
  if (!['ACTIVE', 'PROCESSING', 'FAILED', 'STATE_UNSPECIFIED'].includes(value.state)) throw invalidResponse();
  if (typeof value.uri !== 'string') throw invalidResponse();
  let uri;
  try { uri = new URL(value.uri); } catch { throw invalidResponse(); }
  if (uri.origin !== ORIGIN || uri.username || uri.password || uri.search || uri.hash
      || ![`/v1beta/${name}`, `/v1/${name}`].includes(uri.pathname)) throw invalidResponse();
  return { name, uri: value.uri, state: value.state };
}

async function readUpload(filePath, signal) {
  let handle;
  try {
    checkAbort(signal);
    handle = await open(filePath, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    const before = await handle.stat();
    if (!before.isFile() || before.size <= 0) throw new GoogleFilesError('FILES_INPUT', 'Choose a nonempty local video file.', 400);
    if (before.size > MAX_UPLOAD_BYTES) throw new GoogleFilesError('FILES_TOO_LARGE', 'The video exceeds the 30 MiB upload limit.', 413);
    const bytes = Buffer.allocUnsafe(before.size);
    let offset = 0;
    while (offset < bytes.length) {
      checkAbort(signal);
      const { bytesRead } = await handle.read(bytes, offset, Math.min(64 * 1024, bytes.length - offset), offset);
      if (!bytesRead) throw new GoogleFilesError('FILES_INPUT_CHANGED', 'The local video changed before upload. Select it again.', 400);
      offset += bytesRead;
    }
    const after = await handle.stat();
    if (before.size !== after.size || before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs) {
      throw new GoogleFilesError('FILES_INPUT_CHANGED', 'The local video changed before upload. Select it again.', 400);
    }
    checkAbort(signal);
    return bytes;
  } finally {
    await handle?.close();
  }
}

function safeError(error, signal) {
  if (signal.aborted) return abortError(signal);
  if (error instanceof GoogleFilesError) return error;
  return new GoogleFilesError('FILES_UNAVAILABLE', 'The Google file request could not be completed.', 503);
}

/** Minimal Files REST adapter. One request per stage; no SDK upload retries. */
export function createGoogleFiles(apiKey, { fetchImpl = fetch } = {}) {
  if (typeof apiKey !== 'string' || !apiKey.trim() || /[\r\n]/.test(apiKey) || typeof fetchImpl !== 'function') {
    throw new GoogleFilesError('FILES_CONFIGURATION', 'Google file access is not configured correctly.', 503);
  }

  async function request(url, options, signal) {
    checkAbort(signal);
    const pending = Promise.resolve(fetchImpl(url, { ...options, signal, redirect: 'error' }));
    // Dispose a response arriving after an abort, even for an injected fetch
    // implementation that ignores cancellation.
    pending.then(response => { if (signal.aborted) discardBody(response); }, () => {});
    const response = await abortable(pending, signal);
    checkAbort(signal);
    if (response.redirected || (response.status >= 300 && response.status < 400)) {
      discardBody(response);
      throw new GoogleFilesError('FILES_REDIRECT', 'Google file-service redirects are not allowed.');
    }
    if (!response.ok) {
      discardBody(response);
      throw new GoogleFilesError('FILES_HTTP', 'Google rejected the file-service request.', Number.isInteger(response.status) ? response.status : 502);
    }
    return response;
  }

  return Object.freeze({
    async upload({ file, config = {} } = {}) {
      const signal = operationSignal(config.abortSignal);
      let finalizationStarted = false;
      try {
        if (config.mimeType !== undefined && config.mimeType !== 'video/mp4') {
          throw new GoogleFilesError('FILES_INPUT', 'Only MP4 video uploads are supported.', 400);
        }
        const bytes = await readUpload(file, signal);
        if (config.expectedSha256 !== undefined
            && (typeof config.expectedSha256 !== 'string'
              || !/^[a-f0-9]{64}$/i.test(config.expectedSha256)
              || createHash('sha256').update(bytes).digest('hex') !== config.expectedSha256.toLowerCase())) {
          throw new GoogleFilesError('INPUT_CHANGED', 'The video no longer matches the checked clip. Select it again.', 400);
        }
        const start = await request(`${ORIGIN}/upload/v1beta/files`, {
          method: 'POST',
          headers: {
            'x-goog-api-key': apiKey, 'Content-Type': 'application/json',
            'X-Goog-Upload-Protocol': 'resumable', 'X-Goog-Upload-Command': 'start',
            'X-Goog-Upload-Header-Content-Length': String(bytes.length),
            'X-Goog-Upload-Header-Content-Type': 'video/mp4',
          },
          // Keep the provider-visible name neutral, irrespective of local name.
          body: JSON.stringify({ file: { display_name: 'football-clip' } }),
        }, signal);
        let uploadURL;
        try { uploadURL = validatedUploadURL(start.headers.get('x-goog-upload-url')); }
        catch (error) { discardBody(start); throw error; }
        await readBody(start, signal);
        checkAbort(signal);
        finalizationStarted = true;
        const uploaded = await request(uploadURL, {
          method: 'POST',
          headers: {
            'Content-Length': String(bytes.length), 'Content-Type': 'video/mp4',
            'X-Goog-Upload-Offset': '0', 'X-Goog-Upload-Command': 'upload, finalize',
          },
          body: bytes,
        }, signal);
        const result = normalizedFile((await readJSON(uploaded, signal)).file);
        checkAbort(signal);
        return result;
      } catch (error) {
        const sanitized = safeError(error, signal);
        if (finalizationStarted) {
          const unknown = new GoogleFilesError('UPLOAD_OUTCOME_UNKNOWN',
            'The upload result is unknown. Google may retain the clip; deletion could not be confirmed.', sanitized.status);
          unknown.uploadOutcomeUnknown = true;
          throw unknown;
        }
        throw sanitized;
      }
    },

    async get({ name, config = {} } = {}) {
      const signal = operationSignal(config.abortSignal);
      try {
        const expectedName = validatedName(name);
        const response = await request(`${ORIGIN}/v1beta/${expectedName}`, {
          method: 'GET', headers: { 'x-goog-api-key': apiKey },
        }, signal);
        return normalizedFile(await readJSON(response, signal), expectedName);
      } catch (error) { throw safeError(error, signal); }
    },

    async delete({ name, config = {} } = {}) {
      const signal = operationSignal(config.abortSignal);
      try {
        const response = await request(`${ORIGIN}/v1beta/${validatedName(name)}`, {
          method: 'DELETE', headers: { 'x-goog-api-key': apiKey },
        }, signal);
        if (![200, 204].includes(response.status)) { discardBody(response); throw invalidResponse(); }
        await readJSON(response, signal, true);
        checkAbort(signal);
        return {};
      } catch (error) { throw safeError(error, signal); }
    },
  });
}
