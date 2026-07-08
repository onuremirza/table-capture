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

  globalThis.__tcUrlNormalize = { normalizeUrl };
})();
