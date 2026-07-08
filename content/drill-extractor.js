// Table Capture - Drill-Down Detail-Page Extractor
// Runs on every page (via manifest content_scripts). Exposes window.__tcDrill
// so chrome.scripting.executeScript can invoke it from the service worker.

(function () {
  'use strict';
  if (window.__tcDrillLoaded) return;
  window.__tcDrillLoaded = true;

  function waitForReady(timeoutMs = 12000, settleMs = 400) {
    return new Promise(resolve => {
      const done = () => setTimeout(resolve, settleMs);
      if (document.readyState === 'complete') return done();
      const hdl = () => {
        if (document.readyState === 'complete') {
          document.removeEventListener('readystatechange', hdl);
          done();
        }
      };
      document.addEventListener('readystatechange', hdl);
      setTimeout(resolve, timeoutMs);
    });
  }

  function detectBlock() {
    const title = (document.title || '').toLowerCase();
    if (/(429|too many requests|rate limit(ed)?)/i.test(title)) return 'rate_limit';
    if (/(captcha|verify you are human|robot check|cloudflare|security check|are you human)/i.test(title)) return 'captcha';
    if (document.querySelector(
      'iframe[src*="recaptcha"], iframe[src*="hcaptcha"], #cf-challenge, div.h-captcha, .g-recaptcha, #challenge-form, div[class*="captcha" i]'
    )) return 'captcha';
    // Cloudflare's "Just a moment..."
    const h1 = document.querySelector('h1, h2');
    if (h1 && /(just a moment|checking your browser|ddos protection)/i.test(h1.textContent || '')) {
      return 'challenge';
    }
    return null;
  }

  async function optionalPreScroll() {
    try {
      const h = document.body ? document.body.scrollHeight : 0;
      if (h > window.innerHeight * 2) {
        window.scrollTo({ top: h / 2, behavior: 'instant' });
        await new Promise(r => setTimeout(r, 200));
        window.scrollTo({ top: 0, behavior: 'instant' });
      }
    } catch (e) { /* ignore */ }
  }

  async function extractFields(fields, opts = {}) {
    const { waitReady = true, preScroll = false, waitForSelector = null, waitForSelectorTimeout = 5000 } = opts;
    try {
      if (waitReady) await waitForReady();
      if (preScroll) await optionalPreScroll();

      if (waitForSelector) {
        const deadline = Date.now() + waitForSelectorTimeout;
        while (!document.querySelector(waitForSelector) && Date.now() < deadline) {
          await new Promise(r => setTimeout(r, 150));
        }
      }

      const blocked = detectBlock();
      if (blocked) return { __blocked: blocked, finalUrl: location.href };

      if (!window.__tcExtractor || !window.__tcExtractor.extractFieldsFromBody) {
        return { __error: 'extractor unavailable', finalUrl: location.href };
      }

      const fieldsOut = window.__tcExtractor.extractFieldsFromBody(fields);
      return { fields: fieldsOut, finalUrl: location.href, pageTitle: document.title };
    } catch (e) {
      return { __error: (e && e.message) || 'unknown error', finalUrl: location.href };
    }
  }

  window.__tcDrill = { extractFields, detectBlock, waitForReady, optionalPreScroll };
})();
