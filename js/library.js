/* library.js — storage browser for Avatar Studio. Records live in the IndexedDB
   `library` store, grouped by tab (views, beasts, weapons, armor, shields,
   textures, parts, prompts). Image records keep the full-resolution PNG in
   `dataUrl` (reload and export use it) and a 256px `thumb` for the card. */

import { $, el, toast, openDialog, confirmDialog, downloadBlob, readAsDataURL, fmtBytes, uid } from './util.js';
import { storage } from './storage.js';
import { selectModel, renderModelThumbnail, selectedModelId, BUILTIN_MODEL_ID } from './model-preview.js';
import { viewports } from './viewports.js';
import { stage } from './stage.js';
import { sockets } from './sockets.js';
import { assembly } from './assembly.js';

const LABEL = {
  view: 'Views', beast: 'Beasts', weapon: 'Weapons', armor: 'Armor', shield: 'Shields',
  texture: 'Textures', part: 'Parts', prompt: 'Prompts', glb: '3D Models',
};
const EMPTY = {
  glb: 'Import a GLB here. The full file is stored separately from the small Library thumbnail and stays available after reload.',
  view: 'Select a viewport and press “Save selected view”.',
  beast: 'Build a beast, then press “Save main window” with type Beast.',
  weapon: 'Make the image in the main window, then “Save main window” with type Weapon.',
  armor: 'Make the image in the main window, then “Save main window” with type Armor.',
  shield: 'Make the image in the main window, then “Save main window” with type Shield.',
  texture: 'Use “Add texture from file…”.',
  part: 'Cut a part in the Part cutter.',
  prompt: 'Use “Save prompt” in the prompt bar.',
};
const SAVE_TYPES = ['beast', 'weapon', 'armor', 'shield'];
const VIEWS = ['front', 'back', 'left', 'right', 'top', 'bottom'];

let tab = 'view';
let mounted = null;
/* legacy records were saved as 'model' from the main window; they are beasts */
const kindOf = r => (r.kind === 'model' ? 'beast' : r.kind);

export const library = {
  open(state) {
    const ref = {};
    const dlg = openDialog(el('div', { class: 'lib-dialog' },
      el('h3', { text: 'Library' }),
      ...libraryBody(state, ref),
      el('div', { class: 'dlg-actions' },
        el('button', { class: 'btn', type: 'button', text: 'Close', onclick: () => dlg.close() }))));
    Object.assign(ref, dlg);
    syncTabs(ref);
    renderList(state, ref);
  },
};

/** Mount the library into a container (the workbench Library panel). */
export function mountLibrary(container, state, onClose) {
  const ref = { node: container, close: onClose };
  mounted = ref;
  container.replaceChildren(el('div', { class: 'lib-panel' }, ...libraryBody(state, ref)));
  syncTabs(ref);
  renderList(state, ref);
}

/** Save the selected side into the mounted Library panel. */
export function saveSideToLibrary(state) {
  if (mounted) return saveSelectedView(state, mounted);
}

/** Tabs, tool row and list shared by the dialog and the workbench panel. */
function libraryBody(state, ref) {
  return [
    el('div', { class: 'seg lib-tabs', role: 'tablist', 'aria-label': 'Library type' },
      ...Object.keys(LABEL).map(k => el('button', {
        class: 'seg-btn', type: 'button', role: 'tab', dataset: { tab: k }, text: LABEL[k],
        onclick: () => { tab = k; syncTabs(ref); renderList(state, ref); },
      }))),
    el('div', { class: 'tp-row lib-tools' },
      el('button', { class: 'btn tiny', type: 'button', text: 'Save selected view', onclick: () => saveSelectedView(state, ref) }),
      el('button', { class: 'btn tiny', type: 'button', text: 'Save current beast', onclick: () => saveBeast(state, ref) }),
      el('select', { class: 'input tiny lib-save-type', 'aria-label': 'Type for main window image' },
        ...SAVE_TYPES.map(k => el('option', { value: k, text: LABEL[k].replace(/s$/, '') }))),
      el('button', { class: 'btn tiny', type: 'button', text: 'Save main window', onclick: () => saveMainWindow(state, ref) }),
      el('span', { class: 'grow' }),
      el('button', { class: 'btn tiny', type: 'button', text: 'Add 3D model…', onclick: () => addGlbModel(state, ref) }),
      el('button', { class: 'btn tiny', type: 'button', text: 'Add texture from file…', onclick: () => addTexture(state, ref) }),
      el('button', { class: 'btn tiny', type: 'button', text: 'Export all (JSON)…', onclick: exportAll })),
    el('div', { class: 'lib-list' }),
  ];
}

