import { execFile, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream as NodeWebReadableStream } from 'node:stream/web';
import { promisify } from 'node:util';
import express from 'express';
import type { Request, Response } from 'express';
import { extractMedia } from './server/extractors.ts';
import {
  USER_AGENT,
  UserInputError,
  assertPublicUrl,
  downloadTokens,
  safeFetch,
  sanitizeDownloadFilename,
} from './server/security.ts';
import { getFfmpegPath, isFfmpegAvailable } from './server/ytdlp.ts';

const execFileAsync = promisify(execFile);

const PORT = Number(process.env.PORT) || 3000;
const HOST = '0.0.0.0';
const MUX_TMP_ROOT = '/tmp/sharesave-mux';
const MAX_MUX_TRACK_BYTES = 250 * 1024 * 1024;

function buildFfmpegHeaderArg(headers: Record<string, string>): string | null {
  const entries = Object.entries({ 'User-Agent': USER_AGENT, ...headers });
  if (entries.length === 0) return null;
  return entries.map(([k, v]) => `${k}: ${v}\r\n`).join('');
}

async function downloadTrackToFile(
  url: string,
  headers: Record<string, string>,
  destPath: string,
): Promise<void> {
  const { response } = await safeFetch(url, { method: 'GET', headers }, 45_000, 5);
  if (!response.ok || !response.body) {
    await response.body?.cancel().catch(() => {});
    throw new Error(`Upstream track returned HTTP ${response.status}`);
  }

  const contentLength = Number(response.headers.get('content-length'));
  if (Number.isFinite(contentLength) && contentLength > MAX_MUX_TRACK_BYTES) {
    await response.body.cancel().catch(() => {});
    throw new Error('Video track exceeds maximum supported size');
  }

  let received = 0;
  const nodeStream = Readable.fromWeb(
    response.body as unknown as NodeWebReadableStream<Uint8Array>,
  );
  nodeStream.on('data', (chunk: Buffer) => {
    received += chunk.byteLength;
    if (received > MAX_MUX_TRACK_BYTES) {
      nodeStream.destroy(new Error('Video track exceeds maximum supported size'));
    }
  });

  await pipeline(nodeStream, fs.createWriteStream(destPath));
}

function streamFfmpeg(
  ffmpegBin: string,
  res: Response,
  args: string[],
  filename: string,
  inline: boolean,
): void {
  const child = spawn(ffmpegBin, args, {
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });

  let started = false;
  let stderrTail = '';

  child.stderr.on('data', (chunk: Buffer) => {
    stderrTail = (stderrTail + chunk.toString('utf8')).slice(-600);
  });

  child.stdout.once('data', (firstChunk: Buffer) => {
    started = true;
    res.status(200);
    res.setHeader('Content-Type', 'video/mp4');
    res.setHeader(
      'Content-Disposition',
      `${inline ? 'inline' : 'attachment'}; filename="${filename}"`,
    );
    res.setHeader('Cache-Control', 'private, no-store');
    res.write(firstChunk);
    child.stdout.pipe(res);
  });

  child.on('error', () => {
    if (!started && !res.headersSent) {
      res.status(502).json({ error: 'Video stream conversion failed on server' });
    } else {
      res.destroy();
    }
  });

  child.on('close', (code) => {
    if (!started && !res.headersSent) {
      console.error('ffmpeg failed before streaming:', code, stderrTail);
      res.status(502).json({ error: 'Failed to prepare video stream for download' });
    }
  });

  res.on('close', () => {
    if (!child.killed) {
      child.kill('SIGTERM');
    }
  });
}

