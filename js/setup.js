/* setup.js — the Setup dialog: AI provider settings and monitor calibration
   for the grid scale. Provider shape matches Creative-with-AI:
   { provider, baseUrl, imageModel, textModel, apiKey } → config/ai-provider.json
   server-side (the key never touches the browser). */

import { $, el, toast, openDialog } from './util.js';
import { refreshAiStatus } from './ai.js';
import { storage } from './storage.js';

export const setup = {
  open(onSaved) {
    const dlg = openDialog(el('div', {},
      el('h3', { text: 'Setup' }),

      el('div', { class: 'tp-label', text: 'AI provider (stored server-side in config/ai-provider.json)' }),
      el('div', { class: 'tp-row' },
        el('label', { class: 'tp-label', style: 'min-width:90px', text: 'Base URL' }),
        el('input', { class: 'input', id: 'suBaseUrl', style: 'flex:1', type: 'text',
          placeholder: 'https://generativelanguage.googleapis.com/v1beta/openai' })),
      el('div', { class: 'tp-row' },
        el('label', { class: 'tp-label', style: 'min-width:90px', text: 'Image model' }),
        el('input', { class: 'input', id: 'suImageModel', style: 'flex:1', type: 'text',
          placeholder: 'gemini-nano-banana-2.1' })),
      el('div', { class: 'tp-row' },
        el('label', { class: 'tp-label', style: 'min-width:90px', text: 'Text model' }),
        el('input', { class: 'input', id: 'suTextModel', style: 'flex:1', type: 'text',
          placeholder: 'gpt-4o-mini' })),
      el('div', { class: 'tp-row' },
        el('label', { class: 'tp-label', style: 'min-width:90px', text: 'API key' }),
        el('input', { class: 'input', id: 'suApiKey', style: 'flex:1', type: 'password',
          placeholder: 'paste a new key, or leave blank to keep the stored one' })),
      el('div', { class: 'muted tiny', id: 'suKeyNote' }),

      el('hr', { style: 'border-color:var(--line);margin:14px 0' }),

      el('div', { class: 'tp-label', text: 'Grid scale calibration (for the 1:1 readout)' }),
      el('div', { class: 'muted tiny', style: 'margin-bottom:6px',
        text: 'Measure the black bar below with a real ruler, enter its target length. This stores your screen’s pixels-per-inch.' }),
      el('div', { id: 'suRuler', style: 'height:10px;background:#000;border:1px solid var(--line);width:96px;margin-bottom:6px' }),
      el('div', { class: 'tp-row' },
        el('input', { class: 'input tiny', id: 'suRulerIn', type: 'number', step: '0.05', min: '0.1', style: 'width:80px', placeholder: 'inches' }),
        el('span', { class: 'muted tiny', text: 'inches on screen' }),
        el('span', { class: 'grow' }),
        el('span', { class: 'muted tiny', id: 'suPpi' })),

      el('div', { class: 'dlg-actions' },
        el('button', { class: 'btn', type: 'button', text: 'Cancel', onclick: () => dlg.close() }),
        el('button', { class: 'btn primary', type: 'button', text: 'Save', onclick: () => save(dlg, onSaved) }))),
      { onClose: () => {} });

    /* prefill from current status + saved calibration */
    refreshAiStatus().then(st => {
      $('#suKeyNote').textContent = st.keyMask ? `Stored key: ${st.keyMask}` : (st.detail || '');
      if (st.model) $('#suImageModel').placeholder = st.model;
    });
    storage.get('session', 'calibration').then(rec => {
      if (rec) $('#suPpi').textContent = `calibrated: ${rec.ppi.toFixed(1)} ppi`;
    });
  },
};

async function save(dlg, onSaved) {
  const body = {};
  const baseUrl = $('#suBaseUrl').value.trim();
  const imageModel = $('#suImageModel').value.trim();
  const textModel = $('#suTextModel').value.trim();
  const apiKey = $('#suApiKey').value.trim();
  if (baseUrl) body.baseUrl = baseUrl;
  if (imageModel) body.imageModel = imageModel;
  if (textModel) body.textModel = textModel;
  if (apiKey) body.apiKey = apiKey;

  try {
    const r = await fetch('/api/ai/config', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const j = await r.json();
    if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
    toast(j.configured ? 'Provider saved — live mode.' : 'Saved, but no key yet — demo mode continues.', 'ok');
  } catch (e) {
    toast(`Could not save provider: ${e.message}`, 'err');
    return;
  }

  const inches = Number($('#suRulerIn').value);
  if (inches > 0) {
    const ppi = 96 / inches;    // the ruler div is 96 CSS px wide
    await storage.put('session', { id: 'calibration', ppi, at: Date.now() });
    toast(`Screen calibrated at ${ppi.toFixed(1)} ppi.`, 'ok');
  }
  dlg.close();
  if (onSaved) onSaved();
}
