/* main.js — Avatar Studio entry point. Wires the top bar, tool pane,
   main stage, viewports, and the prompt bar with directors. State lives in
   one object and IndexedDB persists projects/drafts/library via storage.js. */

import { $, el, toast, openDialog, confirmDialog } from './util.js';
import { refreshAiStatus, generateImage, editText, DIRECTORS, VIEWS } from './ai.js';
import { storage } from './storage.js';
import { stage } from './stage.js';
import { viewports } from './viewports.js';
import { setup } from './setup.js';
import { savePrompt } from './library.js';
import { initParts } from './parts.js';
import { initSockets, sockets } from './sockets.js';
import { initAssembly, assembly } from './assembly.js';
import { initArena, arenaState, arenaSnapshot, arenaSweep } from './arena.js';
import { initModelPreview } from './model-preview.js';
import { seedStarterBeasts } from './starter.js';
import { initWorkbench, setWorkbenchMode } from './workbench.js';

export const state = {
  ai: { configured: false, mode: 'demo', model: '', detail: '', keyMask: '' },
  view: null,                    // currently selected viewport key: 'front'…
  busy: false,
  projectName: 'untitled',
  projectId: null,               // set once the project has been saved
  scaleNum: 1,
  scaleDen: 1,
};

/* ------------------------------------------------------- AI badge */
async function refreshBadge() {
  state.ai = await refreshAiStatus();
  const b = $('#aiBadge');
  b.textContent = state.ai.configured
    ? `AI: live · ${state.ai.model}`
    : 'AI: demo — click to set up';
  b.className = state.ai.configured ? 'live' : 'demo';
}

/* ------------------------------------------------------- prompt bar */
function directorKey() { return $('#director').value; }
function directorNeeds() {
  return DIRECTORS[directorKey()]?.needs || [];
}

function refreshPromptButtons() {
  const needs = directorNeeds();
  const key = directorKey();
  $('#nextViewWrap').hidden = key !== 'next-view';
  const prompt = $('#prompt').value.trim();
  /* 'source' = a selected viewport with an image; 'target' = a chosen view;
     'layers' = ≥2 filled viewports */
  const hasSource = !!state.view && viewports.has(state.view);
  const filled = viewports.filledCount();
  const hasLayers = filled >= 2;

  let ok = !!prompt;
  for (const n of needs) {
    if (n === 'source') ok = ok && hasSource;
    if (n === 'layers') ok = ok && hasLayers;
  }
  $('#send').disabled = !ok || state.busy;

  const dest = {
    'generate-view': 'Result → main window',
    'next-view': 'Result → files into the chosen target viewport',
    'modify-view': 'Result → replaces selected viewport image',
    'texture-overlay': 'Result → replaces selected viewport image',
    'blend-views': 'Result → main window (assembled model)',
  }[$('#director').value] || 'Result → main window';
  $('#destNote').textContent = dest;

  $('#sendToView').disabled = !(state.view && stage.hasImage()) || state.busy;
  $('#clearStage').disabled = !stage.hasImage() || state.busy;
  $('#clearView').disabled = !(state.view && viewports.has(state.view)) || state.busy;
  $('#savePrompt').disabled = !stage.hasImage() || !$('#prompt').value.trim() || state.busy;
}

async function clearStageImage() {
  if (!stage.hasImage()) return;
  if (!await confirmDialog({ title: 'Clear main window?', body: 'Remove the image from the main window? This cannot be undone.' })) return;
  stage.clear();
  markDirty();
}

async function clearSelectedViewport() {
  const v = state.view;
  if (!v || !viewports.has(v)) return;
  if (!await confirmDialog({ title: `Clear ${v} view?`, body: `Remove the ${v} viewport image? This cannot be undone.` })) return;
  viewports.clear(v);
  markDirty();
}

