#!/usr/bin/env node
// nexa-ajan daemon: 127.0.0.1'de Claude Code HTTP hook'larını alır, maskeler, yayınlar.
//
//   node src/daemon.mjs              # Supabase'e yazar (.env gerekir)
//   node src/daemon.mjs --dry-run    # yalnız terminal + /stream
//   seçenekler: --config yol/config.json, --quiet (olay satırlarını yazma)
//
// Uçlar:  POST /hook   (Claude Code; her zaman hemen 200 {})
//         GET  /stream (SSE, yalnız maskelenmiş olay)
//         GET  /yayin  (yayın sayfası)
//         GET  /health

import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { validateConfig } from './sanitize.mjs';
import { Sessions } from './sessions.mjs';
import { createPipeline } from './pipeline.mjs';
import { createSseSink } from './sink-sse.mjs';
import { readEnv, startSupabase } from './sink-supabase.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MAX_BODY = 10 * 1024 * 1024; // Write araçları büyük içerik taşıyabilir
const SWEEP_MS = 30 * 1000;

const ACTION_TEXT = {
  arastiriyor: 'araştırıyor', inceliyor: 'inceliyor', tasarliyor: 'tasarlıyor', kodluyor: 'kodluyor',
  'test-ediyor': 'test ediyor', calistiriyor: 'çalıştırıyor', planliyor: 'planlıyor',
  'ekip-yonetiyor': 'ekip yönetiyor', dusunuyor: 'düşünüyor', bitirdi: 'bitirdi',
};

const stamp = (ms) => new Date(ms).toLocaleTimeString('tr-TR', { hour12: false });

export function formatLine(ev, config) {
  const name = config.agentNames?.[ev.slot] ?? ev.slot;
  const parts = [`şerit ${ev.lane}`, name, ev.state];
  if (ev.action) parts.push(ACTION_TEXT[ev.action] ?? ev.action);
  if (ev.tool) parts.push(ev.tool);
  parts.push(ev.task);
  return `[${stamp(ev.at)}] ${parts.join(' · ')}`;
}

export async function loadConfig(file) {
  const config = JSON.parse(await readFile(file, 'utf8'));
  const errors = validateConfig(config);
  if (errors.length) {
    const err = new Error(`config.json geçersiz:\n  - ${errors.join('\n  - ')}`);
    err.code = 'CONFIG';
    throw err;
  }
  return Object.freeze({ port: 4317, broadcastDelaySec: 0, ...config });
}

/**
 * @param {{ config: object, sinks?: { send: (ev: object) => void, close?: () => Promise<void> }[],
 *           echo?: boolean, log?: (line: string) => void, port?: number }} opts
 *   echo: maskelenmiş her olayı log'a satır olarak da yaz.
 */
export function startDaemon({ config, sinks = [], echo = true, log = console.log, port = config.port }) {
  const sse = createSseSink();
  const sessions = new Sessions({ slots: config.slots });
  const delayMs = Math.max(0, Number(config.broadcastDelaySec) || 0) * 1000;

  const deliver = (ev) => {
    sse.send(ev);
    for (const sink of sinks) {
      try {
        sink.send(ev);
      } catch {
        log(`[${stamp(Date.now())}] çıkış hatası`);
      }
    }
    if (echo) log(formatLine(ev, config));
  };
  const emit = delayMs ? (ev) => setTimeout(deliver, delayMs, ev).unref() : deliver;

  const pipeline = createPipeline({
    config,
    sessions,
    emit,
    // Neden metni ham değer içermez (bkz. sanitize.guard).
    onBlocked: (reason, lane) => log(`[${stamp(Date.now())}] engellendi · şerit ${lane ?? '?'} · ${reason}`),
  });

  const sweeper = setInterval(() => pipeline.sweep(), SWEEP_MS);
  sweeper.unref();

  let allowedHosts;
  const server = http.createServer((req, res) => {
    // Tarayıcıdan gelen sahte istekleri (CSRF, DNS rebinding) reddet.
    if (!allowedHosts.has(req.headers.host ?? '')) return void res.writeHead(421).end();
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');

    if (req.method === 'POST' && url.pathname === '/hook') {
      if (req.headers.origin) return void res.writeHead(403).end();
      const chunks = [];
      let size = 0;
      let tooBig = false;
      req.on('data', (c) => {
        size += c.length;
        if (size > MAX_BODY) tooBig = true;
        else chunks.push(c);
      });
      req.on('end', () => {
        // Claude Code'u asla bekletme, asla karar verme.
        res.writeHead(200, { 'content-type': 'application/json' }).end('{}');
        if (tooBig) return;
        let raw;
        try {
          raw = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        } catch {
          return;
        }
        try {
          pipeline.handle(raw);
        } catch {
          log(`[${stamp(Date.now())}] engellendi · işleme hatası`);
        }
      });
      return;
    }

    if (req.method === 'GET' && url.pathname === '/stream') return void sse.attach(req, res);

    if (req.method === 'GET' && url.pathname === '/health') {
      res.writeHead(200, { 'content-type': 'application/json' });
      return void res.end(JSON.stringify({ ok: true, lanes: sessions.activeLanes() }));
    }

    if (req.method === 'GET' && url.pathname === '/yayin') {
      readFile(path.join(ROOT, 'public', 'yayin.html')).then(
        (html) => res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }).end(html),
        () => res.writeHead(404).end(),
      );
      return;
    }

    res.writeHead(404).end();
  });

  const ready = new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      const actual = server.address().port;
      allowedHosts = new Set([`127.0.0.1:${actual}`, `localhost:${actual}`]);
      resolve(actual);
    });
  });

  let stopping;
  const stop = () =>
    (stopping ??= (async () => {
      clearInterval(sweeper);
      sse.close();
      await Promise.allSettled(sinks.map((s) => s.close?.()));
      await new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections?.();
      });
    })());

  return { ready, stop, pipeline };
}

async function main() {
  const args = process.argv.slice(2);
  const dryRun = args.includes('--dry-run');
  const quiet = args.includes('--quiet');
  const ci = args.indexOf('--config');
  const file = ci >= 0 ? path.resolve(args[ci + 1]) : path.join(ROOT, 'config.json');

  let config;
  try {
    config = await loadConfig(file);
  } catch (e) {
    console.error(e.code === 'CONFIG' ? e.message : `config okunamadı: ${file}\n  ${e.message}`);
    process.exit(1);
  }
  const sinks = [];
  if (!dryRun) {
    const envFile = path.join(ROOT, '.env');
    try {
      process.loadEnvFile(envFile);
      sinks.push(startSupabase({ env: readEnv(), config, log: console.log }));
    } catch (e) {
      console.error(`${e.message}\n(.env: ${envFile}; Supabase'siz denemek için --dry-run)`);
      process.exit(1);
    }
  }

  const d = startDaemon({ config, sinks, echo: !quiet });
  const port = await d.ready.catch((e) => {
    console.error(`dinlenemedi: ${e.message}`);
    process.exit(1);
  });
  console.log(`nexa-ajan · ${dryRun ? 'dry-run' : 'supabase'} · http://127.0.0.1:${port}  (/yayin, /stream, /health)`);
  const quit = () => d.stop().then(() => process.exit(0));
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK']) process.on(sig, quit);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
