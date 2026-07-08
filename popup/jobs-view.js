// Table Capture - Jobs view (list + detail + actions + Telegram modal)
(function () {
  'use strict';

  const $ = (s) => document.querySelector(s);
  let currentJobs = [];
  let currentJobId = null;
  let refreshTimer = null;
  let filterState = { search: '', status: '', sort: 'newest' };

  function el(id) { return document.getElementById(id); }

  async function refresh() {
    const res = await chrome.runtime.sendMessage({ type: 'DRILL_LIST_JOBS' });
    if (!res || !res.ok) { currentJobs = []; renderJobsList(); return; }
    currentJobs = res.jobs || [];
    updateBadge();
    if (currentJobId) renderJobDetail(currentJobId);
    else renderJobsList();
  }

  function updateBadge() {
    const badge = el('jobs-badge');
    if (!badge) return; // Not present in side panel
    const running = currentJobs.filter(j => j.status === 'running' || j.status === 'paused').length;
    if (running > 0) {
      badge.textContent = running;
      badge.classList.remove('hidden');
    } else {
      badge.classList.add('hidden');
    }
  }

  function applyFilters(jobs) {
    let out = jobs;
    if (filterState.search) {
      const q = filterState.search.toLowerCase();
      out = out.filter(j => (j.name || '').toLowerCase().includes(q));
    }
    if (filterState.status) {
      out = out.filter(j => j.status === filterState.status);
    }
    switch (filterState.sort) {
      case 'newest': out = [...out].sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || '')); break;
      case 'oldest': out = [...out].sort((a, b) => (a.createdAt || '').localeCompare(b.createdAt || '')); break;
      case 'name':   out = [...out].sort((a, b) => (a.name || '').localeCompare(b.name || '')); break;
      case 'progress': out = [...out].sort((a, b) => {
        const pa = a.progress?.total ? ((a.progress.done || 0) / a.progress.total) : 0;
        const pb = b.progress?.total ? ((b.progress.done || 0) / b.progress.total) : 0;
        return pb - pa;
      }); break;
    }
    return out;
  }

  function renderJobsList() {
    el('job-detail').classList.add('hidden');
    el('jobs-list').classList.remove('hidden');
    const list = el('jobs-list');
    const filtered = applyFilters(currentJobs);

    const showEmpty = currentJobs.length === 0;
    const showNoMatch = !showEmpty && filtered.length === 0;
    el('jobs-empty').classList.toggle('hidden', currentJobs.length > 0);

    if (showEmpty) { list.innerHTML = ''; return; }
    if (showNoMatch) {
      list.innerHTML = `<div class="empty-state"><p>No jobs match the filter</p></div>`;
      return;
    }

    list.innerHTML = filtered.map(j => renderJobCard(j)).join('');
    list.querySelectorAll('.job-card').forEach(card => {
      card.addEventListener('click', () => openJobDetail(card.dataset.jobId));
    });
  }

  function renderJobCard(j) {
    const p = j.progress || {};
    const total = p.total || 0;
    const done = p.done || 0;
    const failed = p.failed || 0;
    const pct = total ? Math.round(((done + failed) / total) * 100) : 0;
    const failPct = total ? Math.round((failed / total) * 100) : 0;
    const sched = j.schedule?.intervalMinutes ? ` · ⏰ every ${j.schedule.intervalMinutes}m` : '';
    return `
      <div class="job-card" data-job-id="${j.id}">
        <div class="job-card-top">
          <div class="job-card-name">${escapeHtml(j.name || j.id)}</div>
          <span class="status-pill ${j.status}">${j.status}</span>
        </div>
        <div class="job-card-meta">
          ${done}/${total} done · ${failed} failed · ${p.pending || 0} pending${sched}
        </div>
        <div class="progress-bar-outer">
          <div class="progress-bar-inner${failed > 0 && done === 0 ? ' failed' : ''}" style="width:${pct}%"></div>
        </div>
        <div class="progress-text-row">
          <span>${pct}%${failPct > 0 ? ` (${failPct}% failed)` : ''}</span>
          <span>${j.sourceUrl ? shortUrl(j.sourceUrl) : ''}</span>
        </div>
      </div>
    `;
  }

  function shortUrl(u) {
    try { const url = new URL(u); return url.hostname + (url.pathname.length > 1 ? url.pathname.substring(0, 20) : ''); }
    catch { return (u || '').substring(0, 40); }
  }

  async function openJobDetail(jobId) {
    currentJobId = jobId;
    el('jobs-list').classList.add('hidden');
    el('job-detail').classList.remove('hidden');
    await renderJobDetail(jobId);
  }

  async function renderJobDetail(jobId) {
    const res = await chrome.runtime.sendMessage({ type: 'DRILL_GET_JOB', jobId });
    if (!res || !res.ok) { showToast('Job bulunamadı', 'error'); currentJobId = null; renderJobsList(); return; }
    const job = res.job;
    const rows = res.rows || [];

    el('job-detail-name').textContent = job.name;
    const statusPill = el('job-detail-status');
    statusPill.textContent = job.status;
    statusPill.className = 'status-pill ' + job.status;

    const p = job.progress || {};
    const elapsedMs = p.startedAt ? (Date.now() - new Date(p.startedAt).getTime()) : 0;
    const elapsed = elapsedMs ? (elapsedMs / 1000).toFixed(0) + 's' : '—';
    const completed = (p.done || 0) + (p.failed || 0);
    const rowsPerSec = elapsedMs > 0 && completed > 0 ? (completed / (elapsedMs / 1000)) : 0;
    const etaSec = rowsPerSec > 0 ? Math.round((p.pending || 0) / rowsPerSec) : 0;
    const etaStr = etaSec > 0 ? (etaSec > 60 ? `${Math.floor(etaSec / 60)}m ${etaSec % 60}s` : `${etaSec}s`) : '—';
    const rateStr = rowsPerSec > 0 ? (rowsPerSec >= 1 ? rowsPerSec.toFixed(1) + '/s' : (rowsPerSec * 60).toFixed(1) + '/min') : '—';
    el('job-detail-progress-box').innerHTML = `
      <div class="stat">Total: <strong>${p.total || 0}</strong></div>
      <div class="stat">Done: <strong>${p.done || 0}</strong></div>
      <div class="stat">Failed: <strong>${p.failed || 0}</strong></div>
      <div class="stat">Pending: <strong>${p.pending || 0}</strong></div>
      <div class="stat">In-flight: <strong>${p.inProgress || 0}</strong></div>
      <div class="stat">Skipped: <strong>${p.skipped || 0}</strong></div>
      <div class="stat">Elapsed: <strong>${elapsed}</strong></div>
      <div class="stat">Rate: <strong>${rateStr}</strong></div>
      <div class="stat">ETA: <strong>${etaStr}</strong></div>
      <div class="progress-bar-outer" style="margin-top:8px">
        <div class="progress-bar-inner" style="width:${p.total ? Math.round(((p.done || 0) + (p.failed || 0)) / p.total * 100) : 0}%"></div>
      </div>
      ${job.pausedReason ? `<div style="margin-top:6px;color:var(--danger);font-size:11px">⚠ Paused: ${escapeHtml(job.pausedReason)}</div>` : ''}
      ${job.schedule?.intervalMinutes ? `<div style="margin-top:4px;font-size:11px;color:var(--text-secondary)">⏰ ${job.schedule.intervalMinutes}m ${job.schedule.incremental ? '(incremental)' : '(full)'}</div>` : ''}
    `;

    // Show/hide action buttons based on status
    el('btn-job-pause').style.display = job.status === 'running' ? '' : 'none';
    el('btn-job-resume').style.display = (job.status === 'paused' || job.status === 'pending') ? '' : 'none';
    el('btn-job-export').style.display = (p.done || 0) > 0 ? '' : 'none';
    el('btn-job-rescan').style.display = job.schedule ? '' : 'none';
    if (el('btn-job-retry')) {
      if ((p.failed || 0) > 0) {
        el('btn-job-retry').style.display = '';
        el('btn-job-retry').textContent = `🔄 Retry failed (${p.failed})`;
      } else {
        el('btn-job-retry').style.display = 'none';
      }
    }
    if (el('btn-job-clone')) {
      el('btn-job-clone').style.display = '';
    }

    // Populate live-settings inputs
    if (el('job-live-concurrency')) el('job-live-concurrency').value = job.settings?.concurrency || 2;
    if (el('job-live-politeness')) el('job-live-politeness').value = job.settings?.politenessMs || 1000;

    // Rows list — failed rows get inline retry
    const shown = rows.slice(0, 200);
    el('job-rows-summary').textContent = `${rows.length} rows${rows.length > 200 ? ' (showing first 200)' : ''}`;
    el('job-rows-list').innerHTML = shown.map((r, i) => `
      <div class="job-row-item" title="${escapeHtml(r.lastError || '')}">
        <span><span class="status-dot ${r.status}"></span></span>
        <span class="job-row-link" title="${escapeHtml(r.linkUrl || '')}">${escapeHtml(shortUrl(r.linkUrl || ''))}</span>
        ${r.status === 'failed' ? `<button class="btn btn-outline btn-sm row-retry" data-idx="${r.idx}" title="Retry this row">↻</button>` : `<span class="text-muted" style="text-align:right">#${r.idx}</span>`}
      </div>
    `).join('');
    el('job-rows-list').querySelectorAll('.row-retry').forEach(btn => {
      btn.addEventListener('click', async () => {
        const idx = parseInt(btn.dataset.idx);
        // Just retry all failed — a per-row endpoint would be ideal but retry-all is adequate.
        await chrome.runtime.sendMessage({ type: 'DRILL_RETRY_FAILED', jobId });
        showToast(`Requeued failed rows`, 'success');
        renderJobDetail(jobId);
      });
    });

    // Auto-refresh while running
    if (refreshTimer) clearInterval(refreshTimer);
    if (job.status === 'running') {
      refreshTimer = setInterval(() => {
        if (currentJobId === jobId) renderJobDetail(jobId);
      }, 2500);
    }
  }

  function backToList() {
    currentJobId = null;
    if (refreshTimer) { clearInterval(refreshTimer); refreshTimer = null; }
    renderJobsList();
  }

  // --- Action handlers ---
  async function pauseJob() {
    if (!currentJobId) return;
    await chrome.runtime.sendMessage({ type: 'DRILL_PAUSE_JOB', jobId: currentJobId });
    await refresh();
  }
  async function resumeJob() {
    if (!currentJobId) return;
    await chrome.runtime.sendMessage({ type: 'DRILL_RESUME_JOB', jobId: currentJobId });
    await refresh();
  }
  async function exportJob() {
    if (!currentJobId) return;
    const res = await chrome.runtime.sendMessage({ type: 'DRILL_EXPORT_JOB', jobId: currentJobId, format: 'xlsx' });
    if (res && res.ok) showToast('Export başladı', 'success');
    else showToast('Export hatası: ' + (res?.error || ''), 'error');
  }
  async function rescanNow() {
    if (!currentJobId) return;
    showToast('Kaynak sayfa yeniden taranıyor...', '');
    const res = await chrome.runtime.sendMessage({ type: 'DRILL_RESCAN_SOURCE', jobId: currentJobId });
    if (res && res.ok) showToast(`${res.added || 0} yeni satır eklendi`, 'success');
    else showToast('Rescan hatası: ' + (res?.error || ''), 'error');
    await refresh();
  }
  async function deleteJob() {
    if (!currentJobId) return;
    if (!confirm('Bu job silinsin mi?')) return;
    await chrome.runtime.sendMessage({ type: 'DRILL_DELETE_JOB', jobId: currentJobId });
    backToList();
    await refresh();
  }

  // --- Telegram modal ---
  async function openTelegramModal() {
    const res = await chrome.runtime.sendMessage({ type: 'DRILL_GET_TELEGRAM' });
    const cfg = (res && res.config) || {};
    el('tg-token').value = cfg.botToken || '';
    el('tg-chat').value = cfg.chatId || '';
    el('telegram-modal').classList.remove('hidden');
  }
  function closeTelegramModal() { el('telegram-modal').classList.add('hidden'); }
  async function saveTelegram() {
    const token = el('tg-token').value.trim();
    const chat = el('tg-chat').value.trim();
    if (!token || !chat) { showToast('Token ve chat ID gerekli', 'error'); return; }
    const res = await chrome.runtime.sendMessage({ type: 'DRILL_SET_TELEGRAM', config: { botToken: token, chatId: chat } });
    if (res && res.ok) { showToast('Kaydedildi', 'success'); closeTelegramModal(); }
    else showToast('Kayıt hatası', 'error');
  }
  async function clearTelegram() {
    await chrome.runtime.sendMessage({ type: 'DRILL_SET_TELEGRAM', config: null });
    el('tg-token').value = '';
    el('tg-chat').value = '';
    showToast('Temizlendi', 'success');
  }
  async function testTelegram() {
    const token = el('tg-token').value.trim();
    const chat = el('tg-chat').value.trim();
    if (!token || !chat) { showToast('Önce kaydet ve tekrar dene', 'error'); return; }
    // Save first, then run test via fetch from the popup itself (simpler)
    await chrome.runtime.sendMessage({ type: 'DRILL_SET_TELEGRAM', config: { botToken: token, chatId: chat } });
    try {
      const r = await fetch(`https://api.telegram.org/bot${encodeURIComponent(token)}/sendMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chat_id: chat, text: '🧪 Table Capture test mesajı' }),
      });
      const j = await r.json();
      if (j.ok) showToast('✓ Gönderildi — Telegram\'ı kontrol et', 'success');
      else showToast('Hata: ' + (j.description || 'bilinmeyen'), 'error');
    } catch (e) {
      showToast('Bağlantı hatası', 'error');
    }
  }

  // --- Live progress messages ---
  chrome.runtime.onMessage.addListener((msg) => {
    if (msg.type === 'DRILL_JOB_PROGRESS' || msg.type === 'DRILL_JOB_COMPLETE' || msg.type === 'DRILL_JOB_ERROR') {
      const jobsContainer = el('jobs-view') || el('jobs-list-container');
      const visible = !jobsContainer || !jobsContainer.classList.contains('hidden');
      if (visible) {
        if (currentJobId === msg.jobId) renderJobDetail(msg.jobId);
        else refresh();
      } else {
        refresh().catch(() => {});
      }
    }
  });

  function showToast(msg, type) {
    const t = el('toast');
    if (!t) return;
    t.className = 'toast ' + (type || '');
    t.textContent = msg;
    t.classList.remove('hidden');
    setTimeout(() => t.classList.add('hidden'), 2500);
  }

  function escapeHtml(s) {
    return String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  async function retryFailed() {
    if (!currentJobId) return;
    const r = await chrome.runtime.sendMessage({ type: 'DRILL_RETRY_FAILED', jobId: currentJobId });
    if (r && r.ok) showToast(`${r.reset || 0} row yeniden kuyruğa alındı`, 'success');
    else showToast('Retry hatası: ' + (r?.error || ''), 'error');
    await refresh();
  }

  async function cloneJob() {
    if (!currentJobId) return;
    const r = await chrome.runtime.sendMessage({ type: 'DRILL_CLONE_JOB', jobId: currentJobId });
    if (r && r.ok && r.job) {
      showToast('Clone oluşturuldu', 'success');
      currentJobId = r.job.id;
      await refresh();
    } else {
      showToast('Clone hatası: ' + (r?.error || ''), 'error');
    }
  }

  async function clearCompleted() {
    if (!confirm('Tamamlanmış tüm job\'lar silinsin mi?')) return;
    const r = await chrome.runtime.sendMessage({ type: 'DRILL_DELETE_COMPLETED' });
    if (r && r.ok) showToast(`${r.deleted || 0} job silindi`, 'success');
    await refresh();
  }

  async function applyLiveSettings() {
    if (!currentJobId) return;
    const patch = {};
    const concEl = el('job-live-concurrency');
    const polEl = el('job-live-politeness');
    if (concEl && concEl.value !== '') patch.concurrency = parseInt(concEl.value, 10);
    if (polEl && polEl.value !== '') patch.politenessMs = parseInt(polEl.value, 10);
    const r = await chrome.runtime.sendMessage({ type: 'DRILL_UPDATE_SETTINGS', jobId: currentJobId, patch });
    if (r && r.ok) showToast(`Settings güncellendi: parallel=${patch.concurrency}, delay=${patch.politenessMs}ms`, 'success');
    else showToast('Güncelleme hatası: ' + (r?.error || ''), 'error');
    await refresh();
  }

  async function fetchChatIdFromGetUpdates() {
    const token = el('tg-token').value.trim();
    if (!token) { showToast('Enter bot token first', 'error'); return; }
    try {
      const r = await fetch(`https://api.telegram.org/bot${encodeURIComponent(token)}/getUpdates`);
      const j = await r.json();
      if (!j.ok) { showToast('API error: ' + (j.description || ''), 'error'); return; }
      const updates = j.result || [];
      if (updates.length === 0) {
        showToast('No messages — send any message to your bot first', 'error');
        return;
      }
      const last = updates[updates.length - 1];
      const chatId = last.message?.chat?.id || last.channel_post?.chat?.id;
      if (chatId) {
        el('tg-chat').value = chatId;
        showToast(`Chat ID: ${chatId}`, 'success');
      } else {
        showToast('Chat ID not found in latest update', 'error');
      }
    } catch (e) {
      showToast('Fetch error: ' + e.message, 'error');
    }
  }

  function bind() {
    el('btn-jobs-refresh').addEventListener('click', refresh);
    el('btn-telegram-settings').addEventListener('click', openTelegramModal);
    if (el('btn-jobs-clear-completed')) el('btn-jobs-clear-completed').addEventListener('click', clearCompleted);
    el('btn-job-back').addEventListener('click', backToList);
    el('btn-job-pause').addEventListener('click', pauseJob);
    el('btn-job-resume').addEventListener('click', resumeJob);
    el('btn-job-export').addEventListener('click', exportJob);
    el('btn-job-delete').addEventListener('click', deleteJob);
    if (el('btn-job-retry')) el('btn-job-retry').addEventListener('click', retryFailed);
    if (el('btn-job-clone')) el('btn-job-clone').addEventListener('click', cloneJob);
    if (el('btn-job-rescan')) el('btn-job-rescan').addEventListener('click', rescanNow);
    if (el('btn-job-apply-settings')) el('btn-job-apply-settings').addEventListener('click', applyLiveSettings);

    // Job "More" menu
    const moreBtn = el('btn-job-more');
    const moreMenu = el('job-more-menu');
    if (moreBtn && moreMenu) {
      moreBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        moreMenu.classList.toggle('hidden');
      });
      document.addEventListener('click', () => moreMenu.classList.add('hidden'));
      moreMenu.addEventListener('click', () => moreMenu.classList.add('hidden'));
    }

    el('btn-tg-test').addEventListener('click', testTelegram);
    el('btn-tg-save').addEventListener('click', saveTelegram);
    el('btn-tg-close').addEventListener('click', closeTelegramModal);
    el('btn-tg-clear').addEventListener('click', clearTelegram);
    const fetchChatBtn = el('btn-tg-fetch-chat');
    if (fetchChatBtn) fetchChatBtn.addEventListener('click', fetchChatIdFromGetUpdates);
    const tgBackdrop = document.querySelector('#telegram-modal .modal-backdrop');
    if (tgBackdrop) tgBackdrop.addEventListener('click', closeTelegramModal);

    // Filter bar
    const search = el('jobs-search');
    const status = el('jobs-filter-status');
    const sort = el('jobs-sort');
    if (search) search.addEventListener('input', (e) => { filterState.search = e.target.value; renderJobsList(); });
    if (status) status.addEventListener('change', (e) => { filterState.status = e.target.value; renderJobsList(); });
    if (sort) sort.addEventListener('change', (e) => { filterState.sort = e.target.value; renderJobsList(); });
  }

  window.__tcJobsView = { refresh };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => { bind(); refresh(); });
  } else {
    bind(); refresh();
  }
})();
