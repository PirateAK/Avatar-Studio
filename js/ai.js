/* ai.js — Avatar Studio client-side AI calls. The server proxies the
   provider (key stays in config/ on the machine running the server), so the
   client only ever talks to /api/ai/*. Response/error shapes mirror
   Creative-with-AI so toasts and fallbacks behave identically. */

async function post(path, body) {
  const r = await fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
  return j;
}

export async function refreshAiStatus() {
  try {
    const r = await fetch('/api/ai/status', { cache: 'no-store' });
    const j = await r.json();
    return { configured: !!j.configured, mode: j.mode, model: j.model, detail: j.detail, keyMask: j.keyMask };
  } catch {
    return { configured: false, mode: 'demo', model: '', detail: 'Server unreachable.', keyMask: '' };
  }
}

/* ------------------------------------------------------- demo fallbacks */
/* Clearly-labelled local samples when no provider is configured. */

export function demoImage(prompt = '') {
  const c = document.createElement('canvas');
  c.width = 1024; c.height = 1024;
  const g = c.getContext('2d');
  const hue = [...String(prompt)].reduce((n, ch) => (n * 31 + ch.charCodeAt(0)) % 360, 137);
  const grad = g.createLinearGradient(0, 0, 1024, 1024);
  grad.addColorStop(0, `hsl(${hue} 60% 30%)`);
  grad.addColorStop(1, `hsl(${(hue + 70) % 360} 60% 55%)`);
  g.fillStyle = grad;
  g.fillRect(0, 0, 1024, 1024);
  g.fillStyle = 'rgba(255,255,255,.92)';
  g.font = 'bold 54px system-ui, sans-serif';
  g.textAlign = 'center';
  g.fillText('DEMO SAMPLE', 512, 470);
  g.font = '28px system-ui, sans-serif';
  const words = String(prompt || 'No prompt').split(/\s+/).slice(0, 6).join(' ');
  g.fillText(words.slice(0, 40), 512, 560);
  g.font = '22px system-ui, sans-serif';
  g.fillText('Configure Setup → AI provider for live generation', 512, 620);
  return c.toDataURL('image/png');
}

/* ------------------------------------------------------- API calls */

export async function generateImage({ prompt, quality = 'standard', aspectRatio = null }) {
  const j = await post('/api/ai/image', { prompt, quality, aspectRatio });
  if (j.demo) return { dataUrl: demoImage(prompt), demo: true, note: j.note };
  return { dataUrl: j.dataUrl, demo: false, note: j.note };
}

export async function editText({ dataUrl = null, layers = null, prompt, quality = null }) {
  const j = await post('/api/ai/edit', { dataUrl, layers, prompt, quality });
  if (j.demo) return { dataUrl: demoImage(prompt), demo: true, note: j.note };
  return { dataUrl: j.dataUrl, demo: false, note: j.note };
}

export async function generateText({ prompt }) {
  const j = await post('/api/ai/text', { prompt });
  if (j.demo) return { text: '(demo mode — no text model configured)', demo: true, note: j.note };
  return { text: j.text, demo: false, note: j.note };
}

/* ------------------------------------------------------- director prompts */
/* Each director turns the user's prompt + context into the exact instruction
   the image model needs. VIEW_ORDER defines the consistency chain: the first
   view is generated fresh; every later view is an EDIT of an earlier one so
   the object stays the same across all six sides. */

export const VIEWS = ['front', 'back', 'left', 'right', 'top', 'bottom'];

/* Shared framing rules for every orthographic side view. These keep scale,
   position, lighting and background identical across the six views so the
   sides can later be matched, cut out and assembled. */
const SIDE_RULES = 'Render as a strict orthographic side view: camera level with the object’s mid-height, no perspective tilt, no top-down or low-angle. Centre the whole object horizontally, with its feet/base on the same ground line at the bottom and its full height filling about 80% of the frame height. Symmetric neutral rest pose, every limb visible, no limb hidden behind another where avoidable. Flat, plain, uniform mid-grey background with no floor, horizon, or cast shadow. Even diffuse lighting, no cast shadows. Same colours, materials and proportions as the reference.';

export const DIRECTORS = {
  'generate-view': {
    label: 'Generate first view',
    needs: [],
    build: ({ prompt, quality }) => ({
      kind: 'generate',
      prompt: `${prompt}. ${SIDE_RULES}`,
      quality,
    }),
  },
  'next-view': {
    label: 'Generate next view of this object',
    needs: ['source', 'target'],
    /* source = the SELECTED filled viewport (reference image); target = the
       view to produce. Consistency comes from editing the reference rather
       than generating fresh. */
    build: ({ prompt, source, target }) => ({
      kind: 'edit',
      dataUrl: source.dataUrl,
      prompt: `This image shows the ${source.view} view of an object. Produce the ${target} view of the SAME object: identical shape, colours, materials, proportions and details, seen from the ${target}. ${SIDE_RULES} ${prompt}`,
    }),
  },
  'modify-view': {
    label: 'Modify selected view',
    needs: ['source'],
    build: ({ prompt, source }) => ({
      kind: 'edit',
      dataUrl: source.dataUrl,
      prompt: `Edit this image. ${prompt} Keep everything else exactly as it is.`,
    }),
  },
  'texture-overlay': {
    label: 'Create texture overlay',
    needs: ['source'],
    build: ({ prompt, source }) => ({
      kind: 'edit',
      dataUrl: source.dataUrl,
      prompt: `Apply a texture/material to this object as an overlay: ${prompt}. Preserve the object's silhouette, proportions and lighting exactly; change only its surface appearance.`,
    }),
  },
  'blend-views': {
    label: 'Blend views into one 3D model',
    needs: ['layers'],
    build: ({ prompt, layers }) => ({
      kind: 'edit',
      layers,
      prompt: `These images are six orthographic views (front, back, left, right, top, bottom) of one object, in that order. Assemble them mentally into a single three-dimensional object and render a realistic isometric 3/4 view of it, consistent with all six views: correct proportions, colours and details. Plain neutral studio background. ${prompt}`,
    }),
  },
};
