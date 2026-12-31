import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import net from 'node:net';

export const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

export class UserInputError extends Error {
  statusCode: number;

  constructor(message: string, statusCode = 400) {
    super(message);
    this.statusCode = statusCode;
  }
}

const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'localhost.localdomain',
  'metadata',
  'metadata.google.internal',
  'metadata.goog',
  'instance-data',
]);

function isPrivateIPv4(ip: string): boolean {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = parts;
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 0 && parts[2] === 0) return true; // 192.0.0.0/24
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 benchmark
  if (a >= 224) return true; // multicast & reserved
  return false;
}

function isPrivateIPv6(rawIp: string): boolean {
  const ip = rawIp.toLowerCase().replace(/^\[|\]$/g, '').split('%')[0];
  if (ip === '::' || ip === '::1') return true;

  // Handle IPv4-mapped IPv6 addresses: ::ffff:127.0.0.1 or ::ffff:7f00:1
  if (ip.startsWith('::ffff:')) {
    const tail = ip.slice(7);
    if (net.isIPv4(tail)) {
      return isPrivateIPv4(tail);
    }
    const hexParts = tail.split(':');
    if (hexParts.length === 2) {
      const hi = parseInt(hexParts[0], 16);
      const lo = parseInt(hexParts[1], 16);
      if (!Number.isNaN(hi) && !Number.isNaN(lo)) {
        const ipv4 = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
        return isPrivateIPv4(ipv4);
      }
    }
    return true;
  }

  // Unique local (fc00::/7), link-local (fe80::/10), multicast (ff00::/8)
  const firstSegment = ip.split(':')[0] || '0';
  const firstVal = parseInt(firstSegment, 16);
  if (Number.isNaN(firstVal)) return true;
  if ((firstVal & 0xfe00) === 0xfc00) return true; // fc00::/7
  if ((firstVal & 0xffc0) === 0xfe80) return true; // fe80::/10
  if ((firstVal & 0xff00) === 0xff00) return true; // ff00::/8
  if (firstVal === 0x0100) return true; // discard-only
  return false;
}

export function isPrivateIpAddress(ip: string): boolean {
  const clean = ip.replace(/^\[|\]$/g, '');
  const version = net.isIP(clean);
  if (version === 4) return isPrivateIPv4(clean);
  if (version === 6) return isPrivateIPv6(clean);
  return true;
}

export async function assertPublicUrl(rawUrl: string): Promise<URL> {
  if (!rawUrl || rawUrl.length > 4096) {
    throw new UserInputError('Invalid URL', 400);
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new UserInputError('No valid video link found', 400);
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new UserInputError('Only http:// and https:// video links are supported', 400);
  }

  if (parsed.username || parsed.password) {
    throw new UserInputError('URLs with embedded credentials are not allowed', 400);
  }

  const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    !hostname ||
    BLOCKED_HOSTNAMES.has(hostname) ||
    hostname.endsWith('.localhost') ||
    hostname.endsWith('.local') ||
    hostname.endsWith('.internal') ||
    hostname.endsWith('.home.arpa')
  ) {
    throw new UserInputError('This host is not allowed', 400);
  }

  if (net.isIP(hostname)) {
    if (isPrivateIpAddress(hostname)) {
      throw new UserInputError('Private or local network URLs are not allowed', 400);
    }
    return parsed;
  }

  let records: Array<{ address: string }>;
  try {
    records = await dns.lookup(hostname, { all: true, verbatim: true });
  } catch {
    throw new UserInputError(`Could not resolve host "${hostname}"`, 400);
  }

  if (records.length === 0) {
    throw new UserInputError(`Could not resolve host "${hostname}"`, 400);
  }

  for (const record of records) {
    if (isPrivateIpAddress(record.address)) {
      throw new UserInputError('Private or local network URLs are not allowed', 400);
    }
  }

  return parsed;
}