async function startServer(): Promise<void> {
  const app = express();
  app.use(express.json({ limit: '64kb' }));

  app.get('/api/health', async (_req: Request, res: Response) => {
    res.json({ ok: true, ffmpeg: await isFfmpegAvailable() });
  });

  app.post('/api/extract', async (req: Request, res: Response) => {
    const input = typeof req.body?.input === 'string' ? req.body.input.trim() : '';
    if (!input) {
      res.status(400).json({ error: 'Paste a video link first' });
      return;
    }

    try {
      const resolved = await extractMedia(input);
      res.json(resolved);
    } catch (err) {
      if (err instanceof UserInputError) {
        res.status(err.statusCode).json({ error: err.message });
        return;
      }
      const message =
        err instanceof Error && err.name === 'AbortError'
          ? 'Timed out while resolving video link'
          : err instanceof Error && err.message
            ? err.message
            : 'Could not find a video in this link';
      res.status(502).json({ error: message });
    }
  });

  app.get('/api/download', async (req: Request, res: Response) => {
    const token = typeof req.query.token === 'string' ? req.query.token.trim() : '';
    const inline = req.query.inline === '1';

    if (!token || !/^[a-zA-Z0-9_-]{16,64}$/.test(token)) {
      res.status(400).json({ error: 'Invalid download token' });
      return;
    }

    const job = downloadTokens.get(token);
    if (!job) {
      res.status(410).json({
        error: 'Download link expired. Paste or re-extract the video link to generate a fresh download.',
      });
      return;
    }

    const safeFilename = sanitizeDownloadFilename(job.filename);

    try {
      if (job.mode === 'direct') {
        await assertPublicUrl(job.url);

        const headers: Record<string, string> = { ...job.headers };
        if (typeof req.headers.range === 'string') {
          headers.Range = req.headers.range;
        }

        const { response: upstream } = await safeFetch(
          job.url,
          { method: 'GET', headers },
          35_000,
          5,
        );

        if (!upstream.ok && upstream.status !== 206) {
          await upstream.body?.cancel().catch(() => {});
          res.status(502).json({ error: 'Upstream video stream unavailable' });
          return;
        }

        res.status(upstream.status);
        res.setHeader('Content-Type', upstream.headers.get('content-type') || job.mimeType);
        const contentLength = upstream.headers.get('content-length');
        if (contentLength) res.setHeader('Content-Length', contentLength);
        const contentRange = upstream.headers.get('content-range');
        if (contentRange) res.setHeader('Content-Range', contentRange);
        const acceptRanges = upstream.headers.get('accept-ranges');
        if (acceptRanges) res.setHeader('Accept-Ranges', acceptRanges);

        res.setHeader(
          'Content-Disposition',
          `${inline ? 'inline' : 'attachment'}; filename="${safeFilename}"`,
        );
        res.setHeader('Cache-Control', 'private, max-age=300');

        if (!upstream.body) {
          res.end();
          return;
        }

        const nodeStream = Readable.fromWeb(
          upstream.body as unknown as NodeWebReadableStream<Uint8Array>,
        );
        nodeStream.on('error', () => {
          if (!res.headersSent) {
            res.status(502).end();
          } else {
            res.destroy();
          }
        });
        res.on('close', () => {
          nodeStream.destroy();
        });
        nodeStream.pipe(res);
        return;
      }

      if (job.mode === 'mux') {
        const ffmpegBin = await getFfmpegPath();
        if (!ffmpegBin) {
          res.status(503).json({ error: 'FFmpeg is unavailable for video/audio merging' });
          return;
        }
        await assertPublicUrl(job.videoUrl);
        await assertPublicUrl(job.audioUrl);

        // Fetch both tracks with Node's safeFetch to temp files, then mux locally with +faststart
        // (avoids static ffmpeg TLS/DNS issues in gVisor and produces seekable MP4s with Content-Length)
        const workDir = path.join(MUX_TMP_ROOT, crypto.randomBytes(12).toString('hex'));
        const videoPath = path.join(workDir, 'video.mp4');
        const audioPath = path.join(workDir, 'audio.mp4');
        const outPath = path.join(workDir, 'output.mp4');

        try {
          await fsp.mkdir(workDir, { recursive: true });
          await Promise.all([
            downloadTrackToFile(job.videoUrl, job.headers, videoPath),
            downloadTrackToFile(job.audioUrl, job.headers, audioPath),
          ]);

          const codecArgs = job.transcodeAudio
            ? ['-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k']
            : ['-c', 'copy'];

          await execFileAsync(
            ffmpegBin,
            [
              '-y',
              '-hide_banner',
              '-loglevel',
              'error',
              '-i',
              videoPath,
              '-i',
              audioPath,
              '-map',
              '0:v:0',
              '-map',
              '1:a:0',
              ...codecArgs,
              '-shortest',
              '-movflags',
              '+faststart',
              outPath,
            ],
            { timeout: 60_000, windowsHide: true },
          );

          const stat = await fsp.stat(outPath);
          res.status(200);
          res.setHeader('Content-Type', 'video/mp4');
          res.setHeader('Content-Length', String(stat.size));
          res.setHeader(
            'Content-Disposition',
            `${inline ? 'inline' : 'attachment'}; filename="${safeFilename}"`,
          );
          res.setHeader('Cache-Control', 'private, no-store');

          const readStream = fs.createReadStream(outPath);
          await pipeline(readStream, res);
        } finally {
          await fsp.rm(workDir, { recursive: true, force: true }).catch(() => {});
        }
        return;
      }

      if (job.mode === 'hls') {
        const ffmpegBin = await getFfmpegPath();
        if (!ffmpegBin) {
          res.status(503).json({ error: 'FFmpeg is unavailable for HLS stream conversion' });
          return;
        }
        await assertPublicUrl(job.hlsUrl);
        const headerArg = buildFfmpegHeaderArg(job.headers);
        const args: string[] = [
          '-hide_banner',
          '-loglevel',
          'error',
          '-protocol_whitelist',
          'https,http,tls,tcp,crypto',
        ];
        if (headerArg) args.push('-headers', headerArg);
        args.push(
          '-i',
          job.hlsUrl,
          '-c',
          'copy',
          '-bsf:a',
          'aac_adtstoasc',
          '-movflags',
          'frag_keyframe+empty_moov',
          '-f',
          'mp4',
          'pipe:1',
        );
        streamFfmpeg(ffmpegBin, res, args, safeFilename, inline);
      }
    } catch {
      if (!res.headersSent) {
        res.status(502).json({ error: 'Failed to stream video download' });
      }
    }
  });

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false, ws: false },
      appType: 'spa',
    });

    // HMR is disabled in this environment; serve a WebSocket-free /@vite/client shim
    // preserving Vite CSS injection and HMR API exports without opening a failing WebSocket.
    app.get('/@vite/client', (_req: Request, res: Response) => {
      res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache');
      res.send(`
const sheetsMap = new Map();
export function updateStyle(id, content) {
  let style = sheetsMap.get(id);
  if (!style) {
    style = document.createElement('style');
    style.setAttribute('type', 'text/css');
    style.setAttribute('data-vite-dev-id', id);
    document.head.appendChild(style);
    sheetsMap.set(id, style);
  }
  style.textContent = content;
}
export function removeStyle(id) {
  const style = sheetsMap.get(id);
  if (style) {
    document.head.removeChild(style);
    sheetsMap.delete(id);
  }
}
export function createHotContext() {
  return {
    data: {},
    accept() {},
    acceptExports() {},
    dispose() {},
    prune() {},
    decline() {},
    invalidate() {},
    on() {},
    off() {},
    send() {},
  };
}
export function injectQuery(url, queryToInject) {
  if (url[0] !== '.' && url[0] !== '/') return url;
  const pathname = url.replace(/[?#].*$/, '');
  const { search, hash } = new URL(url, 'http://vite.dev');
  return pathname + '?' + queryToInject + (search ? '&' + search.slice(1) : '') + (hash || '');
}
export class ErrorOverlay extends HTMLElement {}
`);
    });

    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req: Request, res: Response) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, HOST, () => {
    console.log(`ShareSave server listening on http://${HOST}:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start ShareSave server:', err);
  process.exit(1);
});
