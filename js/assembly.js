/* assembly.js — attach saved cut-outs to sockets for the selected side.
   Parts are snapshots inside the project build record so later Library edits
   or deletion cannot silently change an assembled beast. */
import { $, el, toast } from './util.js';
import { storage } from './storage.js';
import { stage } from './stage.js';
import { viewports } from './viewports.js';
import { sockets } from './sockets.js';

const attached = {};
const cache = new Map();
const st = { parts: [], filter: 'all', selected: null, active: false };
let ctx = { getView: () => null, onChange: () => {} };
let overlay, g;
const listFor = v => (attached[v] ||= []);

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
function draw() {
  if (!overlay || !g) return; resizeCanvas();
  const dpr = devicePixelRatio || 1;
  g.setTransform(1,0,0,1,0,0); g.clearRect(0,0,overlay.width,overlay.height);
  if (!stageMatchesView()) return;
  const v=selectedView(), ss=sockets.list(v), entries=listFor(v);
  for (const a of entries) {
    const s=ss.find(x=>x.id===a.socketId), im=imageFor(a.part); if (!s || !im) continue;
    const ox=s.x-a.part.joint.x, oy=s.y-a.part.joint.y, o=screen(ox,oy), px=screen(ox+1,oy), py=screen(ox,oy+1);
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
    listFor(v).push({id:`att-${Date.now()}-${Math.random().toString(36).slice(2,7)}`,socketId:hit.id,part});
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
  else for(const a of entries)ah.append(el('div',{class:'attached-row'},el('span',{class:`tier-dot tier-${a.part.tier}`}),el('span',{class:'attached-name',text:a.part.name}),el('span',{class:'muted tiny',text:`${a.part.hits} hits`}),el('button',{class:'btn tiny',type:'button',text:'Remove',onclick:()=>{const i=listFor(v).findIndex(x=>x.id===a.id);if(i>=0)listFor(v).splice(i,1);ctx.onChange();renderList();draw();}})));
  $('#buildViewLabel').textContent=v?`${v[0].toUpperCase()}${v.slice(1)} build`:'Select a side view';
  $('#buildShowView').disabled = !currentRecord();
  $('#buildCancel').disabled = !st.selected;
  $('#buildHint').textContent=st.active?'Selected. Click an open gold socket to attach, or empty space to add a socket.':'Choose a saved part, then click a socket in the main view.';
  draw();
}
export const assembly={
  async refresh(){st.parts=await storage.all('library');renderList();draw();},
  serialize(){const out={};for(const[v,items]of Object.entries(attached))if(items.length)out[v]=items.map(a=>({...a,part:{...a.part,joint:{...a.part.joint}}}));return out;},
  deserialize(data){for(const k of Object.keys(attached))delete attached[k];for(const[v,items]of Object.entries(data||{}))attached[v]=(items||[]).map(a=>({...a,part:{...a.part,joint:{...a.part.joint}}}));st.selected=null;st.active=false;if(overlay)overlay.style.pointerEvents='none';renderList();draw();},
  refreshDraw:draw,
};
export function initAssembly(callbacks){
  ctx={...ctx,...callbacks};overlay=$('#buildOverlay');g=overlay.getContext('2d');
  overlay.addEventListener('pointerdown',pointer);
  $('#buildTierFilter').addEventListener('change',e=>{st.filter=e.target.value;st.selected=null;st.active=false;overlay.style.pointerEvents='none';renderList();});
  $('#buildRefresh').addEventListener('click',()=>assembly.refresh());
  $('#buildCancel').addEventListener('click',cancelSelection);
  $('#buildShowView').addEventListener('click',async()=>{const rec=currentRecord();if(rec?.dataUrl)await stage.setImage(rec.dataUrl);});
  window.addEventListener('resize',draw);stage.onImage(draw);stage.onRender(draw);
  const ro=new ResizeObserver(draw);ro.observe($('#mainwin'));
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