async function runDirector() {
  const key = $('#director').value;
  const dir = DIRECTORS[key];
  const prompt = $('#prompt').value.trim();
  if (!dir || state.busy) return;

  const ctx = {
    prompt,
    quality: $('#quality').value,
    view: state.view,
    target: $('#targetView').value,
    source: state.view ? viewports.record(state.view) : null,
    layers: viewports.filledRecords(),   // ordered front…bottom for blending
  };

  const built = dir.build(ctx);
  state.busy = true;
  refreshPromptButtons();
  const note = $('#statusNote');
  note.textContent = 'Working…';
  const t0 = Date.now();
  try {
    let result;
    if (built.kind === 'generate') {
      result = await generateImage({ prompt: built.prompt, quality: built.quality });
    } else {
      result = await editText({
        dataUrl: built.dataUrl || null,
        layers: built.layers || null,
        prompt: built.prompt,
        quality: built.quality || null,
      });
    }
    const secs = ((Date.now() - t0) / 1000).toFixed(1);
    note.textContent = `${result.note || 'Done'} · ${secs}s`;

    if (key === 'modify-view' || key === 'texture-overlay') {
      /* source is required by these directors, so state.view is set */
      viewports.setImage(state.view, result.dataUrl);
      toast(`${dir.label} — ${state.view} view updated${result.demo ? ' (demo)' : ''}.`, 'ok');
    } else if (key === 'blend-views') {
      stage.setImage(result.dataUrl);
      toast(`Assembled model rendered${result.demo ? ' (demo)' : ''}.`, 'ok');
    } else if (key === 'next-view') {
      /* the generated view files itself into the target viewport */
      const target = $('#targetView').value;
      await viewports.setImage(target, result.dataUrl);
      viewports.select(target);
      toast(`${target} view generated from the ${state.view} reference${result.demo ? ' (demo)' : ''}.`, 'ok');
    } else {
      stage.setImage(result.dataUrl);
      toast(`Generated${result.demo ? ' (demo)' : ''}.`, 'ok');
    }
    markDirty();
  } catch (e) {
    note.textContent = 'Failed.';
    toast(e.message, 'err');
  } finally {
    state.busy = false;
    refreshPromptButtons();
  }
}

async function sendResultToViewport() {
  if (!state.view || !stage.hasImage()) return;
  try {
    await viewports.setImage(state.view, stage.image());
  } catch (e) {
    toast(e.message, 'err');
    return;
  }
  stage.clear();
  toast(`Moved to ${state.view} view.`, 'ok');
  markDirty();
}

/* ------------------------------------------------------- project save/load */
let dirty = false;
function markDirty() {
  if (dirty) return;
  dirty = true;
  document.title = 'Avatar Studio — unsaved changes';
}

function projectRecord() {
  return {
    id: state.projectId || `proj-${Date.now()}`,
    name: $('#modelName').value.trim() || 'untitled',
    updatedAt: Date.now(),
    stage: stage.serialize(),
    views: viewports.serialize(),
    sockets: sockets.serialize(),
    assembly: assembly.serialize(),
    grid: {
      size: Number($('#gridSize').value),
      on: $('#gridOn').checked,
      snap: $('#gridSnap').checked,
      scaleNum: Number($('#gridScaleNum').value) || 1,
      scaleDen: Number($('#gridScaleDen').value) || 1,
    },
  };
}

async function applyProject(rec) {
  state.projectId = rec.id;
  $('#modelName').value = rec.name || 'untitled';
  const g = rec.grid || {};
  if (g.size) $('#gridSize').value = g.size;
  $('#gridOn').checked = g.on !== false;
  $('#gridSnap').checked = g.snap !== false;
  $('#gridScaleNum').value = g.scaleNum ?? 1;
  $('#gridScaleDen').value = g.scaleDen ?? 1;
  gridChanged();
  await stage.deserialize(rec.stage || null);
  await viewports.deserialize(rec.views || null);
  sockets.deserialize(rec.sockets || {});
  assembly.deserialize(rec.assembly || {});
  dirty = false;
  document.title = 'Avatar Studio';
}

