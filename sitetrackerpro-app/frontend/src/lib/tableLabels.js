// On a phone every table row becomes one block, so a value like "12.480" loses the column it
// came from. This copies each column heading onto its cells as a label, and the phone stylesheet
// shows that label above the value. Desktop is unchanged: the heading row is still there and the
// label is only drawn below 640px.
const SELECTOR = '.table-wrap table.data-table';

function labelOne(table) {
  if (table.dataset.labelsDone === 'yes') return;
  const heads = Array.from(table.querySelectorAll('thead th')).map(th => (th.textContent || '').trim());
  if (!heads.length) return; // no heading row: nothing to copy
  table.querySelectorAll('tbody tr').forEach(row => {
    Array.from(row.children).forEach((cell, i) => {
      const text = heads[i] || '';
      // The first column is the name of the record and needs no label above it.
      if (!text || i === 0 || cell.dataset.label) return;
      cell.dataset.label = text;
    });
  });
  table.dataset.labelsDone = 'yes';
}

function labelAll(root) {
  if (!root || typeof root.querySelectorAll !== 'function') return;
  if (root.matches && root.matches(SELECTOR)) labelOne(root);
  root.querySelectorAll(SELECTOR).forEach(labelOne);
}

// Tables are re-created on every screen change, so a single pass at start-up is not enough.
// The observer is cheap: it only runs again once more than one record has changed.
export default function startTableLabels() {
  labelAll(document);
  if (typeof MutationObserver !== 'function') return;
  let queued = false;
  const observer = new MutationObserver(() => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => {
      queued = false;
      labelAll(document);
    });
  });
  observer.observe(document.body, { childList: true, subtree: true });
}