function syncTabs(dlg) {
  (dlg.node || dlg).querySelectorAll('.lib-tabs .seg-btn').forEach(b => {
    const on = b.dataset.tab === tab;
    b.classList.toggle('is-on', on);
    b.setAttribute('aria-selected', String(on));
  });
}

async function renderList(state, dlg) {
  const root = dlg.node || dlg;
  const list = root.querySelector('.lib-list');
  const all = await storage.all('library');

  const counts = {};
  for (const r of all) counts[kindOf(r)] = (counts[kindOf(r)] || 0) + 1;
  const models = await storage.listModels();
  counts.glb = models.length;
  root.querySelectorAll('.lib-tabs .seg-btn').forEach(b => {
    const k = b.dataset.tab;
    b.textContent = `${LABEL[k]} · ${counts[k] || 0}`;
  });

  const recs = tab === 'glb'
    ? models.map(r => ({ ...r, kind: 'glb', modelId: r.id, modelSize: r.size, at: r.createdAt }))
    : all.filter(r => kindOf(r) === tab).sort((a, b) => (b.at || 0) - (a.at || 0));
  list.replaceChildren(
    ...(recs.length
      ? recs.map(r => card(r, state, dlg))
      : [el('div', { class: 'muted lib-empty', text: EMPTY[tab] })]));
}

function card(r, state, dlg) {
  const kind = kindOf(r);
  const name = kind === 'part' && r.tier ? `${r.name} · ${r.tier} · ${r.hits} hits` : r.name;
  return el('div', { class: 'lib-card' },
    el('img', { class: 'lib-thumb', src: r.thumb || r.dataUrl, alt: r.name }),
    el('div', { class: 'lib-name', text: name, title: r.name }),
    el('div', { class: 'muted tiny', text: kind === 'glb' ? `${fmtBytes(r.modelSize || 0)} · stored in this browser` : new Date(r.at || 0).toLocaleString() }),
    el('div', { class: 'lib-actions' },
      ...actions(r, kind, state, dlg),
      el('button', { class: 'btn tiny', type: 'button', text: '⭳', title: 'Export', onclick: () => exportRecord(r) }),
      el('button', { class: 'btn tiny', type: 'button', text: '✕', title: 'Delete', onclick: async () => {
        if (await confirmDialog({ title: 'Delete from library?', body: `Delete “${r.name}” from the library?` })) {
          if (kind === 'glb') {
            await storage.deleteModel(r.modelId || r.id);
            if (await selectedModelId() === (r.modelId || r.id)) await selectModel(BUILTIN_MODEL_ID);
          } else await storage.delete('library', r.id);
          window.dispatchEvent(new Event('librarychange'));
          renderList(state, dlg);
        }
      } })));
}

function actions(r, kind, state, dlg) {
  const btn = (text, onclick, title) => el('button', { class: 'btn tiny', type: 'button', text, title, onclick });
  const toMain = () => btn('To main window', () => {
    dlg.close();
    stage.setImage(r.dataUrl);
    toast(`“${r.name}” placed in the main window.`, 'ok');
  });

  if (kind === 'glb') return [btn('Use in 3D', async () => {
    try {
      await selectModel(r.modelId || r.id);
      toast(`“${r.name}” is selected for the Arena and 3D preview.`, 'ok');
    } catch (e) { toast(e.message, 'err'); }
  })];
  if (kind === 'view') return [btn('To viewport', async () => {
    const v = r.view || r.name.replace(/\s+view$/i, '').toLowerCase();
    if (!VIEWS.includes(v)) { toast('This view has no viewport.', 'err'); return; }
    try {
      await viewports.setImage(v, r.dataUrl);
      dlg.close();
      toast(`Placed in the ${v} viewport.`, 'ok');
    } catch (e) { toast(e.message, 'err'); }
  })];
  if (kind === 'texture') return [toMain(), btn('Apply to selected view', async () => {
    const v = state.view;
    if (!v || !viewports.has(v)) { toast('Select a filled viewport first.', 'err'); return; }
    applyTexture(state, dlg, r, v);
  })];
  if (kind === 'prompt') return [btn('Load prompt', () => { dlg.close(); loadPrompt(r); })];
  if (kind === 'beast' && r.beast) return [btn('Load to Build', () => loadBeast(r, dlg), 'Replace the six sides, sockets and assembly with this beast')];
  if (['weapon', 'armor', 'shield'].includes(kind)) return [toMain(), btn('Send to Beast Builder', () => sendToSide(r, state, dlg), 'Place this image on the selected side')];
  return [toMain()];
}

