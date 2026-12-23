import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const frontendDir = path.resolve(__dirname, '..');
const repoRoot = path.resolve(frontendDir, '..');
const backendDir = path.join(repoRoot, 'backend');
const pythonExe = process.env.PYTHON_EXE || (process.platform === 'win32'
  ? path.join(backendDir, '.venv', 'Scripts', 'python.exe')
  : path.join(backendDir, '.venv', 'bin', 'python'));

const API_PORT = Number(process.env.E2E_API_PORT ?? 8001);
const VITE_PORT = Number(process.env.E2E_VITE_PORT ?? 5174);
const CONTROL_PORT = Number(process.env.E2E_CONTROL_PORT ?? 8009);

function loadTestDatabaseUrl() {
  if (process.env.TEST_DATABASE_URL) {
    return process.env.TEST_DATABASE_URL;
  }
  const envFile = process.env.E2E_BACKEND_ENV_FILE || path.join(backendDir, '.env');
  if (!fs.existsSync(envFile)) {
    throw new Error('backend/.env not found and TEST_DATABASE_URL not set');
  }
  const lines = fs.readFileSync(envFile, 'utf8').split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    let val = trimmed.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (key === 'TEST_DATABASE_URL') {
      return val;
    }
  }
  throw new Error('TEST_DATABASE_URL not found in backend/.env');
}

