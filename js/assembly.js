/* assembly.js — attach saved cut-outs to sockets for the selected side.
   Parts are snapshots inside the project build record so later Library edits
   or deletion cannot silently change an assembled beast. */
import { $, el, toast, confirmDialog } from './util.js';
import { storage } from './storage.js';
import { stage } from './stage.js';
import { viewports } from './viewports.js';
import { sockets } from './sockets.js';
import { MAX_POSES, ANGLE_LIMIT, BODY_DEFAULTS, BODY_LIMITS, makePose, newMove, samplePose, sampleBodyPose } from './poses.js';

const attached = {};
const moves = [];
const live = new Map();
const cache = new Map();
const st = { parts: [], filter: 'all', selected: null, active: false, move: null, playing: 0, t0: 0, body: { ...BODY_DEFAULTS } };
const angleOf = a => (live.has(a.id) ? live.get(a.id) : (a.angle || 0));
let ctx = { getView: () => null, onChange: () => {} };
let overlay, g;
const listFor = v => (attached[v] ||= []);

/* ---- parent links (optional). An attachment may point at a parent
   attachment: { id, x, y } where (x,y) is the child joint's anchor in parent
   part pixels. Absent/null parent = the classic flat behaviour. ---- */
const PARENT_CHAIN_MAX = 8;
const linkedParentOf = a => (a.parent && a.parent.id ? a.parent : null);

/* ordered ancestor chain [root … a]; broken or cyclic links degrade to flat */
function chainOf(a, entries = listFor(selectedView())) {
  const byId = new Map(entries.map(x => [x.id, x]));
  const chain = [a];
  const seen = new Set([a.id]);
  let cur = a;
  while (cur && chain.length < PARENT_CHAIN_MAX) {
    const p = linkedParentOf(cur);
    if (!p || !byId.has(p.id) || seen.has(p.id)) break;
    cur = byId.get(p.id);
    seen.add(cur.id);
    chain.unshift(cur);
  }
  return chain;
}

/* would making `candidate` the parent of `a` create a cycle? */
function wouldCycle(a, candidate) {
  let cur = candidate, hops = 0;
  while (cur && hops < PARENT_CHAIN_MAX) {
    if (cur.id === a.id) return true;
    const p = linkedParentOf(cur);
    if (!p) return false;
    cur = listFor(selectedView()).find(x => x.id === p.id);
    hops++;
  }
  return true;
}

/* anchor for linking child → parent: the child joint's body-space point,
   expressed in parent part pixels at the parent's current angle. Capturing
   it at the parent's live angle means linking never visually moves anything. */
function anchorFor(child, parent, v) {
  const cs = sockets.list(v).find(s => s.id === child.socketId);
  const ps = sockets.list(v).find(s => s.id === parent.socketId);
  if (!cs || !ps) return null;
  const th = angleOf(parent) * Math.PI / 180, c = Math.cos(th), sn = Math.sin(th);
  const pj = parent.part.joint, rx = cs.x - ps.x, ry = cs.y - ps.y;
  return { x: pj.x + c * rx + sn * ry, y: pj.y - sn * rx + c * ry };
}

