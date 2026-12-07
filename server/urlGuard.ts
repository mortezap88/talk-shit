import dns from 'node:dns/promises';
import net from 'node:net';

const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'localhost.localdomain',
  'ip6-localhost',
  'ip6-loopback',
  'metadata.google.internal',
  'metadata.goog',
]);

const BLOCKED_HOST_SUFFIXES = [
  '.localhost',
  '.local',
  '.internal',
  '.localdomain',
  '.home.arpa',
];

function stripIpv6Zone(ip: string): string {
  const pct = ip.indexOf('%');
  return pct === -1 ? ip : ip.slice(0, pct);
}

function ipv4BytesFromString(ip: string): [number, number, number, number] | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  const nums = parts.map((p) => {
    if (!/^\d+$/.test(p)) return -1;
    return Number(p);
  });
  if (nums.some((n) => n < 0 || n > 255)) return null;
  return [nums[0], nums[1], nums[2], nums[3]];
}

function isPrivateOrReservedIpv4Bytes(b: [number, number, number, number]): boolean {
  const [a, c, d] = [b[0], b[1], b[2]];
  if (a === 0) return true; // 0.0.0.0/8 ("this" network)
  if (a === 10) return true; // 10.0.0.0/8 (RFC1918)
  if (a === 100 && c >= 64 && c <= 127) return true; // 100.64.0.0/10 (CGNAT)
  if (a === 127) return true; // 127.0.0.0/8 (loopback)
  if (a === 169 && c === 254) return true; // 169.254.0.0/16 (link-local & cloud metadata)
  if (a === 172 && c >= 16 && c <= 31) return true; // 172.16.0.0/12 (RFC1918)
  if (a === 192 && c === 0 && d === 0) return true; // 192.0.0.0/24 (IETF protocol)
  if (a === 192 && c === 0 && d === 2) return true; // 192.0.2.0/24 (TEST-NET-1)
  if (a === 192 && c === 168) return true; // 192.168.0.0/16 (RFC1918)
  if (a === 198 && (c === 18 || c === 19)) return true; // 198.18.0.0/15 (benchmarking)
  if (a === 198 && c === 51 && d === 100) return true; // 198.51.100.0/24 (TEST-NET-2)
  if (a === 203 && c === 0 && d === 113) return true; // 203.0.113.0/24 (TEST-NET-3)
  if (a >= 224) return true; // 224.0.0.0/4 multicast & 240.0.0.0/4 reserved/broadcast
  return false;
}

function expandIpv6ToWords(ip: string): number[] | null {
  let addr = stripIpv6Zone(ip.toLowerCase());
  const lastColon = addr.lastIndexOf(':');
  if (lastColon !== -1 && addr.slice(lastColon + 1).includes('.')) {
    const ipv4 = ipv4BytesFromString(addr.slice(lastColon + 1));
    if (!ipv4) return null;
    const hi = ((ipv4[0] << 8) | ipv4[1]).toString(16);
    const lo = ((ipv4[2] << 8) | ipv4[3]).toString(16);
    addr = `${addr.slice(0, lastColon)}:${hi}:${lo}`;
  }

  const dbl = addr.split('::');
  if (dbl.length > 2) return null;

  const left = dbl[0] ? dbl[0].split(':').filter((x) => x.length > 0) : [];
  const right = dbl.length === 2 && dbl[1] ? dbl[1].split(':').filter((x) => x.length > 0) : [];
  const missing = dbl.length === 2 ? 8 - (left.length + right.length) : 0;
  if ((dbl.length === 1 && left.length !== 8) || missing < 0) return null;

  const groups = [
    ...left,
    ...Array.from({ length: missing }, () => '0'),
    ...right,
  ];
  if (groups.length !== 8) return null;

  const words: number[] = [];
  for (const g of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
    words.push(parseInt(g, 16));
  }
  return words;
}

