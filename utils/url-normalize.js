// Table Capture - URL Normalizer for incremental dedup
(function () {
  'use strict';

  if (typeof globalThis.__tcUrlNormalize !== 'undefined') return;

  const TRACKING_PARAMS = /^(utm_|fbclid$|gclid$|ref$|ref_src$|mc_cid$|mc_eid$|_ga$|yclid$|msclkid$)/i;

  function normalizeUrl(raw) {
    if (!raw || typeof raw !== 'string') return '';
    const trimmed = raw.trim();
    if (!trimmed) return '';

    let u;
    try {
      u = new URL(trimmed);
    } catch (e) {
      // Relative or malformed — return as-is (caller may pre-resolve)
      return trimmed.toLowerCase();
    }

    u.hash = '';
    u.hostname = u.hostname.toLowerCase();

    if (u.search) {
      const keep = [];
      for (const [k, v] of u.searchParams.entries()) {
        if (!TRACKING_PARAMS.test(k)) keep.push([k, v]);
      }
      u.search = '';
      keep.sort((a, b) => a[0].localeCompare(b[0]));
      for (const [k, v] of keep) u.searchParams.append(k, v);
    }

    // Trim single trailing slash on pathname (but keep bare "/")
    if (u.pathname.length > 1 && u.pathname.endsWith('/')) {
      u.pathname = u.pathname.slice(0, -1);
    }

    // Default ports
    if ((u.protocol === 'http:' && u.port === '80') ||
        (u.protocol === 'https:' && u.port === '443')) {
      u.port = '';
    }

    return u.toString();
  }

  // SEC-H2: allowlist for URLs the crawler is permitted to open in a tab.
  // Only http(s) to external hosts; rejects file:/data:/chrome:/javascript: and
  // obvious internal hosts (loopback, link-local, RFC1918) to prevent SSRF-like abuse.
  function isSafeCrawlUrl(raw) {
    if (!raw || typeof raw !== 'string') return false;
    let u;
    try { u = new URL(raw.trim()); } catch (e) { return false; }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
    const host = u.hostname.toLowerCase();
    if (!host) return false;
    if (host === 'localhost' || host.endsWith('.localhost')) return false;
    if (host === '[::1]' || host === '::1') return false;
    const m = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
    if (m) {
      const a = +m[1], b = +m[2];
      if (a === 0 || a === 127) return false;                 // 0.0.0.0/8, 127.0.0.0/8 loopback
      if (a === 10) return false;                             // 10.0.0.0/8
      if (a === 192 && b === 168) return false;               // 192.168.0.0/16
      if (a === 172 && b >= 16 && b <= 31) return false;      // 172.16.0.0/12
      if (a === 169 && b === 254) return false;               // 169.254.0.0/16 link-local
    }
    return true;
  }

  globalThis.__tcUrlNormalize = { normalizeUrl, isSafeCrawlUrl };
})();
