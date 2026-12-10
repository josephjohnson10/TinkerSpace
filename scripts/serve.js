import { resolve } from 'node:path';
import { createReplayServer } from '../src/server.js';

function requestedPort() {
  const flagIndex = process.argv.indexOf('--port');
  if (flagIndex >= 0) {
    const parsed = Number(process.argv[flagIndex + 1]);
    if (Number.isInteger(parsed) && parsed > 0 && parsed <= 65535) return parsed;
  }
  const envPort = Number(process.env.PORT);
  if (Number.isInteger(envPort) && envPort > 0 && envPort <= 65535) return envPort;
  return 3000;
}

const draftsDir = process.argv.includes('--no-drafts') ? null : resolve('.local-data/drafts');
const server = createReplayServer({ draftsDir });
const port = requestedPort();

server.listen(port, '127.0.0.1', () => {
  const address = server.address();
  console.log(`Hear the Game accessible replay prototype running at http://127.0.0.1:${address.port}`);
});

const shutdown = () => {
  server.close(() => process.exit(0));
};
process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);