async function saveProject(as) {
  const name = $('#modelName').value.trim();
  if (!name) { toast('Give the model a name first (tool pane → Model name).', 'err'); $('#modelName').focus(); return; }
  const rec = projectRecord();
  if (as || !state.projectId) {
    state.projectId = rec.id = `proj-${Date.now()}`;
  }
  await storage.put('projects', rec);
  dirty = false;
  document.title = 'Avatar Studio';
  toast(`Saved “${rec.name}”${as ? ' (new copy)' : ''}.`, 'ok');
}

async function saveDraft() {
  const rec = projectRecord();
  rec.id = rec.id || `proj-${Date.now()}`;
  rec.draft = true;
  await storage.put('projects', rec);
  dirty = false;
  document.title = 'Avatar Studio';
  toast(`Draft “${rec.name}” saved.`, 'ok');
}

async function openProjectDialog() {
  const all = await storage.all('projects');
  const rows = all.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  const list = el('div', { class: 'open-list' },
    ...(rows.length ? rows.map(r => el('button', {
      class: 'btn wide',
      type: 'button',
      style: 'text-align:left;margin-bottom:6px',
      onclick: () => { dlg.close(); applyProject(r).then(() => toast(`Opened “${r.name}”.`, 'ok')); },
      text: `${r.name}${r.draft ? ' · draft' : ''} · ${new Date(r.updatedAt || 0).toLocaleString()}`,
    })) : [el('div', { class: 'muted', text: 'No saved projects yet.' })]));
  const dlg = openDialog(el('div', {},
    el('h3', { text: 'Open project' }),
    list,
    el('div', { class: 'dlg-actions' },
      el('button', { class: 'btn', type: 'button', text: 'Close', onclick: () => dlg.close() }))));
}

/* ------------------------------------------------------- grid */
function gridChanged() {
  const on = $('#gridOn').checked;
  const size = Number($('#gridSize').value);
  $('#gridPx').textContent = `${size} px`;
  state.scaleNum = Number($('#gridScaleNum').value) || 1;
  state.scaleDen = Number($('#gridScaleDen').value) || 1;
  stage.setGrid({
    on,
    size,
    snap: $('#gridSnap').checked,
    scaleNum: state.scaleNum,
    scaleDen: state.scaleDen,
  });
}

/* ------------------------------------------------------- top-level actions */
const actions = {
  'open-setup': () => setup.open(refreshBadge),
  'open-library': () => setWorkbenchMode('library'),
  'file-open': () => {
    if (dirty) {
      confirmDialog({ title: 'Discard changes?', body: 'This project has unsaved changes. Open another one anyway?' })
      .then(yes => { if (yes) openProjectDialog(); });
    } else openProjectDialog();
  },
  'file-save': () => saveProject(false),
  'file-saveas': () => saveProject(true),
  'file-savedraft': () => saveDraft(),
};

