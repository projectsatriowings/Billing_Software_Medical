import { spawn, spawnSync } from 'node:child_process';
import net from 'node:net';
import esbuild from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Ensure the working directory is always the billing-platform project root
const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
process.chdir(rootDir);

try { process.loadEnvFile('.env'); } catch { }
try { process.loadEnvFile('server/.env'); } catch { }
const port = Number(process.env.PORT || 3000);

function checkPortAvailable(targetPort) {
  return new Promise((resolve) => {
    const tester = net.createServer();
    tester.once('error', () => resolve(false));
    tester.once('listening', () => {
      tester.close(() => resolve(true));
    });
    tester.listen(targetPort);
  });
}

async function startDev() {
  const [httpFree, httpsFree] = await Promise.all([
    checkPortAvailable(port),
    checkPortAvailable(port + 443),
  ]);
  if (!httpFree || !httpsFree) {
    console.error(
      `\n❌ Port ${!httpFree ? port : port + 443} is already in use by another running server instance.\n   Close the duplicate terminal/process first, then run "npm run dev" again.\n`,
    );
    process.exit(1);
  }

  const distDir = path.resolve('client/dist');
  if (!fs.existsSync(distDir)) {
    fs.mkdirSync(distDir, { recursive: true });
  }

  // Copy public assets recursively
  const publicDir = path.resolve('client/public');
  if (fs.existsSync(publicDir)) {
    fs.cpSync(publicDir, distDir, { recursive: true });
  }

  console.log('Starting esbuild watch mode for client...');
  const ctx = await esbuild.context({
    entryPoints: ['client/src/index.tsx'],
    bundle: true,
    outfile: 'client/dist/bundle.js',
    sourcemap: true,
    loader: {
      '.tsx': 'tsx',
      '.ts': 'ts',
      '.css': 'css',
    },
    define: {
      'process.env.NODE_ENV': '"development"',
    },
  });

  await ctx.watch();
  console.log('Client esbuild watcher active.');
  console.log(`\n==================================================`);
  console.log(` A2Z Billing Application Ready`);
  console.log(` Open in your browser: http://localhost:${port}`);
  console.log(`==================================================\n`);

  console.log('Starting backend server with tsx and --watch (scoped to server/src, shared)...');
  const server = spawn('node', ['--watch-path=server/src', '--watch-path=shared', '--import', 'tsx', 'server/src/index.ts'], {
    stdio: 'inherit',
    env: process.env,
  });

  // Automatically start cloudflared quick tunnel for effortless mobile scanner HTTPS (using http2 to prevent NAT/UDP drops)
  let tunnelProcess;
  try {
    tunnelProcess = spawn('npx', ['-y', 'cloudflared', 'tunnel', '--protocol', 'http2', '--url', `http://localhost:${port}`], {
      shell: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    const onTunnelData = (chunk) => {
      const text = chunk.toString();
      const match = text.match(/https:\/\/[a-zA-Z0-9-]+\.trycloudflare\.com/);
      if (match) {
        const tunnelUrl = match[0];
        console.log(`\n📱 [Mobile Scanner] Public HTTPS QR ready: ${tunnelUrl}\n`);
        setTimeout(() => {
          fetch(`http://localhost:${port}/api/scanner/tunnel`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ url: tunnelUrl }),
          }).catch(() => { });
        }, 1200);
      }
    };

    tunnelProcess.stdout?.on('data', onTunnelData);
    tunnelProcess.stderr?.on('data', onTunnelData);
  } catch (err) {
    console.warn('Could not launch automatic tunnel:', err);
  }

  const cleanup = () => {
    try {
      if (process.platform === 'win32') {
        if (server.pid) spawnSync('taskkill', ['/pid', server.pid.toString(), '/f', '/t']);
        if (tunnelProcess?.pid) spawnSync('taskkill', ['/pid', tunnelProcess.pid.toString(), '/f', '/t']);
      } else {
        server.kill('SIGINT');
        tunnelProcess?.kill('SIGINT');
      }
    } catch { }
    try { ctx.dispose(); } catch { }
    process.exit(0);
  };

  process.on('SIGINT', cleanup);
  process.on('SIGTERM', cleanup);

  server.on('close', (code) => {
    try {
      if (process.platform === 'win32' && tunnelProcess?.pid) {
        spawnSync('taskkill', ['/pid', tunnelProcess.pid.toString(), '/f', '/t']);
      } else {
        tunnelProcess?.kill('SIGINT');
      }
    } catch { }
    try { ctx.dispose(); } catch { }
    process.exit(code || 0);
  });
}

startDev().catch((err) => {
  console.error('Dev failed:', err);
  process.exit(1);
});