function recordCopy(p) {
  return { id: p.id, name: p.name, tier: p.tier || 'green', hits: Number(p.hits) || 3,
    dataUrl: p.dataUrl, width: p.width, height: p.height,
    joint: { ...(p.joint || { x: p.width / 2, y: p.height / 2 }) }, radius: p.radius || 0 };
}
function imageFor(part) {
  let im = cache.get(part.id);
  if (!im) { im = new Image(); im.onload = draw; im.src = part.dataUrl; cache.set(part.id, im); }
  return im.complete && im.naturalWidth ? im : null;
}
function selectedView() { return ctx.getView(); }
function currentRecord() { const v = selectedView(); return v && viewports.record(v); }
function stageMatchesView() { const r = currentRecord(); return !!r && stage.image() === r.dataUrl; }
function resizeCanvas() {
  const stageCanvas = $('#stage'); if (!overlay || !stageCanvas) return;
  const w = stageCanvas.clientWidth, h = stageCanvas.clientHeight, dpr = devicePixelRatio || 1;
  if (!w || !h) return;
  if (overlay.width !== Math.round(w*dpr) || overlay.height !== Math.round(h*dpr)) {
    overlay.width = Math.round(w*dpr); overlay.height = Math.round(h*dpr);
  }
  overlay.style.width = `${w}px`; overlay.style.height = `${h}px`;
}
const screen = (x,y) => stage.toScreen(x,y);
function hitSocket(p) {
  const v = selectedView(); if (!v || !stageMatchesView()) return null;
  const busy = new Set(listFor(v).map(a => a.socketId)); let best = null, bestD = Infinity;
  for (const s of sockets.list(v)) {
    if (busy.has(s.id)) continue;
    const c = screen(s.x,s.y), edge = screen(s.x+s.radius,s.y);
    const d = Math.hypot(c.x-p.x,c.y-p.y), r = Math.max(12,Math.hypot(edge.x-c.x,edge.y-c.y)+5);
    if (d <= r && d < bestD) { best=s; bestD=d; }
  }
  return best;
}
/* ---- pose conversion for parent links ----
   Rendered angle = own angle + every ancestor's angle (what the arena nests).
   Link stores local = rendered − parent rendered per keyframe and at rest, so the
   on-screen pose does not change. Unlink reverses it. Nothing is clamped: if any
   converted value leaves ±ANGLE_LIMIT the whole change is refused and reported. */
const CONVERT_DP = 1000;
const roundDeg = v => Math.round(v * CONVERT_DP) / CONVERT_DP;

function ancestorsOf(a, entries) {
  const byId = new Map(entries.map(x => [x.id, x]));
  const out = [a], seen = new Set([a.id]);
  let cur = a;
  while (out.length < PARENT_CHAIN_MAX) {
    const p = linkedParentOf(cur), nx = p && byId.get(p.id);
    if (!nx || seen.has(nx.id)) break;
    out.push(nx); seen.add(nx.id); cur = nx;
  }
  return out;
}

/* an attachment's stored angle at one context, read the way playback reads it:
   key in this pose → that value; key absent from every pose of the move → rest angle;
   key absent from this pose but present in others → 0 (samplePose). m/pose null = rest. */
function localAt(x, m, pose) {
  if (!pose) return x.angle || 0;
  if (pose.angles && x.id in pose.angles) return pose.angles[x.id] ?? 0;
  const inMove = m.poses.some(p => p.angles && x.id in p.angles);
  return inMove ? 0 : (x.angle || 0);
}

function renderedAt(a, m, pose, entries) {
  return ancestorsOf(a, entries).reduce((s, x) => s + localAt(x, m, pose), 0);
}

/* compute every converted value for `a` under new parent `target` (null = unlink).
   Pure: reads state, changes nothing. Returns { rest, perMove, problems }. */
function planConversion(a, target, entries) {
  const problems = [];
  const conv = (m, pose, label) => {
    const wc = renderedAt(a, m, pose, entries);
    const wp = target ? renderedAt(target, m, pose, entries) : 0;
    const v = roundDeg(wc - wp);
    if (Math.abs(v) > ANGLE_LIMIT) problems.push({ label, value: v });
    return v;
  };
  const rest = conv(null, null, 'rest pose');
  const perMove = moves.map(m => ({ m, values: m.poses.map((p, i) => conv(m, p, `${m.name} · pose ${i + 1}`)) }));
  return { rest, perMove, problems };
}

function applyConversion(a, target, plan) {
  a.angle = plan.rest;
  for (const { m, values } of plan.perMove)
    m.poses.forEach((p, i) => { p.angles = { ...(p.angles || {}), [a.id]: values[i] }; });
}