export async function safeFetch(
  rawUrl: string,
  init: RequestInit = {},
  timeoutMs = 12_000,
  maxRedirects = 5,
): Promise<{ response: globalThis.Response; finalUrl: string }> {
  let currentUrl = rawUrl;

  for (let hop = 0; hop <= maxRedirects; hop++) {
    await assertPublicUrl(currentUrl);

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    let res: globalThis.Response;
    try {
      res = await fetch(currentUrl, {
        ...init,
        redirect: 'manual',
        signal: controller.signal,
        headers: {
          'User-Agent': USER_AGENT,
          ...(init.headers || {}),
        },
      });
    } finally {
      clearTimeout(timer);
    }

    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get('location');
      await res.body?.cancel().catch(() => {});
      if (!location || hop === maxRedirects) {
        return { response: res, finalUrl: currentUrl };
      }
      currentUrl = new URL(location, currentUrl).toString();
      continue;
    }

    return { response: res, finalUrl: currentUrl };
  }

  throw new UserInputError('Too many redirects while loading URL', 400);
}

export function sanitizeHeaderMap(
  headers?: Record<string, string>,
): Record<string, string> {
  const safe: Record<string, string> = {};
  if (!headers) return safe;
  const allowed = new Set([
    'user-agent',
    'referer',
    'accept',
    'accept-language',
    'origin',
  ]);
  for (const [k, v] of Object.entries(headers)) {
    const lower = k.toLowerCase();
    if (allowed.has(lower) && typeof v === 'string' && !/[\r\n]/.test(v) && v.length < 1024) {
      safe[k] = v;
    }
  }
  return safe;
}

export function buildSafeFilename(title: string, ext = 'mp4', suffix = ''): string {
  const cleanExt = ext.toLowerCase().replace(/[^a-z0-9]/g, '') || 'mp4';
  const safeSlug =
    title
      .replace(/[^a-zA-Z0-9_-]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 48) || `video_${Date.now()}`;
  return `sharesave_${safeSlug}${suffix}.${cleanExt}`;
}

export function sanitizeDownloadFilename(raw: string, fallbackExt = 'mp4'): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9._-]+/g, '_').replace(/^\.+/, '');
  if (!cleaned) return `sharesave_${Date.now()}.${fallbackExt}`;
  return cleaned.includes('.') ? cleaned : `${cleaned}.${fallbackExt}`;
}

export type DownloadJobInput =
  | {
      mode: 'direct';
      url: string;
      headers: Record<string, string>;
      filename: string;
      mimeType: string;
    }
  | {
      mode: 'mux';
      videoUrl: string;
      audioUrl: string;
      headers: Record<string, string>;
      filename: string;
      mimeType: string;
      transcodeAudio?: boolean;
    }
  | {
      mode: 'hls';
      hlsUrl: string;
      headers: Record<string, string>;
      filename: string;
      mimeType: string;
    };

export type DownloadJob = DownloadJobInput & { createdAt: number };

const MAX_TOKENS = 500;
const TOKEN_TTL_MS = 30 * 60 * 1000;

class DownloadTokenStore {
  private readonly store = new Map<string, DownloadJob>();

  register(job: DownloadJobInput): string {
    this.prune();
    if (this.store.size >= MAX_TOKENS) {
      const oldestKey = this.store.keys().next().value;
      if (oldestKey) this.store.delete(oldestKey);
    }
    const token = crypto.randomBytes(18).toString('base64url');
    this.store.set(token, { ...job, createdAt: Date.now() });
    return token;
  }

  get(token: string): DownloadJob | null {
    const job = this.store.get(token);
    if (!job) return null;
    if (Date.now() - job.createdAt > TOKEN_TTL_MS) {
      this.store.delete(token);
      return null;
    }
    return job;
  }

  private prune(): void {
    const now = Date.now();
    for (const [k, v] of this.store.entries()) {
      if (now - v.createdAt > TOKEN_TTL_MS) {
        this.store.delete(k);
      }
    }
  }
}

export const downloadTokens = new DownloadTokenStore();
