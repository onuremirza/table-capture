// Table Capture - Keyboard shortcuts for popup
(function () {
  'use strict';

  const SHORTCUTS = [
    { key: 't', label: 'T', desc: 'Tables view', fn: () => switchView('tables') },
    { key: 'j', label: 'J', desc: 'Jobs view', fn: () => switchView('jobs') },
    { key: 'n', label: 'N', desc: 'New crawl (focus Follow Links)', fn: focusNewCrawl },
    { key: 'e', label: 'E', desc: 'Export XLSX', fn: () => clickIfExists('btn-export-xlsx') },
    { key: 'c', label: 'C', desc: 'Copy TSV', fn: () => clickIfExists('btn-clipboard') },
    { key: 'r', label: 'R', desc: 'Refresh jobs', fn: () => clickIfExists('btn-jobs-refresh') },
    { key: '/', label: '/', desc: 'Search jobs', fn: focusJobsSearch },
    { key: 'escape', label: 'Esc', desc: 'Back / close', fn: escapeAction },
    { key: '?', label: '?', desc: 'This cheatsheet', fn: toggleCheatsheet },
  ];

  function clickIfExists(id) {
    const el = document.getElementById(id);
    if (el && !el.disabled && el.offsetParent !== null) el.click();
  }

  function switchView(view) {
    window.dispatchEvent(new CustomEvent('tc-switch-view', { detail: { view } }));
  }

  function focusNewCrawl() {
    switchView('tables');
    const sel = document.getElementById('drill-link-col');
    if (sel) sel.focus();
    const section = document.getElementById('drill-section');
    if (section && section.classList.contains('collapsed')) {
      const header = section.querySelector('.section-header');
      if (header) header.click();
    }
  }

  function focusJobsSearch() {
    switchView('jobs');
    const inp = document.getElementById('jobs-search');
    if (inp) inp.focus();
  }

  function escapeAction() {
    // Close Telegram modal if open
    const modal = document.getElementById('telegram-modal');
    if (modal && !modal.classList.contains('hidden')) { modal.classList.add('hidden'); return; }
    // Close cheatsheet if open
    const cheat = document.getElementById('tc-cheat-modal');
    if (cheat) { cheat.remove(); return; }
    // Close test preview
    const preview = document.querySelector('#drill-test-preview .test-preview');
    if (preview) { document.getElementById('drill-test-preview').innerHTML = ''; return; }
    // Back from job detail
    const jobDetail = document.getElementById('job-detail');
    if (jobDetail && !jobDetail.classList.contains('hidden')) {
      clickIfExists('btn-job-back');
      return;
    }
    // Back from table detail
    const detailPanel = document.getElementById('table-detail');
    if (detailPanel && !detailPanel.classList.contains('hidden')) {
      clickIfExists('btn-back');
    }
  }

  function toggleCheatsheet() {
    const existing = document.getElementById('tc-cheat-modal');
    if (existing) { existing.remove(); return; }

    const modal = document.createElement('div');
    modal.className = 'modal';
    modal.id = 'tc-cheat-modal';
    modal.innerHTML = `
      <div class="modal-backdrop"></div>
      <div class="modal-body shortcut-cheat">
        <h3>Keyboard Shortcuts</h3>
        <table>
          ${SHORTCUTS.map(s => `<tr><td>${s.label}</td><td>${s.desc}</td></tr>`).join('')}
        </table>
        <div class="modal-actions">
          <button class="btn btn-outline btn-sm" id="tc-cheat-close">Close</button>
        </div>
      </div>
    `;
    document.body.appendChild(modal);
    modal.querySelector('.modal-backdrop').onclick = () => modal.remove();
    modal.querySelector('#tc-cheat-close').onclick = () => modal.remove();
  }

  function isTyping() {
    const a = document.activeElement;
    if (!a) return false;
    const tag = (a.tagName || '').toUpperCase();
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
    if (a.isContentEditable) return true;
    return false;
  }

  document.addEventListener('keydown', (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    // Always allow Esc even when typing (for modal close)
    if (e.key === 'Escape') { e.preventDefault(); escapeAction(); return; }
    if (isTyping()) return;

    const key = e.key.toLowerCase();
    for (const s of SHORTCUTS) {
      if (s.key === key) {
        e.preventDefault();
        s.fn();
        return;
      }
    }
  });
})();
