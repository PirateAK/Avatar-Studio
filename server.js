/* server.js — Avatar Studio: zero-dependency static server + AI proxy.
   Browser files are served from this directory; /api/ai/* proxies the image
   provider so the API key never reaches the browser. Provider layer salvaged
   from Creative-with-AI (native Gemini generateContent with chat-completions
   fallback), unchanged in behavior. */

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = __dirname;
const CONFIG_DIR = path.join(ROOT, 'config');
const AI_FILE = path.join(CONFIG_DIR, 'ai-provider.json');
const PORT = Number(process.env.PORT || 8788);
const HOST = process.env.HOST || '127.0.0.1';
const MAX_BODY = 64 * 1024 * 1024;           // view payloads are large data URLs

function ensureConfigDir() {
  try { fs.mkdirSync(CONFIG_DIR, { recursive: true, mode: 0o700 }); } catch { /* exists */ }
}
function readJson(file, fallback = {}) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}
function writeJson(file, obj) {
  ensureConfigDir();
  fs.writeFileSync(file, JSON.stringify(obj, null, 2), { mode: 0o600 });
}
function maskKey(key) {
  if (!key) return '';
  if (key.length <= 8) return '••••';
  return `${key.slice(0, 3)}…${key.slice(-4)} (set)`;
}

/* ----------------------------------------------------------- AI config */
/* Same shape as Creative-with-AI: { provider, baseUrl, imageModel,
   textModel, apiKey } in config/ai-provider.json (mode 0600, never served).
   Env vars act as fallbacks so the key can also arrive out-of-band. */
function aiConfig() {
  const envKey = process.env.GEMINI_API_KEY || process.env.OPENAI_API_KEY || process.env.AI_API_KEY || '';
  const file = readJson(AI_FILE, {});
  const cfg = {
    provider: file.provider || (envKey ? 'openai-compatible' : 'none'),
    baseUrl: file.baseUrl || process.env.AI_BASE_URL || 'https://generativelanguage.googleapis.com/v1beta/openai',
    imageModel: file.imageModel || process.env.AI_IMAGE_MODEL || 'gemini-nano-banana-2.1',
    textModel: file.textModel || process.env.AI_TEXT_MODEL || 'gemini-3.5-flash-lite',
    apiKey: String(file.apiKey || envKey),
  };
  cfg.configured = cfg.provider !== 'none' && !!cfg.apiKey;
  return cfg;
}

/* Print/display-quality presets, salvaged from CWA. Gemini's native image
   endpoint takes an imageSize tier (1K/2K/4K) plus optional aspect ratio;
   measured output for gemini-nano-banana-2.1: 1K→1024², 2K→2048²,
   4K→5504×3072 (square prompt). */
const IMAGE_QUALITY = {
  draft:    { imageSize: '1K', label: 'Draft (1K)' },
  standard: { imageSize: '2K', label: 'Standard (2K)' },
  poster:   { imageSize: '4K', label: 'Poster (4K)' },
};
const ASPECT_RATIOS = ['1:1', '2:3', '3:2', '3:4', '4:3', '9:16', '16:9'];

function normalizeQuality(quality) {
  const key = String(quality || '').toLowerCase();
  return IMAGE_QUALITY[key] ? key : 'standard';
}

/* ----------------------------------------------------------- HTTP helpers */
function json(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(body);
}
function fail(res, code, error, detail = '') {
  json(res, code, { ok: false, error, detail });
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', c => {
      size += c.length;
      if (size > MAX_BODY) { reject(new Error('Payload too large (64 MB max)')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
      catch { reject(new Error('Invalid JSON body')); }
    });
    req.on('error', reject);
  });
}

/* ----------------------------------------------------------- provider layer */
/* Salvaged from Creative-with-AI server.js. Behaviors preserved:
   - native generateContent first for Gemini hosts/models, chat fallback;
   - chat-completions editing for nano-banana (no /images/edits on Google);
   - response_format=b64_json so no signed-URL second download;
   - timeout + one stall-retry; real provider errors never retried. */

function providerError(j, r) {
  const e = (Array.isArray(j) ? j[0] : j)?.error;
  return e?.message || `${r.status} ${r.statusText}`;
}

async function doFetch(url, opts, timeoutMs) {
  let lastErr;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      return await fetch(url, { ...opts, signal: AbortSignal.timeout(timeoutMs) });
    } catch (e) {
      lastErr = e;
      const stall = e?.name === 'TimeoutError' || e?.name === 'AbortError' ||
        /timeout|aborted/i.test(e?.message || '');
      if (!stall) throw e;
    }
  }
  throw lastErr;
}