function linkAttachment(a, pid, v, entries) {
  stopPlayback();
  const target = pid ? entries.find(x => x.id === pid) : null;
  let anchor = null;
  if (pid) {
    anchor = target ? anchorFor(a, target, v) : null;
    if (!target || !anchor) { toast('Could not link: anchor point missing.', 'err'); renderList(); return; }
  } else if (!a.parent) return;

  const plan = planConversion(a, target, entries);
  if (plan.problems.length) {
    const shown = plan.problems.slice(0, 4).map(p => `${p.label} = ${p.value}°`).join(', ');
    const more = plan.problems.length > 4 ? ` (+${plan.problems.length - 4} more)` : '';
    toast(`Not ${pid ? 'linked' : 'unlinked'}: “${a.part.name}” would exceed ±${ANGLE_LIMIT}° at ${shown}${more}. Nothing changed.`, 'err');
    renderList(); return;
  }
  applyConversion(a, target, plan);
  a.parent = target ? { id: target.id, x: anchor.x, y: anchor.y } : null;
  toast(target
    ? `“${a.part.name}” linked to “${target.part.name}”. Angles converted to relative; pose unchanged.`
    : `“${a.part.name}” unlinked — angles converted back to body-relative; pose unchanged.`);
  ctx.onChange(); renderList(); draw();
}

