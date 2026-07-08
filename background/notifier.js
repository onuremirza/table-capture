// Table Capture - Telegram notifier via Bot API
(function () {
  'use strict';
  if (typeof globalThis.__tcNotifier !== 'undefined') return;

  async function sendTelegram(text) {
    const P = globalThis.__tcPersist;
    if (!P) return { ok: false, reason: 'persist' };
    const cfg = await P.getTelegram();
    if (!cfg || !cfg.botToken || !cfg.chatId) return { ok: false, reason: 'not_configured' };
    try {
      const res = await fetch(`https://api.telegram.org/bot${encodeURIComponent(cfg.botToken)}/sendMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chat_id: cfg.chatId,
          text,
          parse_mode: 'Markdown',
          disable_web_page_preview: true,
        }),
      });
      const data = await res.json().catch(() => ({}));
      return { ok: !!data.ok, response: data };
    } catch (e) {
      return { ok: false, reason: (e && e.message) || 'fetch error' };
    }
  }

  function fmtJobStats(job) {
    const p = job.progress || {};
    return `✅ *${job.name}*\n\n` +
      `Toplam: ${p.total || 0}\n` +
      `Tamam: ${p.done || 0}\n` +
      `Hata: ${p.failed || 0}\n` +
      `Atlanan: ${p.skipped || 0}\n\n` +
      `_Kaynak:_ ${job.sourceUrl || '-'}`;
  }

  async function notifyComplete(job) {
    return await sendTelegram(fmtJobStats(job));
  }

  async function notifyBlocked(job, reason) {
    const p = job.progress || {};
    const text = `⚠️ *${job.name}* durakladı\n\n` +
      `Sebep: \`${reason}\`\n` +
      `Tamam: ${p.done || 0}/${p.total || 0}, Hata: ${p.failed || 0}\n\n` +
      `Extension popup'ından Resume et.`;
    return await sendTelegram(text);
  }

  async function testNotify() {
    return await sendTelegram('🧪 Table Capture test bildirimi — bağlantı çalışıyor.');
  }

  globalThis.__tcNotifier = { sendTelegram, notifyComplete, notifyBlocked, testNotify };
})();
