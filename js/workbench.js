/* Workbench: the centre-left pane. Six side tiles stay visible in the header;
   the body switches between Parts (build), Cutter and Library. */
import { $, toast } from './util.js';
import { viewports } from './viewports.js';
import { mountLibrary, saveSideToLibrary } from './library.js';

const SIDES = ['front', 'back', 'left', 'right', 'top', 'bottom'];
let mode = 'build';
let appState = null;

export function initWorkbench(state) {
  appState = state;

  for (const btn of document.querySelectorAll('.wb-side')) {
    btn.addEventListener('click', () => viewports.select(btn.dataset.side));
  }

  for (const btn of document.querySelectorAll('.wb-modes .seg-btn')) {
    btn.addEventListener('click', () => setWorkbenchMode(btn.dataset.mode));
  }

  $('#wbSaveSide').addEventListener('click', () => {
    if (!viewports.has(state.view)) { toast('Select a filled side first.'); return; }
    setWorkbenchMode('library');
    saveSideToLibrary(state);
  });

  $('#wbClearSide').addEventListener('click', () => $('#clearView')?.click());

  // Showing the side in the main window ends the side-selection step:
  // fold the side group away so the working panel gets the room.
  $('#buildShowView')?.addEventListener('click', () => {
    const group = $('#sideGroup');
    if (group) group.open = false;
  });

  // Starting a cutter tool should reveal the cutter panel.
  $('#partToggle').addEventListener('click', () => setWorkbenchMode('cutter'));
  $('#socketToggle').addEventListener('click', () => setWorkbenchMode('cutter'));

  viewports.onSelect(() => renderSides());
  viewports.onChange(() => renderSides());
  renderSides();
  setWorkbenchMode('build');
}

/** Switch the workbench body. Safe to call before initWorkbench (no-op then). */
export function setWorkbenchMode(m) {
  if (!appState) return;
  mode = m;
  for (const panel of document.querySelectorAll('.wb-panel')) {
    panel.hidden = panel.dataset.panel !== m;
  }
  for (const btn of document.querySelectorAll('.wb-modes .seg-btn')) {
    const on = btn.dataset.mode === m;
    btn.classList.toggle('is-on', on);
    btn.setAttribute('aria-selected', String(on));
  }
  if (m === 'library') {
    mountLibrary($('#wbLibrary'), appState, () => setWorkbenchMode('build'));
  }
}

function renderSides() {
  const current = viewports.selected();
  const summary = $('#sideSummary');
  if (summary) {
    const rec = current ? viewports.record(current) : null;
    const name = current ? current.charAt(0).toUpperCase() + current.slice(1) : 'none';
    summary.textContent = current ? `${name} · ${rec ? 'filled' : 'empty'}` : name;
  }
  for (const v of SIDES) {
    const btn = document.querySelector(`.wb-side[data-side="${v}"]`);
    if (!btn) continue;
    const rec = viewports.record(v);
    const img = btn.querySelector('.wb-side-img');
    if (rec) {
      if (img.getAttribute('src') !== rec.dataUrl) img.src = rec.dataUrl;
    } else {
      img.removeAttribute('src');
    }
    btn.classList.toggle('is-filled', !!rec);
    btn.classList.toggle('is-on', v === current);
    btn.setAttribute('aria-pressed', String(v === current));
  }
}