/** Put a weapon, armor or shield image on the side selected in the viewports. */
async function sendToSide(r, state, dlg) {
  const v = state.view;
  if (!v) { toast('Select a side first (click its viewport).', 'err'); return; }
  if (viewports.has(v) && !await confirmDialog({ title: `Replace the ${v} side?`, body: `The ${v} side will be replaced by “${r.name}”.` })) return;
  try {
    await viewports.setImage(v, r.dataUrl);
    dlg.close();
    toast(`“${r.name}” sent to the ${v} side.`, 'ok');
  } catch (e) { toast(e.message, 'err'); }
}

/** Restore all six sides, sockets and the assembly from a saved beast. */
async function loadBeast(r, dlg) {
  const ok = await confirmDialog({ title: 'Load beast into Build?', body: `Replace the six sides, sockets and assembly with “${r.name}”.` });
  if (!ok) return;
  const b = r.beast || {};
  await viewports.deserialize(b.views || null);
  sockets.deserialize(b.sockets || {});
  assembly.deserialize(b.assembly || {});
  dlg.close();
  toast(`Loaded beast “${r.name}” into Build.`, 'ok');
}

/** Save all six sides, sockets and the assembly as a new beast record. */
async function saveBeast(state, dlg) {
  const views = viewports.serialize();
  const first = VIEWS.find(v => views[v]?.dataUrl);
  if (!first) { toast('Fill at least one side before saving a beast.', 'err'); return; }
  const name = document.getElementById('modelName')?.value.trim() || 'untitled beast';
  await putImage({
    id: `beast-${Date.now()}`, kind: 'beast', name, dataUrl: views[first].dataUrl, at: Date.now(),
    beast: { views, sockets: sockets.serialize(), assembly: assembly.serialize() },
  });
  tab = 'beast';
  syncTabs(dlg);
  toast(`Saved beast “${name}”.`, 'ok');
  renderList(state, dlg);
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

/** Full-resolution download for images; JSON for prompts and build-data beasts. */
async function exportRecord(r) {
  const base = (r.name || r.kind).replace(/[^\w.-]+/g, '_');
  if (r.kind === 'glb') {
    const model = await storage.getModel(r.modelId || r.id);
    if (!model?.data) { toast('The saved GLB file is missing.', 'err'); return; }
    const blob = model.data instanceof Blob ? model.data : new Blob([model.data], { type: 'model/gltf-binary' });
    downloadBlob(blob, `${base}.glb`);
    return;
  }
  if (kindOf(r) === 'prompt' || r.beast) {
    downloadBlob(new Blob([JSON.stringify(r, null, 2)], { type: 'application/json' }), `${base}.json`);
    return;
  }
  const blob = await (await fetch(r.dataUrl)).blob();
  downloadBlob(blob, `${base}.png`);
}

/** Stores the full image and a 256px thumbnail for the card. */
async function putImage(rec) {
  rec.thumb = await makeThumb(rec.dataUrl, 256);
  await storage.put('library', rec);
}

async function addGlbModel(state, dlg) {
  const input = el('input', { type: 'file', accept: '.glb,model/gltf-binary', style: 'display:none' });
  document.body.append(input);
  input.onchange = async () => {
    const file = input.files?.[0]; input.remove();
    if (!file) return;
    if (!file.name.toLowerCase().endsWith('.glb')) { toast('Choose a binary .glb file.', 'err'); return; }
    if (file.size < 20) { toast('That file is too small to be a GLB model.', 'err'); return; }
    let modelId = null;
    try {
      const data = await file.arrayBuffer();
      const preview = await renderModelThumbnail(data);
      modelId = uid('glb');
      const name = file.name.replace(/\.glb$/i, '');
      await storage.putModel({ id: modelId, name, data: new Blob([data], { type: 'model/gltf-binary' }), thumb: preview.thumb });
      await selectModel(modelId);
      tab = 'glb'; syncTabs(dlg); renderList(state, dlg);
      window.dispatchEvent(new Event('librarychange'));
      toast(`Imported “${name}” · ${fmtBytes(file.size)}. It is stored in this browser and selected for 3D.`, 'ok');
    } catch (error) {
      if (modelId) await storage.deleteModel(modelId).catch(() => {});
      const quota = error?.name === 'QuotaExceededError';
      toast(quota ? 'This browser is out of storage space. Remove unused large models or clear site storage.' : `Could not import this GLB: ${error.message}`, 'err');
    }
  };
  input.click();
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
      await putImage({
        id: `tex-${Date.now()}`, kind: 'texture', name: file.name.replace(/\.[a-z]+$/i, ''),
        dataUrl, at: Date.now(),
      });
      tab = 'texture';
      syncTabs(dlg);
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
  await putImage({
    id: `view-${Date.now()}`, kind: 'view', view: v, name: `${v} view`, dataUrl: rec.dataUrl, at: Date.now(),
  });
  tab = 'view';
  syncTabs(dlg);
  toast(`Saved the ${v} view to the library.`, 'ok');
  renderList(state, dlg);
}

async function saveMainWindow(state, dlg) {
  const src = stage.image();
  if (!src) { toast('The main window is empty.', 'err'); return; }
  const type = (dlg.node || dlg).querySelector('.lib-save-type').value;
  const name = document.getElementById('modelName')?.value.trim() || LABEL[type].replace(/s$/, '');
  await putImage({ id: `${type}-${Date.now()}`, kind: type, name, dataUrl: src, at: Date.now() });
  tab = type;
  syncTabs(dlg);
  toast(`Saved the main window as ${type}.`, 'ok');
  renderList(state, dlg);
}

/** Save the prompt-bar fields plus a small thumbnail of the main window image. */
export async function savePrompt(state, dlg) {
  const src = stage.image();
  if (!src) { toast('Put an output in the main window first — it becomes the thumbnail.', 'err'); return; }
  const prompt = $('#prompt').value.trim();
  if (!prompt) { toast('Write a prompt first.', 'err'); return; }
  const thumb = await makeThumb(src, 256);
  await storage.put('library', {
    id: `prompt-${Date.now()}`, kind: 'prompt',
    name: prompt.length > 60 ? prompt.slice(0, 57) + '…' : prompt,
    prompt,
    director: $('#director').value,
    quality: $('#quality').value,
    target: $('#targetView').value,
    dataUrl: thumb, thumb, at: Date.now(),
  });
  toast('Prompt saved to the library.', 'ok');
  if (dlg) { tab = 'prompt'; syncTabs(dlg); renderList(state, dlg); }
}

/** Restore a saved prompt into the prompt bar. Events let main.js refresh buttons. */
function loadPrompt(r) {
  $('#director').value = r.director || 'generate-view';
  $('#quality').value = r.quality || 'standard';
  $('#targetView').value = r.target || 'front';
  $('#prompt').value = r.prompt || '';
  $('#director').dispatchEvent(new Event('change'));
  $('#prompt').dispatchEvent(new Event('input'));
  toast(`Loaded “${r.name}”.`, 'ok');
}

function makeThumb(dataUrl, max) {
  return new Promise((resolve, reject) => {
    const im = new Image();
    im.onload = () => {
      const s = Math.min(1, max / Math.max(im.naturalWidth, im.naturalHeight));
      const c = document.createElement('canvas');
      c.width = Math.max(1, Math.round(im.naturalWidth * s));
      c.height = Math.max(1, Math.round(im.naturalHeight * s));
      c.getContext('2d').drawImage(im, 0, 0, c.width, c.height);
      resolve(c.toDataURL('image/png'));
    };
    im.onerror = () => reject(new Error('Thumbnail could not be created.'));
    im.src = dataUrl;
  });
}

async function exportAll() {
  const recs = await storage.all('library');
  const json = JSON.stringify({
    format: 'avatar-studio-library', version: 2,
    exportedAt: new Date().toISOString(), records: recs,
  }, null, 2);
  downloadBlob(new Blob([json], { type: 'application/json' }),
    `avatar-studio-library-${new Date().toISOString().slice(0, 10)}.json`);
  toast(`Exported ${recs.length} records.`, 'ok');
}