function layerImages(layers) {
  if (!Array.isArray(layers) || layers.length <= 1) return [];
  const out = [];
  for (const u of layers) {
    const m = /^data:(image\/[a-z+.-]+);base64,([A-Za-z0-9+/=]+)$/.exec(String(u || ''));
    if (m) out.push({ mime: m[1], b64: m[2] });
  }
  return out.length > 1 ? out : [];
}

async function urlToDataUrl(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`Could not download the result image (${r.status}).`);
  const buf = Buffer.from(await r.arrayBuffer());
  const type = r.headers.get('content-type') || 'image/png';
  return `data:${type};base64,${buf.toString('base64')}`;
}

/* Google's OpenAI layer no longer serves Gemini image models through
   /images/generations (404 — probed Oct 2026), so Gemini-shaped configs go
   native-first with a chat-completions fallback. */
function usesChatEdit(cfg) {
  return /generativelanguage\.googleapis\.com/i.test(cfg.baseUrl || '') ||
    /gemini|nano-banana/i.test(cfg.imageModel || '');
}
function usesNativeGemini(cfg) {
  return /generativelanguage\.googleapis\.com/i.test(cfg.baseUrl || '');
}

/* Native route: inlineData parts, responseModalities IMAGE, imageSize tier. */
async function providerGeminiNative(cfg, { dataUrl, prompt, layers = null, quality, aspectRatio }) {
  const model = cfg.imageModel || 'gemini-nano-banana-2.1';
  const base = String(cfg.baseUrl || 'https://generativelanguage.googleapis.com/v1beta/openai')
    .replace(/\/openai\/?$/, '');
  const parts = [{ text: `${prompt}\n\nReturn only the finished image — no commentary.` }];
  const stacked = layerImages(layers);
  if (stacked.length) {
    parts.push(...stacked.map(s => ({ inlineData: { mimeType: s.mime, data: s.b64 } })));
  } else if (dataUrl) {
    const m = /^data:(image\/[a-z+.-]+);base64,(.+)$/i.exec(dataUrl || '');
    if (!m) throw new Error('Expected a base64 image data URL.');
    parts.push({ inlineData: { mimeType: m[1], data: m[2] } });
  }
  const imageConfig = { imageSize: IMAGE_QUALITY[normalizeQuality(quality)].imageSize };
  if (aspectRatio && ASPECT_RATIOS.includes(String(aspectRatio))) {
    imageConfig.aspectRatio = String(aspectRatio);
  }
  const r = await doFetch(`${base}/models/${model}:generateContent`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': String(cfg.apiKey || '').trim() },
    body: JSON.stringify({
      contents: [{ role: 'user', parts }],
      generationConfig: { responseModalities: ['IMAGE'], imageConfig },
    }),
  }, 180000);
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(providerError(j, r));
  const found = (j?.candidates?.[0]?.content?.parts || []).find(p => p.inlineData?.data || p.inline_data?.data);
  const inl = found && (found.inlineData || found.inline_data);
  if (inl?.data) return `data:${inl.mimeType || inl.mime_type || 'image/png'};base64,${inl.data}`;
  const said = (j?.candidates?.[0]?.content?.parts || []).find(p => typeof p.text === 'string');
  const txt = said ? ` — the model replied “${said.text.slice(0, 120)}”` : '';
  throw new Error(`Provider returned no image${txt}`);
}

/* Chat-completions route: generation (no input image) and editing share it —
   the image is inlined only when there is one to edit. */