/* ------------------------------------------------------- boot */
async function boot() {
  await storage.init();
  await seedStarterBeasts().catch(err => console.warn('Starter beasts skipped:', err));

  /* top bar */
  for (const b of document.querySelectorAll('[data-act]')) {
    b.addEventListener('click', () => actions[b.dataset.act]?.());
  }

  /* prompt bar */
  $('#director').addEventListener('change', refreshPromptButtons);
  $('#targetView').addEventListener('change', refreshPromptButtons);
  $('#prompt').addEventListener('input', refreshPromptButtons);
  $('#send').addEventListener('click', runDirector);
  $('#sendToView').addEventListener('click', sendResultToViewport);
  $('#clearStage').addEventListener('click', clearStageImage);
  $('#clearView').addEventListener('click', clearSelectedViewport);
  $('#savePrompt').addEventListener('click', () => savePrompt(state, null));
  $('#prompt').addEventListener('keydown', e => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && !$('#send').disabled) runDirector();
  });

  /* tool pane */
  for (const id of ['gridSize', 'gridOn', 'gridSnap', 'gridScaleNum', 'gridScaleDen']) {
    $('#' + id).addEventListener('input', gridChanged);
  }
  gridChanged();

  /* tool-pane drag bar resizes the tool pane between 160 and 420 px */
  const bar = $('#dragbar');
  bar.addEventListener('pointerdown', e => {
    bar.setPointerCapture(e.pointerId);
    bar.classList.add('dragging');
    bar.dataset.x0 = String(e.clientX);
    const ws = document.getElementById('workspace');
    bar.dataset.w0 = String(parseFloat(getComputedStyle(ws).getPropertyValue('--tpw')) || 230);
  });
  bar.addEventListener('pointermove', e => {
    if (!bar.classList.contains('dragging')) return;
    const w0 = Number(bar.dataset.w0) || 230;
    const w = Math.min(420, Math.max(160, w0 + (e.clientX - Number(bar.dataset.x0))));
    document.getElementById('workspace').style.setProperty('--tpw', w + 'px');
  });
  const endBar = () => { bar.classList.remove('dragging'); };
  bar.addEventListener('pointerup', endBar);
  bar.addEventListener('pointercancel', endBar);

  /* collapse the tool pane to a slim strip; remembered per browser.
     Defaults to tucked away on the Build screen — the workbench is the
     work surface there and grid/project controls are rarely needed. */
  const ws = document.getElementById('workspace');
  const toolBtn = $('#toolToggle');
  const setTools = open => {
    ws.classList.toggle('tools-closed', !open);
    toolBtn.textContent = open ? '‹' : '›';
    toolBtn.title = open ? 'Hide tools' : 'Show tools';
    toolBtn.setAttribute('aria-expanded', String(open));
    try { localStorage.setItem('as.tools', open ? 'open' : 'closed'); } catch { /* storage blocked */ }
  };
  toolBtn.addEventListener('click', () => setTools(ws.classList.contains('tools-closed')));
  setTools(localStorage.getItem('as.tools') === 'open');

  /* step hints on or off; remembered per browser */
  const hintBtn = $('#hintToggle');
  const setHints = on => {
    document.body.classList.toggle('hints-off', !on);
    hintBtn.textContent = on ? 'Hints on' : 'Hints off';
    hintBtn.setAttribute('aria-pressed', String(on));
    try { localStorage.setItem('as.hints', on ? 'on' : 'off'); } catch { /* storage blocked */ }
  };
  hintBtn.addEventListener('click', () => setHints(document.body.classList.contains('hints-off')));
  setHints(localStorage.getItem('as.hints') !== 'off');

  /* stage ↔ viewports cross wiring */
  stage.onImage(() => refreshPromptButtons());
  initParts();
  initSockets({
    getView: () => state.view,
    onChange: () => { markDirty(); sockets.refresh(); },
  });
  initAssembly({ getView: () => state.view, onChange: markDirty });
  initArena();
  initModelPreview();
  initWorkbench(state);
  viewports.onSelect(v => { state.view = v; refreshPromptButtons(); sockets.refresh(); assembly.refresh(); });
  viewports.onChange(() => { markDirty(); refreshPromptButtons(); });

  /* viewports lift images to the stage */
  viewports.setLift(src => stage.setImage(src));

  refreshBadge().then(refreshPromptButtons);

  /* test hooks (used by .verify scripts; harmless in normal use) */
  window.__asTestSetStage = src => stage.setImage(src);
  window.__asTestSetView = (v, src) => viewports.setImage(v, src);
  window.__asArena = arenaState;
  window.__asArenaShot = arenaSnapshot;
  window.__asArenaSweep = arenaSweep;
  window.__asState = () => ({ view: state.view, busy: state.busy,
    filled: viewports.filledCount(),
    sendDisabled: $('#send').disabled });

  /* unsaved-changes guard */
  window.addEventListener('beforeunload', e => {
    if (dirty) { e.preventDefault(); e.returnValue = ''; }
  });
}

boot();
