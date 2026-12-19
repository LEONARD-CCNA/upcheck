// Live updates on the monitors page: when a check finishes, its row's status changes without a reload.
(() => {
  const labels = { up: 'Up', degraded: 'Slow', down: 'Down', maintenance: 'Maintenance', paused: 'Paused', pending: 'Waiting for first check' };
  const rows = () => document.querySelectorAll('tr[data-monitor]');
  if (!window.EventSource) return;
  const source = new EventSource('/events');
  source.addEventListener('check', (e) => {
    const { monitorId, status } = JSON.parse(e.data);
    const row = document.querySelector(`tr[data-monitor="${monitorId}"]`);
    if (!row || !labels[status]) return;
    row.className = `row-${status}`;
    const pill = row.querySelector('.pill');
    pill.className = `pill pill-${status}`;
    pill.lastChild.textContent = labels[status];
    const checked = row.querySelector('.checked');
    checked.textContent = 'just now';
    checked.dataset.checked = String(Date.now());
  });
  // Keep "2 min ago" honest between checks.
  setInterval(() => {
    for (const row of rows()) {
      const cell = row.querySelector('.checked');
      const at = Number(cell.dataset.checked);
      if (!at) continue;
      const s = Math.round((Date.now() - at) / 1000);
      cell.textContent = s < 10 ? 'just now' : s < 60 ? `${s} s ago` : s < 3600 ? `${Math.floor(s / 60)} min ago` : `${Math.floor(s / 3600)} h ago`;
    }
  }, 10_000);
  // The monitor form shows only the options for the chosen kind of check.
  const form = document.getElementById('monitor-form');
  if (form) {
    const sync = () => {
      const type = form.querySelector('input[name="type"]:checked')?.value;
      for (const g of form.querySelectorAll('[data-for]')) g.hidden = g.dataset.for !== type;
    };
    form.addEventListener('change', sync);
    sync();
  }
})();