function extractChatImage(j) {
  const msg = j?.choices?.[0]?.message;
  const asUrl = s => {
    if (typeof s !== 'string') return null;
    if (/^data:image\//i.test(s) || /^https?:\/\//i.test(s)) return s;
    const m = /data:image\/[a-z+.-]+;base64,[A-Za-z0-9+/=]+/.exec(s);
    return m ? m[0] : null;
  };
  const visit = v => {
    if (v == null) return null;
    if (typeof v === 'string') return asUrl(v);
    if (Array.isArray(v)) { for (const it of v) { const r = visit(it); if (r) return r; } return null; }
    if (typeof v !== 'object') return null;
    const inline = v.inline_data || v.inlineData;
    if (inline?.data) return `data:${inline.mime_type || inline.mimeType || 'image/png'};base64,${inline.data}`;
    if (v.b64_json) return `data:image/png;base64,${v.b64_json}`;
    for (const k of ['image_url', 'image', 'source', 'url']) {
      const r = visit(v[k]);
      if (r) return r;
    }
    if (typeof v.data === 'string' && !v.url) {
      return `data:${v.mime_type || v.mimeType || 'image/png'};base64,${v.data}`;
    }
    return null;
  };
  for (const slot of [msg?.images, msg?.content, msg?.image, j?.images]) {
    const r = visit(slot);
    if (r) return r;
  }
  return null;
}

async function providerEditChat(cfg, { dataUrl, prompt, layers = null }) {
  const model = cfg.imageModel || 'gemini-nano-banana-2.1';
  const content = [{ type: 'text', text: `${prompt}\n\nReturn only the finished image — no commentary.` }];
  const stacked = layerImages(layers);
  if (stacked.length) {
    for (const s of stacked) content.push({ type: 'image_url', image_url: { url: `data:${s.mime};base64,${s.b64}` } });
  } else if (dataUrl) content.push({ type: 'image_url', image_url: { url: dataUrl } });
  const r = await doFetch(`${cfg.baseUrl.replace(/\/$/, '')}/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${cfg.apiKey}` },
    body: JSON.stringify({ model, messages: [{ role: 'user', content }] }),
  }, 180000);
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(providerError(j, r));
  const found = extractChatImage(j);
  if (!found) {
    const txt = typeof j?.choices?.[0]?.message?.content === 'string'
      ? ` — the model replied “${j.choices[0].message.content.slice(0, 120)}”` : '';
    throw new Error(`Provider returned no image${txt}`);
  }
  return found.startsWith('data:') ? found : await urlToDataUrl(found);
}

async function providerGeminiImage(cfg, input) {
  if (!usesNativeGemini(cfg)) return providerEditChat(cfg, input);
  try {
    return await providerGeminiNative(cfg, input);
  } catch (e) {
    try { return await providerEditChat(cfg, input); } catch { throw e; }
  }
}

async function providerImage(cfg, { prompt, size = 1024, quality, aspectRatio }) {
  if (usesChatEdit(cfg)) {
    const ratio = aspectRatio && ASPECT_RATIOS.includes(String(aspectRatio))
      ? `an aspect ratio of ${aspectRatio} (${ASPECT_RATIOS.includes(aspectRatio) ? aspectRatio : '1:1'})`
      : (typeof size === 'number'
        ? (size <= 1024 ? 'roughly square (1:1)' : size <= 1536 ? 'landscape (3:2, wider than tall)'
          : 'portrait (2:3, taller than wide)') : 'roughly square (1:1)');
    return providerGeminiImage(cfg, { prompt: `${prompt}\n\nCompose it as ${ratio}.`, quality, aspectRatio });
  }
  const model = cfg.imageModel || 'gpt-image-1';
  const payload = { model, prompt, n: 1, size: typeof size === 'number'
    ? (size <= 1024 ? '1024x1024' : size <= 1536 ? '1536x1024' : '1024x1536')
    : size };
  if (/dall-e/i.test(model)) payload.response_format = 'b64_json';
  if (/generativelanguage\.googleapis\.com/i.test(cfg.baseUrl)) payload.response_format = 'b64_json';
  const r = await doFetch(`${cfg.baseUrl.replace(/\/$/, '')}/images/generations`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${cfg.apiKey}` },
    body: JSON.stringify(payload),
  }, 120000);
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(providerError(j, r));
  const item = j.data?.[0];
  if (item?.b64_json) return `data:image/png;base64,${item.b64_json}`;
  if (item?.url) return await urlToDataUrl(item.url);
  throw new Error('Provider returned no image.');
}

async function providerText(cfg, { prompt }) {
  const r = await doFetch(`${cfg.baseUrl.replace(/\/$/, '')}/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${cfg.apiKey}` },
    body: JSON.stringify({
      model: cfg.textModel || 'gpt-4o-mini',
      messages: [
        { role: 'system', content: 'You are a concise assistant. Return the answer only — no preamble.' },
        { role: 'user', content: prompt },
      ],
      max_tokens: 600,
    }),
  }, 60000);
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(providerError(j, r));
  return j.choices?.[0]?.message?.content?.trim() || '';
}

async function providerEdit(cfg, input) {
  if (usesChatEdit(cfg)) return providerGeminiImage(cfg, input);
  return providerEditMultipart(cfg, input);
}

/* OpenAI-compatible edits: multipart /images/edits with repeated image[]
   parts (gpt-image-1 accepts up to 16 inputs). */
async function providerEditMultipart(cfg, { dataUrl, prompt, layers = null }) {
  const model = cfg.imageModel || 'gpt-image-1';
  const boundary = '----avs' + Math.random().toString(36).slice(2);
  const parts = [];
  const field = (name, value) => {
    parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`));
  };
  field('model', model);
  field('prompt', prompt);
  const stacked = layerImages(layers);
  const images = stacked.length
    ? stacked.map(s => ({ mime: s.mime, buf: Buffer.from(s.b64, 'base64') }))
    : [{ mime: 'image/png', buf: dataUrlToBuffer(dataUrl) }];
  for (const im of images) {
    parts.push(Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="image[]"; filename="input.png"\r\nContent-Type: ${im.mime}\r\n\r\n`));
    parts.push(im.buf);
    parts.push(Buffer.from(`\r\n`));
  }
  parts.push(Buffer.from(`--${boundary}--\r\n`));
  const r = await doFetch(`${cfg.baseUrl.replace(/\/$/, '')}/images/edits`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${cfg.apiKey}`, 'Content-Type': `multipart/form-data; boundary=${boundary}` },
    body: Buffer.concat(parts),
  }, 120000);
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(providerError(j, r));
  const item = j.data?.[0];
  if (item?.b64_json) return `data:image/png;base64,${item.b64_json}`;
  if (item?.url) return await urlToDataUrl(item.url);
  throw new Error('Provider returned no image.');
}

