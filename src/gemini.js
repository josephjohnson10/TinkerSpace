import { GoogleGenAI } from '@google/genai';
import { setTimeout as delay } from 'node:timers/promises';
import { appendFile, mkdir } from 'node:fs/promises';
import { POLICY, AppError, observationPrompt, observationSchema, normalizeAnalysis } from './analysis.js';
import { createGoogleFiles } from './google-files.js';

export function safeProviderError(error, signal) {
  if (error instanceof AppError) return error;
  if (error?.uploadOutcomeUnknown) return new AppError('UPLOAD_OUTCOME_UNKNOWN', 'The upload outcome is unknown. Google may retain the clip; deletion could not be confirmed. No analysis was started.', 502);
  if (error?.code === 'INPUT_CHANGED') return new AppError('INPUT_CHANGED', 'The video changed after inspection. Nothing was uploaded; select it again.', 400);
  if (error?.code === 'FILES_TIMEOUT') return new AppError('TIMEOUT', 'The provider file operation timed out. No result is available.', 408);
  if (signal?.aborted) return new AppError(signal.reason?.name === 'TimeoutError' ? 'TIMEOUT' : 'CANCELLED',
    signal.reason?.name === 'TimeoutError' ? 'Analysis timed out. No result is available; the provider may still have processed the request.' : 'Analysis cancelled.', 408);
  const status = Number(error?.status ?? error?.statusCode ?? error?.response?.status);
  if (status === 429) return new AppError('QUOTA', 'Gemini’s free quota or rate limit is unavailable. No automatic retry or paid upgrade was made.', 429);
  if (status === 401 || status === 403) return new AppError('PROVIDER_AUTH', 'The configured Gemini key cannot access this service. Check the local server configuration.', 503);
  if (status === 404) return new AppError('MODEL_UNAVAILABLE', 'The configured Gemini model is unavailable to this project.', 503);
  if (status === 400) return new AppError('PROVIDER_REQUEST', 'The provider rejected this analysis request. No automatic retry was made.', 502);
  return new AppError('PROVIDER_UNAVAILABLE', 'The analysis service could not complete the request. No result is available and no automatic retry was made.', 503);
}

export function createGeminiClient(apiKey = process.env.GEMINI_API_KEY) {
  if (!apiKey) throw new AppError('NO_KEY', 'Gemini is not configured. Add the key to the ignored local environment file; never commit it.', 503);
  const sdk = new GoogleGenAI({ apiKey, httpOptions: { timeout: 120000, retryOptions: { attempts: 1 } } });
  // The SDK's Files upload path does not honour the supplied AbortSignal and
  // contains its own retries. Keep inference in the SDK, but bound Files REST.
  return { files: createGoogleFiles(apiKey), interactions: sdk.interactions };
}

// Only file identifiers, never credentials or clip contents, are retained for cleanup.
async function retainCleanup(name) {
  await mkdir('.local-data', { recursive: true, mode: 0o700 });
  await appendFile('.local-data/cleanup.jsonl', `${JSON.stringify({ name, recordedAt: new Date().toISOString() })}\n`, { mode: 0o600 });
}

export async function analyseWithGemini(path, clip, {
  client, policy = POLICY, signal: outerSignal, onProgress = () => {}, onDiagnostic = () => {},
  deadlineMs = 180000, pollMs = 1500, retainFailedCleanup = retainCleanup,
} = {}) {
  const signal = AbortSignal.any([AbortSignal.timeout(deadlineMs), ...(outerSignal ? [outerSignal] : [])]);
  client ??= createGeminiClient();
  let remoteName;
  let result;
  let cleanupStatus = 'not_uploaded';
  let activeSignal = signal;
  const started = Date.now();
  try {
    signal.throwIfAborted();
    onProgress('Uploading clip to Gemini');
    let file = await client.files.upload({ file: path, config: { mimeType: 'video/mp4', displayName: 'football-clip', abortSignal: signal, expectedSha256: clip.sha256 } });
    remoteName = file.name;
    if (!remoteName) throw new AppError('UPLOAD_FAILED', 'The provider did not confirm the uploaded clip.', 502);
    signal.throwIfAborted();
    onProgress('Preparing video for analysis');
    while (file.state !== 'ACTIVE') {
      if (file.state === 'FAILED') throw new AppError('UPLOAD_FAILED', 'The provider could not process this video.', 502);
      await delay(pollMs, undefined, { signal });
      file = await client.files.get({ name: remoteName, config: { abortSignal: signal } });
    }
    if (!file.uri) throw new AppError('UPLOAD_FAILED', 'The provider did not return a usable video reference.', 502);
    signal.throwIfAborted();
    onProgress('Describing visible action');
    activeSignal = AbortSignal.any([signal, AbortSignal.timeout(120000)]);
    const videoInput = {
      type: 'video', uri: file.uri, mime_type: 'video/mp4',
      processing: { type: 'static', fps: policy.fps, content_layers: policy.contentLayers },
    };
    if (policy.resolution && policy.resolution !== 'default') videoInput.resolution = policy.resolution;
    const response = await client.interactions.create({
      model: policy.model, store: false,
      input: [
        videoInput,
        { type: 'text', text: observationPrompt(clip.durationSeconds) },
      ],
      generation_config: { thinking_level: 'medium', max_output_tokens: 8192 },
      response_format: { type: 'text', mime_type: 'application/json', schema: observationSchema },
    }, { signal: activeSignal, retries: { strategy: 'none' }, timeout_ms: 120000 });
    activeSignal.throwIfAborted();
    onDiagnostic({ status: response.status, elapsedMs: Date.now() - started, usage: response.usage ?? null });
    if (response.status !== 'completed' || typeof response.output_text !== 'string' || !response.output_text.trim()) {
      throw new AppError('INCOMPLETE_OUTPUT', 'The AI did not return a complete description. No result has been substituted.', 502);
    }
    if (response.output_text.length > 20000) throw new AppError('INVALID_OUTPUT', 'The AI response was too large to safely display.', 502);
    let observations;
    try { observations = JSON.parse(response.output_text); } catch { throw new AppError('INVALID_OUTPUT', 'The AI returned an unreadable result. This clip has not been successfully analysed.', 502); }
    onProgress('Checking the response');
    result = normalizeAnalysis(observations, clip, { policy });
  } catch (error) {
    // Keep only structured metadata, never provider messages, bodies or URLs.
    const status = Number(error?.status ?? error?.statusCode ?? error?.response?.status);
    onDiagnostic({ httpStatus: Number.isInteger(status) && status >= 100 && status <= 599 ? status : null });
    throw safeProviderError(error, activeSignal);
  } finally {
    if (remoteName) {
      try {
        await client.files.delete({ name: remoteName, config: { abortSignal: AbortSignal.timeout(10000) } });
        cleanupStatus = 'deleted';
        onDiagnostic({ cleanup: 'deleted' });
      } catch {
        cleanupStatus = 'pending';
        onProgress('Warning: provider upload deletion could not be confirmed. The clip may remain with Google.');
        try {
          await retainFailedCleanup(remoteName);
          onDiagnostic({ cleanup: 'pending', note: 'Remote file cleanup will need retrying.' });
        } catch {
          cleanupStatus = 'untracked';
          onDiagnostic({ cleanup: 'untracked', note: 'Remote deletion and local cleanup recording both failed. The provider may retain the upload.' });
        }
      }
    }
  }
  if (signal.aborted) throw safeProviderError(signal.reason, signal);
  return { ...result, cleanupStatus };
}
