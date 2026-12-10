import { mkdir, writeFile, appendFile } from 'node:fs/promises';
import { resolve, basename } from 'node:path';
import { inspectVideo } from '../src/media.js';
import { analyseWithGemini } from '../src/gemini.js';
import { policyForModel } from '../src/analysis.js';
import { AppError } from '../src/analysis.js';
import { MediaError } from '../src/media.js';

function readFlag(args, name, errorCode, errorMessage) {
  const index = args.indexOf(name);
  if (index < 0) return undefined;
  const value = args[index + 1];
  if (!value || value.startsWith('--')) throw new AppError(errorCode, errorMessage);
  return value;
}

const file = process.argv[2];
if (!file || !process.argv.includes('--consent-google-free')) {
  console.error('Usage: npm run pilot -- path/to/permitted.mp4 --consent-google-free [--model MODEL] [--fps FPS] [--resolution default|low|medium|high]');
  console.error('This uploads footage to Google. Confirm this key’s project is on the Free tier. No paid model or automatic retry is used.');
  process.exit(1);
}
const started = Date.now();
const cancellation = new AbortController();
const cancel = () => cancellation.abort();
process.once('SIGINT', cancel);
process.once('SIGTERM', cancel);
const record = { date: new Date().toISOString(), file: basename(file), diagnostics: [] };
try {
  await mkdir('.local-eval', { recursive: true, mode: 0o700 });
  const clip = await inspectVideo(resolve(file), { signal: cancellation.signal });
  record.clip = clip;
  const model = readFlag(process.argv, '--model', 'MODEL_NOT_ALLOWED', 'Provide an explicitly reviewed model name after --model.');
  const rawFps = readFlag(process.argv, '--fps', 'INVALID_POLICY', 'Provide a valid numeric sampling rate after --fps.');
  const resolution = readFlag(process.argv, '--resolution', 'INVALID_POLICY', 'Provide default, low, medium, or high after --resolution.');
  const fps = rawFps === undefined ? undefined : Number(rawFps);
  const policy = policyForModel(model, { fps, resolution });
  record.policy = policy;
  const result = await analyseWithGemini(resolve(file), clip, {
    policy, signal: cancellation.signal,
    onProgress: stage => console.log(stage),
    onDiagnostic: data => record.diagnostics.push(data),
  });
  record.result = result;
  const output = `.local-eval/${clip.sha256.slice(0, 16)}-${Date.now()}.json`;
  await writeFile(output, JSON.stringify(record, null, 2), { mode: 0o600 });
  console.warn('UNVERIFIED AI OUTPUT: a completed request or usable status does not mean this description is factually correct.');
  console.log(JSON.stringify({ output, elapsedMs: Date.now() - started, result }, null, 2));
} catch (error) {
  const safe = error instanceof AppError || error instanceof MediaError;
  record.error = { code: safe ? error.code : 'UNKNOWN', message: safe ? error.message : 'Pilot failed; inspect configuration without exposing credentials.' };
  try {
    await appendFile('.local-eval/failures.jsonl', `${JSON.stringify(record)}\n`, { mode: 0o600 });
  } catch {
    console.error('The local evaluation record could not be saved. No private error details are printed.');
  }
  console.error(JSON.stringify(record.error));
  process.exitCode = 1;
}