function dataUrlToBuffer(dataUrl) {
  const m = /^data:image\/[a-z+.-]+;base64,(.+)$/i.exec(dataUrl || '');
  if (!m) throw new Error('Expected a base64 image data URL.');
  return Buffer.from(m[1], 'base64');
}

/* ----------------------------------------------------------- API router */
async function handleApi(req, res, url) {
  const p = url.pathname;
  const method = req.method;

  if (p === '/api/ai/status' && method === 'GET') {
    const cfg = aiConfig();
    return json(res, 200, {
      configured: cfg.configured,
      provider: cfg.configured ? cfg.provider : 'none',
      mode: cfg.configured ? 'live' : 'demo',
      model: cfg.imageModel,
      keyMask: maskKey(cfg.apiKey),
      detail: cfg.configured
        ? `${cfg.provider} via ${cfg.baseUrl} · image ${cfg.imageModel} · text ${cfg.textModel} (key stored server-side)`
        : 'No provider configured — generation returns clearly labelled local demo samples.',
    });
  }

  if (p === '/api/ai/config' && method === 'POST') {
    const body = await readBody(req);
    const cur = readJson(AI_FILE, {});
    const next = {
      provider: String(body.provider || cur.provider || 'openai-compatible'),
      baseUrl: String(body.baseUrl || cur.baseUrl || ''),
      imageModel: String(body.imageModel || cur.imageModel || ''),
      textModel: String(body.textModel || cur.textModel || ''),
    };
    /* empty apiKey = keep the stored one (the mask never echoes the key) */
    const keyIn = String(body.apiKey || '').trim();
    if (keyIn) next.apiKey = keyIn;
    else if (cur.apiKey) next.apiKey = cur.apiKey;
    else if (process.env.GEMINI_API_KEY || process.env.OPENAI_API_KEY || process.env.AI_API_KEY) next.apiKey = '';
    else next.apiKey = cur.apiKey || '';
    writeJson(AI_FILE, next);
    const cfg = aiConfig();
    return json(res, 200, { ok: true, configured: cfg.configured, keyMask: maskKey(cfg.apiKey),
      detail: 'Saved to config/ai-provider.json (never served to the browser).' });
  }

  if (p === '/api/ai/image' && method === 'POST') {
    const body = await readBody(req);
    const cfg = aiConfig();
    if (!cfg.configured) return json(res, 200, { ok: true, demo: true, note: 'No provider configured — demo mode.' });
    try {
      const dataUrl = await providerImage(cfg, body);
      const q = normalizeQuality(body.quality);
      const bits = [`Generated by ${cfg.imageModel}`, IMAGE_QUALITY[q].label];
      if (body.aspectRatio && ASPECT_RATIOS.includes(String(body.aspectRatio))) bits.push(String(body.aspectRatio));
      return json(res, 200, { ok: true, demo: false, dataUrl, quality: q, note: bits.join(' · ') });
    } catch (e) {
      return fail(res, 502, `Provider error: ${e.message}`, 'Check the model name, base URL and key in Setup → AI provider.');
    }
  }

  if (p === '/api/ai/text' && method === 'POST') {
    const body = await readBody(req);
    const cfg = aiConfig();
    if (!cfg.configured) return json(res, 200, { ok: true, demo: true, note: 'No provider configured — demo mode.' });
    try {
      const text = await providerText(cfg, body);
      return json(res, 200, { ok: true, demo: false, text, note: `Generated by ${cfg.textModel}` });
    } catch (e) {
      return fail(res, 502, `Provider error: ${e.message}`);
    }
  }

  if (p === '/api/ai/edit' && method === 'POST') {
    const body = await readBody(req);
    const cfg = aiConfig();
    if (!cfg.configured) return json(res, 200, { ok: true, demo: true, note: 'No provider configured — demo mode.' });
    try {
      const nLayers = layerImages(body.layers).length;
      if (nLayers > 1) console.log(`   layered edit — ${nLayers} layer images received`);
      const dataUrl = await providerEdit(cfg, { dataUrl: body.dataUrl, layers: body.layers, prompt: body.prompt, quality: body.quality });
      return json(res, 200, { ok: true, demo: false, dataUrl, note: `Edited by ${cfg.imageModel}` });
    } catch (e) {
      /* Same shape as CWA: fail loudly so the client's catch runs and the
         provider's actual reason reaches the toast — never fake success. */
      return fail(res, 502, `Provider error: ${e.message}`,
        'Check the model name, base URL and key in Setup → AI provider.');
    }
  }

  return fail(res, 404, `Unknown API route: ${method} ${p}`);
}