const testDbUrl = loadTestDatabaseUrl();
const dbName = new URL(testDbUrl.replace('postgresql+psycopg://', 'postgresql://')).pathname.replace(/^\//, '');
if (!dbName.endsWith('_test')) {
  throw new Error(`Refusing to run E2E against a database not ending in _test: ${dbName}`);
}
if (dbName === 'triem_ngac_images_preview_test') throw new Error('Acceptance preview database is never a test suite');
if (process.env.E2E_SUITE === 'document-images' && dbName !== 'triem_ngac_document_images_test') {
  throw new Error('Document images E2E requires triem_ngac_document_images_test');
}
console.log(`E2E database: ${dbName}`);

const customDataDir = Boolean(process.env.DATA_DIR);
const tempDataDir = customDataDir
  ? path.resolve(process.env.DATA_DIR)
  : fs.mkdtempSync(path.join(os.tmpdir(), 'triem-ngac-e2e-data-'));
fs.mkdirSync(tempDataDir, { recursive: true });
const tempFixturesDir = fs.mkdtempSync(path.join(os.tmpdir(), 'triem-ngac-e2e-fixtures-'));

const backendEnv = {
  ...process.env,
  PYTHONDONTWRITEBYTECODE: '1',
  DATABASE_URL: testDbUrl,
  DATA_DIR: tempDataDir,
  SESSION_SECRET: process.env.SESSION_SECRET || crypto.randomBytes(32).toString('base64url'),
  ALLOWED_ORIGINS: JSON.stringify([`http://127.0.0.1:${VITE_PORT}`]),
};

function runPythonSync(args, extraEnv = {}) {
  const res = spawnSync(pythonExe, args, {
    cwd: backendDir,
    env: { ...backendEnv, ...extraEnv },
    encoding: 'utf8',
  });
  if (res.status !== 0) {
    throw new Error(`Python failed (${args.join(' ')}):\n${res.stdout}\n${res.stderr}`);
  }
  return res.stdout;
}

// 1. Migrate _test DB to head
runPythonSync(['-m', 'alembic', 'upgrade', 'head']);

// 2. Generate PDF/text fixtures into tempFixturesDir
runPythonSync([
  '-c',
  `from pathlib import Path; from tests.fixtures.generate_documents import generate_documents; generate_documents(Path(${JSON.stringify(tempFixturesDir)}))`,
]);
runPythonSync(['-c', `from pathlib import Path; from tests.fixtures.generate_import_images import generate_import_images; generate_import_images(Path(${JSON.stringify(tempFixturesDir)}))`]);

let apiProc = null;
let workerProc = null;
let viteProc = null;
let shuttingDown = false;

function killProc(proc) {
  return new Promise((resolve) => {
    if (!proc || proc.exitCode !== null) {
      resolve();
      return;
    }
    proc.once('exit', () => resolve());
    if (process.platform === 'win32') {
      spawnSync('taskkill', ['/pid', String(proc.pid), '/T', '/F'], { stdio: 'ignore' });
    } else {
      proc.kill('SIGTERM');
    }
    setTimeout(() => resolve(), 3000);
  });
}

function startApi() {
  // Access logs are unused; an unread stdout pipe can fill and block the API on long runs.
  const proc = spawn(
    pythonExe,
    ['-m', 'uvicorn', 'app.main:create_app', '--factory', '--host', '127.0.0.1', '--port', String(API_PORT)],
    { cwd: backendDir, env: backendEnv, stdio: ['ignore', 'ignore', 'pipe'] },
  );
  proc.stderr.on('data', (d) => process.stderr.write(`[api] ${d}`));
  apiProc = proc;
}

function startWorker() {
  const proc = spawn(
    pythonExe,
    ['-m', 'app.imports.worker'],
    { cwd: backendDir, env: backendEnv, stdio: ['ignore', 'ignore', 'pipe'] },
  );
  proc.stderr.on('data', (d) => process.stderr.write(`[worker] ${d}`));
  workerProc = proc;
}

function startVite() {
  const viteBin = process.platform === 'win32'
    ? path.join(frontendDir, 'node_modules', '.bin', 'vite.cmd')
    : path.join(frontendDir, 'node_modules', '.bin', 'vite');
  const proc = spawn(
    viteBin,
    ['--host', '127.0.0.1', '--port', String(VITE_PORT), '--bypass-lock'],
    {
      cwd: frontendDir,
      env: {
        ...process.env,
        VITE_PORT: String(VITE_PORT),
        VITE_API_TARGET: `http://127.0.0.1:${API_PORT}`,
      },
      shell: process.platform === 'win32',
      stdio: ['ignore', 'ignore', 'pipe'],
    },
  );
  proc.stderr.on('data', (d) => process.stderr.write(`[vite] ${d}`));
  viteProc = proc;
}

async function waitForHealth(timeoutMs = 20_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${API_PORT}/api/v1/health`);
      if (res.ok) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error('API health check timed out');
}

function resetDb() {
  runPythonSync([
    '-c',
    `import os
from sqlalchemy import create_engine, text
from sqlalchemy.engine import make_url
url = make_url(os.environ['DATABASE_URL'])
assert url.database.endswith('_test')
eng = create_engine(url)
with eng.begin() as conn:
    conn.execute(text('TRUNCATE choices, questions, chapters, banks CASCADE'))
eng.dispose()`,
  ]);
}

function markJobInterrupted(jobId) {
  runPythonSync([
    '-c',
    `import os
from uuid import UUID
from sqlalchemy import create_engine, text
from sqlalchemy.engine import make_url
url = make_url(os.environ['DATABASE_URL'])
assert url.database.endswith('_test')
eng = create_engine(url)
with eng.begin() as conn:
    conn.execute(text("UPDATE import_jobs SET state='interrupted', error_code='worker_restarted', error_message='Previous import process stopped' WHERE id=:id"), {'id': str(UUID(${JSON.stringify(jobId)}))})
eng.dispose()`,
  ]);
}

const controlServer = http.createServer(async (req, res) => {
  try {
    if (req.method === 'GET' && req.url === '/info') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ fixturesDir: tempFixturesDir, dataDir: tempDataDir, apiPort: API_PORT }));
      return;
    }
    if (req.method === 'POST' && req.url === '/reset-db') {
      resetDb();
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    if (req.method === 'POST' && req.url === '/restart-backend') {
      await killProc(workerProc);
      await killProc(apiProc);
      startApi();
      await waitForHealth();
      startWorker();
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    if (req.method === 'POST' && req.url === '/stop-worker') {
      await killProc(workerProc);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    if (req.method === 'POST' && req.url === '/start-worker') {
      if (!workerProc || workerProc.exitCode !== null) {
        startWorker();
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    if (req.method === 'POST' && req.url?.startsWith('/interrupt-job/')) {
      const jobId = req.url.slice('/interrupt-job/'.length);
      markJobInterrupted(jobId);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    res.writeHead(404);
    res.end();
  } catch (err) {
    res.writeHead(500, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: String(err) }));
  }
});

async function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  controlServer.close();
  await Promise.all([killProc(viteProc), killProc(workerProc), killProc(apiProc)]);
  if (!customDataDir) {
    fs.rmSync(tempDataDir, { recursive: true, force: true });
  }
  fs.rmSync(tempFixturesDir, { recursive: true, force: true });
  process.exit(0);
}

process.on('SIGINT', () => void shutdown());
process.on('SIGTERM', () => void shutdown());

controlServer.listen(CONTROL_PORT, '127.0.0.1', async () => {
  try {
    resetDb();
    startApi();
    await waitForHealth();
    startWorker();
    startVite();
  } catch (err) {
    console.error('Failed to start E2E stack:', err);
    await shutdown();
  }
});