function draw() {
  if (!overlay || !g) return; resizeCanvas();
  const dpr = devicePixelRatio || 1;
  g.setTransform(1,0,0,1,0,0); g.clearRect(0,0,overlay.width,overlay.height);
  if (!stageMatchesView()) return;
  const v=selectedView(), ss=sockets.list(v), entries=listFor(v);
  for (const a of entries) {
    const s=ss.find(x=>x.id===a.socketId), im=imageFor(a.part); if (!s || !im) continue;
    // part pixel (u,v) -> body image space, composing parent links:
    // local: rotate (u,v) about the part joint, then place relative to the
    // anchor point (parent link) or the own socket (flat).
    const chain=chainOf(a);
    const toBody=(u,vv)=>{
      let px=u, py=vv;
      for (let i=chain.length-1;i>=0;i--) {
        const link=chain[i], th=angleOf(link)*Math.PI/180, c=Math.cos(th), sn=Math.sin(th);
        const j=link.part.joint;
        const dx=px-j.x, dy=py-j.y;
        px=j.x+c*dx-sn*dy; py=j.y+sn*dx+c*dy;
        const at=i>0?linkedParentOf(link):null;
        const sock=at?null:ss.find(x=>x.id===link.socketId);
        const bx=at?at.x:sock?.x, by=at?at.y:sock?.y;
        if (bx==null||by==null) continue;
        px+=bx-j.x; py+=by-j.y;
      }
      return {x:px,y:py};
    };
    const o=screen(toBody(0,0).x,toBody(0,0).y), px=screen(toBody(1,0).x,toBody(1,0).y), py=screen(toBody(0,1).x,toBody(0,1).y);
    g.setTransform((px.x-o.x)*dpr,(px.y-o.y)*dpr,(py.x-o.x)*dpr,(py.y-o.y)*dpr,o.x*dpr,o.y*dpr);
    g.drawImage(im,0,0,a.part.width,a.part.height);
  }
  g.setTransform(dpr,0,0,dpr,0,0);
  const busy=new Set(entries.map(a=>a.socketId));
  for (const s of ss) {
    const c=screen(s.x,s.y),e=screen(s.x+s.radius,s.y),r=Math.hypot(e.x-c.x,e.y-c.y);
    g.beginPath();g.arc(c.x,c.y,r,0,Math.PI*2);g.strokeStyle='#252a31';g.lineWidth=7;g.stroke();
    g.beginPath();g.arc(c.x,c.y,r,0,Math.PI*2);g.strokeStyle=busy.has(s.id)?'#9a9eab':'#f2b84b';g.lineWidth=3;g.stroke();
    g.beginPath();g.arc(c.x,c.y,3,0,Math.PI*2);g.fillStyle=busy.has(s.id)?'#9a9eab':'#f2b84b';g.fill();
  }
}
function cancelSelection() { st.active=false; st.selected=null; if(overlay){overlay.style.pointerEvents='none';overlay.style.cursor='';} renderList(); draw(); }
function pointer(e) {
  if (!st.active || !st.selected || !stageMatchesView()) return;
  const rect=overlay.getBoundingClientRect(), p={x:e.clientX-rect.left,y:e.clientY-rect.top};
  const v=selectedView(), ss=sockets.list(v), busy=new Set(listFor(v).map(a=>a.socketId));

  const hit=hitSocket(p);
  if (hit) {
    const part=recordCopy(st.selected);
    listFor(v).push({id:`att-${Date.now()}-${Math.random().toString(36).slice(2,7)}`,socketId:hit.id,angle:0,part});
    st.active=false;overlay.style.pointerEvents='none';overlay.style.cursor='';ctx.onChange();renderList();draw();
    toast(`Attached “${part.name}” to ${v}.`,'ok');
    return;
  }
  const near=ss.find(s=>{const c=screen(s.x,s.y),edge=screen(s.x+s.radius,s.y);return Math.hypot(c.x-p.x,c.y-p.y)<Math.max(12,Math.hypot(edge.x-c.x,edge.y-c.y)+5);});
  if (near && busy.has(near.id)) { toast('That socket is already occupied. Click an open gold socket or empty space to add one.','err'); return; }
  const point=stage.toImage(p.x,p.y); if (!point) return;
  const source=stage.source(), size=Math.min(source.naturalWidth||source.width,source.naturalHeight||source.height);
  const added=sockets.add(v,point,Math.max(6,size*0.03));
  if (added) toast('New socket added. Click its ring again to attach the selected part.','ok');
}
function filteredParts() { return st.parts.filter(p=>p.kind==='part'&&(st.filter==='all'||(p.tier||'green')===st.filter)); }
function stepText() {
  const v = selectedView(), rec = currentRecord();
  if (!v || !rec) return 'Step 1: pick a side viewport with an image (Front, Back, Left, Right, Top, Bottom).';
  if (!st.parts.some(p => p.kind === 'part')) return 'Step 2: save a part first. Use the Part cutter in the left pane.';
  const entries = listFor(v);
  if (st.active) return 'Step 3: click a gold socket on the image to attach. Click empty space to add a new socket.';
  if (!entries.length) return 'Step 2: pick a saved part below. Then click a socket on the image.';
  const m = currentMove();
  if (!m) return 'Step 4: under Moves, click New. Set the angle, then click Add pose (2 to 4 poses).';
  if (m.poses.length < 2) return `Step 4: "${m.name}" needs at least 2 poses. Set an angle, then Add pose.`;
  return `Done. Open Arena (top bar) and press Play to watch "${m.name}".`;
}
function renderList() {
  const host=$('#buildPartList');if(!host)return;
  const v=selectedView(),entries=v?listFor(v):[];host.replaceChildren();
  const parts=filteredParts();
  if(!parts.length)host.append(el('div',{class:'build-empty',text:st.parts.some(p=>p.kind==='part')?'No parts in this tier yet.':'Save a cut part from the Part cutter to begin.'}));
  for(const p of parts){
    const card=el('button',{class:`build-part${st.selected?.id===p.id?' selected':''}`,type:'button',title:`Attach ${p.name}`});
    card.append(el('img',{src:p.dataUrl,alt:'',class:'build-thumb'}),el('span',{class:'build-part-name',text:p.name}),el('span',{class:`tier-dot tier-${p.tier||'green'}`}),el('span',{class:'build-part-meta',text:`${p.tier||'green'} · ${p.hits||3} hits`}));
    card.addEventListener('click',async()=>{
      if(st.active&&st.selected?.id===p.id){cancelSelection();return;}
      const view=selectedView(),rec=currentRecord();
      if(!view||!rec){toast('Select a filled viewport to assemble this part.','err');return;}
      st.selected=p;st.active=true;overlay.style.pointerEvents='auto';overlay.style.cursor='crosshair';
      if(!stageMatchesView())await stage.setImage(rec.dataUrl);
      renderList();draw();$('#buildHint').textContent='Selected. Click an open gold socket in the main view.';
    });host.append(card);
  }
  const ah=$('#buildAttached');ah.replaceChildren();
  if(!v)ah.append(el('div',{class:'muted tiny',text:'Select a viewport to see attachments.'}));
  else if(!entries.length)ah.append(el('div',{class:'muted tiny',text:`No parts attached to ${v}.`}));
  else for(const a of entries)ah.append(el('div',{class:'attached-row'},el('span',{class:`tier-dot tier-${a.part.tier}`}),el('span',{class:'attached-name',text:a.part.name}),el('span',{class:'muted tiny',text:`${a.part.hits} hits`}),el('button',{class:`btn tiny${a.core?' is-on':''}`,type:'button',text:a.core?'Core ✓':'Core',title:'Core part: the beast loses when this detaches',onclick:()=>{a.core=!a.core;ctx.onChange();renderList();}}),
    el('select',{class:'input tiny parent-select','aria-label':`Parent of ${a.part.name}`,title:'Link this part to a parent part: it inherits the parent rotation',
      onchange:e=>linkAttachment(a,e.currentTarget.value,v,entries)},
      el('option',{value:'',text:linkedParentOf(a)?'— body — (unlink)':'— body —'}),
      ...entries.filter(x=>x.id!==a.id&&!wouldCycle(a,x)).map(x=>el('option',{value:x.id,text:`↳ ${x.part.name}`,selected:linkedParentOf(a)?.id===x.id}))),
    el('button',{class:'btn tiny',type:'button',text:'Remove',onclick:()=>{const i=listFor(v).findIndex(x=>x.id===a.id);if(i>=0)listFor(v).splice(i,1);ctx.onChange();renderList();draw();}})));
  $('#buildViewLabel').textContent=v?`${v[0].toUpperCase()}${v.slice(1)} build`:'Select a side view';
  $('#buildShowView').disabled = !currentRecord();
  $('#buildCancel').disabled = !st.selected;
  $('#buildHint').textContent=st.active?'Selected. Click an open gold socket to attach, or empty space to add a socket.':'Choose a saved part, then click a socket in the main view.';
  renderAngles();renderBodyChannels();renderPoses();
  const steps=$('#buildSteps'); if(steps) steps.textContent=stepText();
  draw();
}
function allAttachments() { return Object.values(attached).flat(); }
function currentMove() { return moves.find(m => m.id === st.move) || null; }
function captureAngles() { const out = {}; for (const a of allAttachments()) out[a.id] = a.angle || 0; return out; }
function capturePose() { return makePose(captureAngles(), st.body); }
function syncBodyChannels() {
  for (const key of Object.keys(BODY_DEFAULTS)) {
    const input = $(`#body-${key}`), output = $(`#body-${key}-value`);
    if (!input) continue;
    input.value = String(st.body[key] ?? 0);
    if (output) output.textContent = key === 'lunge' ? `${(st.body[key] || 0).toFixed(2)}×` : `${Math.round(st.body[key] || 0)}°`;
  }
}
function renderBodyChannels() {
  const host = $('#buildBodyMotion');
  if (!host) return;
  host.replaceChildren();
  const specs = [
    ['lunge', 'Lunge', -BODY_LIMITS.lunge, BODY_LIMITS.lunge, 0.05],
    ['lean', 'Lean', -BODY_LIMITS.lean, BODY_LIMITS.lean, 1],
    ['turn', 'Turn', -BODY_LIMITS.turn, BODY_LIMITS.turn, 1],
  ];
  for (const [key, title, min, max, step] of specs) {
    const input = el('input', { id: `body-${key}`, type: 'range', min, max, step, value: st.body[key] || 0, 'aria-label': `Body ${title.toLowerCase()}` });
    const output = el('span', { id: `body-${key}-value`, class: 'muted tiny' });
    input.addEventListener('input', () => {
      stopPlayback();
      st.body[key] = Number(input.value);
      syncBodyChannels();
      ctx.onChange();
    });
    host.append(el('label', { class: 'angle-row body-motion-row' }, el('span', { class: 'attached-name', text: title }), input, output));
  }
  syncBodyChannels();
}
function applyPose(p) {
  for (const a of allAttachments()) a.angle = p.angles?.[a.id] ?? 0;
  st.body = { ...BODY_DEFAULTS, ...(p.body || {}) };
  syncBodyChannels();
  ctx.onChange(); renderAngles(); draw();
}
function stopPlayback() {
  if (st.playing) cancelAnimationFrame(st.playing);
  st.playing = 0; live.clear(); renderPoses(); draw();
}
function tick(now) {
  const m = currentMove();
  if (!m || m.poses.length < 2) return stopPlayback();
  const p = samplePose(m.poses, now - st.t0);
  st.body = sampleBodyPose(m.poses, now - st.t0);
  syncBodyChannels();
  live.clear(); for (const [k, v] of Object.entries(p)) live.set(k, v);
  draw(); st.playing = requestAnimationFrame(tick);
}
function togglePlay() {
  if (st.playing) return stopPlayback();
  const m = currentMove();
  if (!m || m.poses.length < 2) return toast('Add at least 2 poses to play a move.', 'err');
  st.t0 = performance.now(); st.playing = requestAnimationFrame(tick); renderPoses();
}
function renderAngles() {
  const host = $('#buildAngles'); if (!host) return;
  const v = selectedView(), entries = v ? listFor(v) : [];
  host.replaceChildren();
  if (!entries.length) { host.append(el('div', { class: 'muted tiny', text: 'Attach a part to set its angle.' })); return; }
  for (const a of entries) {
    const input = el('input', { type: 'range', min: -ANGLE_LIMIT, max: ANGLE_LIMIT, step: 1, value: a.angle || 0 });
    const out = el('span', { class: 'muted tiny', text: `${a.angle || 0}°` });
    input.addEventListener('input', () => {
      stopPlayback(); a.angle = Number(input.value); out.textContent = `${a.angle}°`; ctx.onChange(); draw();
    });
    host.append(el('label', { class: 'angle-row' }, el('span', { class: 'attached-name', text: a.part.name }), input, out));
  }
}
function renderPoses() {
  const sel = $('#buildMoveSelect'); if (!sel) return;
  if (!moves.some(m => m.id === st.move)) st.move = moves[0]?.id || null;
  sel.replaceChildren(...moves.map(m => el('option', { value: m.id, text: `${m.name} (${m.poses.length})` })));
  sel.value = st.move || '';
  const m = currentMove(), host = $('#buildPoseList'); host.replaceChildren();
  const nameIn = $('#buildMoveName'), status = $('#buildMoveStatus');
  if (nameIn) { nameIn.disabled = !m; nameIn.value = m?.name || ''; }
  if (status) status.textContent = !m ? '' : m.poses.length >= 2
    ? `Fight-ready · ${m.poses.length} poses`
    : `Needs ${2 - m.poses.length} more pose${m.poses.length === 1 ? '' : 's'} to fight`;
  if (!m) host.append(el('div', { class: 'muted tiny', text: 'Create a move to start posing.' }));
  else if (!m.poses.length) host.append(el('div', { class: 'muted tiny', text: 'No poses yet. Set angles, then add a pose.' }));
  m?.poses.forEach((p, i) => host.append(el('div', { class: 'attached-row' },
    el('span', { class: 'attached-name', text: `Pose ${i + 1}` }),
    el('button', { class: 'btn tiny', type: 'button', text: 'Set', onclick: () => { stopPlayback(); applyPose(p); } }),
    el('button', { class: 'btn tiny', type: 'button', text: 'Update', title: 'Replace this pose with the current angles',
      onclick: () => { stopPlayback(); const next = capturePose(); p.angles = next.angles; p.body = next.body; ctx.onChange(); renderPoses(); toast(`Pose ${i + 1} updated.`); } }),
    el('button', { class: 'btn tiny', type: 'button', text: 'Remove', onclick: () => { stopPlayback(); m.poses.splice(i, 1); ctx.onChange(); renderPoses(); } }))));
  $('#buildMoveDelete').disabled = !m;
  $('#buildPoseAdd').disabled = !m || m.poses.length >= MAX_POSES;
  $('#buildPlay').disabled = !m || m.poses.length < 2;
  $('#buildPlay').textContent = st.playing ? 'Stop' : 'Play';
}
export const assembly={
  async refresh(){st.parts=await storage.all('library');renderList();draw();},
  serialize(){
    const out={attached:{},moves:moves.map(m=>({id:m.id,name:m.name,poses:m.poses.map(p=>makePose(p.angles, p.body))}))};
    for(const[v,items]of Object.entries(attached))if(items.length)out.attached[v]=items.map(a=>({...a,part:{...a.part,joint:{...a.part.joint}}}));
    return out;
  },
  deserialize(data){
    // Legacy projects stored only the per-view attachment map at the top level.
    const legacy=!data||(!('attached' in data)&&!('moves' in data));
    const att=legacy?(data||{}):(data.attached||{}), mv=legacy?[]:(data.moves||[]);
    for(const k of Object.keys(attached))delete attached[k];
    for(const[v,items]of Object.entries(att))attached[v]=(items||[]).map(a=>({...a,angle:a.angle||0,part:{...a.part,joint:{...a.part.joint}}}));
    moves.length=0;moves.push(...mv.map(m=>({id:m.id,name:m.name,poses:(m.poses||[]).map(p=>makePose(p.angles, p.body))})));
    if(st.playing)cancelAnimationFrame(st.playing);st.playing=0;live.clear();
    st.move=moves[0]?.id||null;st.selected=null;st.active=false;if(overlay)overlay.style.pointerEvents='none';
    renderList();draw();
  },
  refreshDraw:draw,
};
export function initAssembly(callbacks){
  ctx={...ctx,...callbacks};overlay=$('#buildOverlay');g=overlay.getContext('2d');
  overlay.addEventListener('pointerdown',pointer);
  $('#buildTierFilter').addEventListener('change',e=>{st.filter=e.target.value;st.selected=null;st.active=false;overlay.style.pointerEvents='none';renderList();});
  $('#buildRefresh').addEventListener('click',()=>assembly.refresh());
  $('#buildCancel').addEventListener('click',cancelSelection);
  $('#buildMoveNew').addEventListener('click',()=>{stopPlayback();const m=newMove(`Move ${moves.length+1}`);moves.push(m);st.move=m.id;ctx.onChange();renderPoses();});
  $('#buildMoveSelect').addEventListener('change',e=>{stopPlayback();st.move=e.target.value;renderPoses();});
  $('#buildMoveDelete').addEventListener('click',async()=>{const m=currentMove();if(!m)return;if(!await confirmDialog({title:'Delete move?',body:`Delete “${m.name}” and its ${m.poses.length} pose${m.poses.length===1?'':'s'}? Matches will no longer use it.`,buttons:[{label:'Cancel',value:false},{label:'Delete',value:true,kind:'btn-primary'}]}))return;stopPlayback();const i=moves.indexOf(m);if(i>=0)moves.splice(i,1);st.move=moves[0]?.id||null;ctx.onChange();renderPoses();});
  $('#buildMoveName').addEventListener('change',e=>{const m=currentMove();if(!m)return;const name=e.target.value.trim();if(!name){e.target.value=m.name;return;}m.name=name;ctx.onChange();renderPoses();});
  $('#buildPoseAdd').addEventListener('click',()=>{const m=currentMove();if(!m)return;stopPlayback();m.poses.push(capturePose());ctx.onChange();renderPoses();});
  $('#buildPlay').addEventListener('click',togglePlay);
  $('#buildShowView').addEventListener('click',async()=>{const rec=currentRecord();if(rec?.dataUrl)await stage.setImage(rec.dataUrl);});
  window.addEventListener('resize',draw);stage.onImage(draw);stage.onRender(draw);
  let resizeDrawFrame = 0;
  const ro = new ResizeObserver(() => {
    if (resizeDrawFrame) return;
    resizeDrawFrame = requestAnimationFrame(() => { resizeDrawFrame = 0; draw(); });
  });
  ro.observe($('#mainwin'));
  viewports.onChange(()=>{renderList();draw();});
  window.addEventListener('librarychange',()=>assembly.refresh());
  viewports.onSelect(()=>{st.selected=null;st.active=false;overlay.style.pointerEvents='none';renderList();draw();});
  sockets.onChange(()=>{
    let pruned=false;
    for(const[v,items]of Object.entries(attached)){
      const valid=new Set(sockets.list(v).map(s=>s.id)), kept=items.filter(a=>valid.has(a.socketId));
      if(kept.length!==items.length){attached[v]=kept;pruned=true;}
    }
    if(pruned)ctx.onChange();
    renderList();draw();
  });
  assembly.refresh();
}