/* ----------------------------------------------------------- static files */
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.webmanifest': 'application/manifest+json',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

/* Build id changes on every server start. Local asset URLs get ?v=<id> so
   upstream caches cannot keep serving old css/js under the same URL. */
const BUILD_ID = Date.now().toString(36);
const withVersion = (text, ext) => {
  if (ext === '.html') {
    return text
      .replace(/(href=")(styles\.css)(")/g, `$1$2?v=${BUILD_ID}$3`)
      .replace(/(src=")(js\/[^"?]+\.js)(")/g, `$1$2?v=${BUILD_ID}$3`);
  }
  if (ext === '.js') {
    return text.replace(/((?:\bfrom|\bimport)\s*\(?\s*)(['"])(\.\.?\/[^'"?#]+?\.js)\2/g,
      (m, pre, q, spec) => `${pre}${q}${spec}?v=${BUILD_ID}${q}`);
  }
  return text;
};

function serveStatic(req, res, url) {
  let p = url.pathname;
  if (p === '/') p = '/index.html';
  /* config/, dotfiles and key extensions are never served */
  if (/(^|\/)\.(?!well-known)|(^|\/)config(\/|$)/.test(p) ||
      /\.(env|pem|key|json)$/i.test(p) && !/manifest|package|tsconfig/.test(p)) {
    return fail(res, 403, 'Forbidden');
  }
  const full = path.normalize(path.join(ROOT, decodeURIComponent(p)));
  if (!full.startsWith(ROOT)) return fail(res, 403, 'Forbidden');
  fs.readFile(full, (err, data) => {
    if (err) return fail(res, 404, 'Not found');
    const ext = path.extname(full).toLowerCase();
    const body = (ext === '.html' || ext === '.js') ? withVersion(data.toString('utf8'), ext) : data;
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(body);
  });
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  if (url.pathname.startsWith('/api/')) {
    handleApi(req, res, url).catch(e => fail(res, 500, e.message));
  } else {
    serveStatic(req, res, url);
  }
});

server.listen(PORT, HOST, () => {
  const cfg = aiConfig();
  console.log(`
  ┌───────────────────────────────────────────┐
  │  Avatar Studio                            │
  └───────────────────────────────────────────┘
   Studio:   http://${HOST}:${PORT}
   AI mode:  ${cfg.configured ? `LIVE (${cfg.provider}, ${cfg.imageModel})` : 'DEMO — no provider configured (Setup → AI provider)'}
   Config:   config/ (never served to the browser)
`);
});