export function isPrivateOrReservedIp(ip: string): boolean {
  const cleaned = stripIpv6Zone(ip.trim());
  const version = net.isIP(cleaned);
  if (version === 4) {
    const bytes = ipv4BytesFromString(cleaned);
    return !bytes || isPrivateOrReservedIpv4Bytes(bytes);
  }
  if (version === 6) {
    const words = expandIpv6ToWords(cleaned);
    if (!words) return true;

    const allZeroExceptLast =
      words[0] === 0 &&
      words[1] === 0 &&
      words[2] === 0 &&
      words[3] === 0 &&
      words[4] === 0 &&
      words[5] === 0;

    // :: (unspecified) and ::1 (loopback)
    if (allZeroExceptLast && words[6] === 0 && (words[7] === 0 || words[7] === 1)) {
      return true;
    }

    // ::ffff:0:0/96 (IPv4-mapped) or ::/96 (IPv4-compatible)
    if (
      words[0] === 0 &&
      words[1] === 0 &&
      words[2] === 0 &&
      words[3] === 0 &&
      words[4] === 0 &&
      (words[5] === 0xffff || words[5] === 0)
    ) {
      const embedded: [number, number, number, number] = [
        (words[6] >> 8) & 0xff,
        words[6] & 0xff,
        (words[7] >> 8) & 0xff,
        words[7] & 0xff,
      ];
      return isPrivateOrReservedIpv4Bytes(embedded);
    }

    // 64:ff9b::/96 or 64:ff9b:1::/48 NAT64 embedded IPv4
    if (words[0] === 0x0064 && words[1] === 0xff9b) {
      const embedded: [number, number, number, number] = [
        (words[6] >> 8) & 0xff,
        words[6] & 0xff,
        (words[7] >> 8) & 0xff,
        words[7] & 0xff,
      ];
      return isPrivateOrReservedIpv4Bytes(embedded);
    }

    // fc00::/7 Unique local IPv6
    if ((words[0] & 0xfe00) === 0xfc00) return true;
    // fe80::/10 Link-local IPv6
    if ((words[0] & 0xffc0) === 0xfe80) return true;
    // ff00::/8 Multicast
    if ((words[0] & 0xff00) === 0xff00) return true;
    // 2001:db8::/32 Documentation
    if (words[0] === 0x2001 && words[1] === 0x0db8) return true;

    return false;
  }

  return true;
}

export type DnsLookupFn = (hostname: string) => Promise<Array<{ address: string }>>;

const defaultLookup: DnsLookupFn = async (hostname) => {
  const results = await dns.lookup(hostname, { all: true, verbatim: true });
  return results.map((r) => ({ address: r.address }));
};

export async function assertPublicHttpUrl(
  rawUrl: string,
  lookupFn: DnsLookupFn = defaultLookup
): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error('Invalid website URL.');
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Only http:// and https:// URLs are allowed.');
  }

  if (parsed.username || parsed.password) {
    throw new Error('Website URLs must not contain embedded credentials.');
  }

  const host = parsed.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '').toLowerCase();
  if (!host) {
    throw new Error('Website URL must include a hostname.');
  }

  if (
    BLOCKED_HOSTNAMES.has(host) ||
    BLOCKED_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix))
  ) {
    throw new Error('Blocked private or internal network URL.');
  }

  if (net.isIP(host) !== 0) {
    if (isPrivateOrReservedIp(host)) {
      throw new Error('Blocked private or internal network URL.');
    }
    return parsed;
  }

  let addresses: Array<{ address: string }>;
  try {
    addresses = await lookupFn(host);
  } catch {
    throw new Error(`Could not resolve hostname: ${host}`);
  }

  if (!addresses || addresses.length === 0) {
    throw new Error(`Could not resolve hostname: ${host}`);
  }

  for (const entry of addresses) {
    if (isPrivateOrReservedIp(entry.address)) {
      throw new Error('Blocked private or internal network URL.');
    }
  }

  return parsed;
}

export interface SafeHttpFetchResult {
  url: string;
  ok: boolean;
  status: number;
  statusText: string;
  headers: Headers;
  text: string;
}

async function readTextWithByteLimit(res: Response, maxBytes: number): Promise<string> {
  if (!res.body) {
    return (await res.text()).slice(0, maxBytes);
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      const remaining = maxBytes - total;
      if (remaining <= 0) {
        await reader.cancel().catch(() => {});
        break;
      }
      if (value.byteLength > remaining) {
        chunks.push(value.subarray(0, remaining));
        total += remaining;
        await reader.cancel().catch(() => {});
        break;
      }
      chunks.push(value);
      total += value.byteLength;
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks.map((c) => Buffer.from(c))).toString('utf8');
}

export async function fetchPublicHttp(
  rawUrl: string,
  init: Omit<RequestInit, 'redirect' | 'signal'> = {},
  options: { maxRedirects?: number; maxBytes?: number; timeoutMs?: number } = {}
): Promise<SafeHttpFetchResult> {
  const maxRedirects = options.maxRedirects ?? 5;
  const maxBytes = options.maxBytes ?? 2 * 1024 * 1024;
  const timeoutMs = options.timeoutMs ?? 12000;

  let currentUrl = (await assertPublicHttpUrl(rawUrl)).href;

  for (let hop = 0; hop <= maxRedirects; hop++) {
    const res = await fetch(currentUrl, {
      ...init,
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get('location');
      await res.body?.cancel().catch(() => {});
      if (!location || hop === maxRedirects) {
        throw new Error(`Too many or invalid redirects while fetching ${currentUrl}`);
      }
      const resolvedNext = new URL(location, currentUrl).href;
      currentUrl = (await assertPublicHttpUrl(resolvedNext)).href;
      continue;
    }

    const text = res.ok ? await readTextWithByteLimit(res, maxBytes) : '';
    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
    }

    return {
      url: res.url || currentUrl,
      ok: res.ok,
      status: res.status,
      statusText: res.statusText,
      headers: res.headers,
      text,
    };
  }

  throw new Error('Too many redirects while fetching webpage.');
}
