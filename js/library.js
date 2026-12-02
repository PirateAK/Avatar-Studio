/* library.js — storage browser for Avatar Studio: saved views, textures,
   assembled models. Records live in the IndexedDB `library` store. Saved
   textures and models can be lifted back onto the stage / into viewports
   from here. */

import { $, el, toast, openDialog, confirmDialog, downloadBlob, readAsDataURL } from './util.js';
import { storage } from './storage.js';
import { viewports } from './viewports.js';
import { stage } from './stage.js';

export const library = {
  open(state) {
    const dlg = openDialog(el('div', { style: 'min-width:560px' },
      el('h3', { text: 'Library' }),
      el('div', { class: 'tp-row', style: 'margin-bottom:10px' },
        el('button', { class: 'btn', type: 'button', text: 'Add texture from file…', onclick: () => addTexture(state, dlg) }),
        el('button', { class: 'btn', type: 'button', text: 'Save selected view', onclick: () => saveSelectedView(state, dlg) }),
        el('button', { class: 'btn', type: 'button', text: 'Save main window image', onclick: () => saveStageImage(state, dlg) }),
        el('span', { class: 'grow' }),
        el('button', { class: 'btn', type: 'button', text: 'Export all (JSON)…', onclick: exportAll })),
      el('div', { class: 'lib-list' }),
      el('div', { class: 'dlg-actions' },
        el('button', { class: 'btn', type: 'button', text: 'Close', onclick: () => dlg.close() }))));

    renderList(state, dlg);
  },
};

async function renderList(state, dlg) {
  const list = dlg.querySelector('.lib-list');
  const recs = (await storage.all('library')).sort((a, b) => (b.at || 0) - (a.at || 0));
  list.replaceChildren(
    ...(recs.length ? recs.map(r => el('div', { class: 'tp-row', style: 'border-bottom:1px solid var(--line);padding:6px 0' },
      el('img', { src: r.dataUrl, style: 'width:64px;height:48px;object-fit:contain;background:#000;border-radius:4px' }),
      el('div', { style: 'flex:1;min-width:0' },
        el('div', { text: `${r.kind} · ${r.name}` }),
        el('div', { class: 'muted tiny', text: new Date(r.at || 0).toLocaleString() })),
      r.kind === 'texture'
        ? el('button', { class: 'btn tiny', type: 'button', text: 'Apply to selected view', onclick: async () => {
            const v = state.view;
            if (!v || !viewports.has(v)) { toast('Select a filled viewport first.', 'err'); return; }
            applyTexture(state, dlg, r, v);
          } })
        : el('button', { class: 'btn tiny', type: 'button', text: 'To main window', onclick: () => {
            dlg.close();
            stage.setImage(r.dataUrl);
            toast(`“${r.name}” placed in the main window.`, 'ok');
          } }),
      el('button', { class: 'btn tiny', type: 'button', text: '⭳', title: 'Download', onclick: () => downloadDataUrl(r) }),
      el('button', { class: 'btn tiny', type: 'button', text: '✕', title: 'Delete', onclick: async () => {
        if (await confirmDialog({ title: 'Delete from library?', body: `Delete “${r.name}” from the library?` })) {
          await storage.delete('library', r.id);
          renderList(state, dlg);
        }
      } })))
    : [el('div', { class: 'muted', text: 'Empty — save views or add textures to build your library.' })]));
}

/** Apply a stored texture to a viewport via the texture-overlay director. */
async function applyTexture(state, dlg, tex, view) {
  const rec = viewports.record(view);
  if (!rec?.dataUrl) { toast('That viewport is empty.', 'err'); return; }
  dlg.close();
  const { editText } = await import('./ai.js');
  try {
    const result = await editText({
      dataUrl: rec.dataUrl,
      prompt: `Apply a texture/material to this object as an overlay: ${tex.name}. Preserve the object's silhouette, proportions and lighting exactly; change only its surface appearance.`,
    });
    await viewports.setImage(view, result.dataUrl);
    toast(`Texture “${tex.name}” applied to the ${view} view${result.demo ? ' (demo)' : ''}.`, 'ok');
  } catch (e) {
    toast(e.message, 'err');
  }
}

async function downloadDataUrl(r) {
  const blob = await (await fetch(r.dataUrl)).blob();
  downloadBlob(blob, `${r.name.replace(/[^\w.-]+/g, '_')}.png`);
}

async function addTexture(state, dlg) {
  const input = el('input', { type: 'file', accept: 'image/*', style: 'display:none' });
  document.body.append(input);
  input.onchange = async () => {
    const file = input.files[0];
    input.remove();
    if (!file) return;
    try {
      const dataUrl = await readAsDataURL(file);
      await storage.put('library', {
        id: `tex-${Date.now()}`, kind: 'texture', name: file.name.replace(/\.[a-z]+$/i, ''),
        dataUrl, at: Date.now(),
      });
      toast(`Texture “${file.name}” added.`, 'ok');
      renderList(state, dlg);
    } catch (e) { toast(e.message, 'err'); }
  };
  input.click();
}

async function saveSelectedView(state, dlg) {
  const v = state.view;
  if (!v) { toast('Select a viewport first (click its border).', 'err'); return; }
  const rec = viewports.record(v);
  if (!rec?.dataUrl) { toast(`The ${v} viewport is empty.`, 'err'); return; }
  await storage.put('library', {
    id: `view-${Date.now()}`, kind: 'view', name: `${v} view`, dataUrl: rec.dataUrl, at: Date.now(),
  });
  toast(`Saved the ${v} view to the library.`, 'ok');
  renderList(state, dlg);
}

async function saveStageImage(state, dlg) {
  const src = stage.image();
  if (!src) { toast('The main window is empty.', 'err'); return; }
  await storage.put('library', {
    id: `model-${Date.now()}`, kind: 'model', name: document.getElementById('modelName')?.value.trim() || 'assembled model',
    dataUrl: src, at: Date.now(),
  });
  toast('Saved the main window image to the library.', 'ok');
  renderList(state, dlg);
}

async function exportAll() {
  const recs = await storage.all('library');
  const json = JSON.stringify({
    format: 'avatar-studio-library', version: 1,
    exportedAt: new Date().toISOString(), records: recs,
  }, null, 2);
  downloadBlob(new Blob([json], { type: 'application/json' }),
    `avatar-studio-library-${new Date().toISOString().slice(0, 10)}.json`);
  toast(`Exported ${recs.length} records.`, 'ok');
}
