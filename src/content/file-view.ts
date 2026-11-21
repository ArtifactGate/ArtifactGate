/**
 * How the viewer shows the single file of a `file` artifact, decided by its content type (never by what the
 * publisher claimed):
 * - media: image/audio/video in a small generated page inside the sandboxed frame
 * - inline: text, SVG, HTML — the file itself in the sandboxed frame (text types served as text/plain)
 * - pdf: the browser's PDF viewer, which refuses sandboxed frames: see serve.ts for the narrow exception
 * - download: anything else; no frame, a download card
 */
export type FileView = 'media' | 'inline' | 'pdf' | 'download';

export function fileView(contentType: string): FileView {
  const t = contentType.split(';')[0].trim().toLowerCase();
  if (t === 'application/pdf') return 'pdf';
  if (t === 'image/svg+xml' || t === 'text/html' || t === 'text/markdown') return 'inline';
  if (t.startsWith('image/') || t.startsWith('audio/') || t.startsWith('video/')) return 'media';
  if (t.startsWith('text/') || t === 'application/json' || t === 'application/xml') return 'inline';
  return 'download';
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

const embed = (v: unknown) => JSON.stringify(v).replace(/</g, '\\u003c');

/**
 * Point/region bridge for raster images (runs in the sandboxed frame, talks to the viewer by postMessage only):
 * a click posts a point, a drag a region (fractions of the image), and the viewer sends back the pins to draw
 * (`ag:pins`: numbered open threads, the pending pick, the active one). Everything it receives is clamped numbers.
 */
function regionBridge(appOrigin: string, file: string): string {
  return `(function(){
var O=${embed(appOrigin)},F=${embed(file)},w=document.getElementById('w'),img=w.querySelector('img'),o=document.getElementById('o'),s=null,tmp=null,wait=0;
function ready(){try{parent.postMessage({type:'ag:media-ready',file:F},O)}catch(e){}}
if(img.complete)ready();else img.addEventListener('load',ready);
function c(v){v=+v;return isFinite(v)?Math.min(1,Math.max(0,v)):0}
function at(e){var r=img.getBoundingClientRect();return{x:c((e.clientX-r.left)/r.width),y:c((e.clientY-r.top)/r.height)}}
function box(r,cls,label){var d=document.createElement('div');d.className=cls+((+r.w||+r.h)?' r':' p');
  d.style.left=c(r.x)*100+'%';d.style.top=c(r.y)*100+'%';d.style.width=c(r.w)*100+'%';d.style.height=c(r.h)*100+'%';
  if(label){var b=document.createElement('span');b.textContent=label;d.appendChild(b)}o.appendChild(d);return d}
w.addEventListener('pointerdown',function(e){if(e.button!==0)return;e.preventDefault();s=at(e);w.setPointerCapture(e.pointerId);tmp=box({x:s.x,y:s.y,w:0,h:0},'pend','')});
w.addEventListener('pointermove',function(e){if(!s||!tmp)return;var p=at(e);
  tmp.className='pend r';tmp.style.left=Math.min(s.x,p.x)*100+'%';tmp.style.top=Math.min(s.y,p.y)*100+'%';tmp.style.width=Math.abs(p.x-s.x)*100+'%';tmp.style.height=Math.abs(p.y-s.y)*100+'%'});
function drop(){if(tmp&&tmp.parentNode)tmp.parentNode.removeChild(tmp);tmp=null}
w.addEventListener('pointercancel',function(){s=null;drop()});
w.addEventListener('pointerup',function(e){if(!s)return;var p=at(e),x=Math.min(s.x,p.x),y=Math.min(s.y,p.y),ww=Math.abs(p.x-s.x),hh=Math.abs(p.y-s.y);s=null;
  if(ww<0.01&&hh<0.01){x=p.x;y=p.y;ww=0;hh=0}
  // The viewer answers with ag:pins (which redraws everything); without an answer (no comments panel) the mark goes away.
  clearTimeout(wait);wait=setTimeout(drop,1500);
  try{parent.postMessage({type:'ag:region',file:F,x:x,y:y,w:ww,h:hh},O)}catch(x){}});
window.addEventListener('message',function(e){
  if(e.source!==parent||!e.data||e.data.type!=='ag:pins'||(e.data.file&&e.data.file!==F))return;
  clearTimeout(wait);o.textContent='';tmp=null;var list=Array.isArray(e.data.pins)?e.data.pins.slice(0,500):[];
  for(var i=0;i<list.length;i++){var q=list[i]||{};var d=box(q,'pin'+(q.active?' on':''),String(Math.max(0,Math.floor(+q.n)||0)));if(q.active)d.scrollIntoView({block:'center',behavior:'smooth'})}
  if(e.data.pending)box(e.data.pending,'pend','');
});
})();`;
}

/** The page shown for a media file: the file itself (relative URL, same content token), centered, nothing else. */
export function mediaPage(path: string, contentType: string, title: string, appOrigin?: string): string {
  const src = `./${path.split('/').map(encodeURIComponent).join('/')}`;
  const t = contentType.toLowerCase();
  if (appOrigin && t.startsWith('image/') && !t.startsWith('image/svg')) {
    return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(title)}</title>`
      + '<style>html,body{margin:0;min-height:100%}body{display:grid;place-items:center;min-height:100vh;background:#18181b}'
      + '#w{position:relative;line-height:0;cursor:crosshair;touch-action:none;user-select:none}'
      + 'img{max-width:100vw;max-height:100vh;display:block;-webkit-user-drag:none}#o{position:absolute;inset:0;pointer-events:none}'
      + '#o>div{position:absolute;box-sizing:border-box}#o .r{border:2px solid #f59e0b;background:rgba(245,158,11,.15)}'
      + '#o .p{width:0!important;height:0!important}#o .p::after{content:"";position:absolute;left:-7px;top:-7px;width:14px;height:14px;border-radius:50%;background:#f59e0b;border:2px solid #fff;box-sizing:border-box}'
      + '#o span{position:absolute;left:-2px;top:-22px;font:600 11px/16px system-ui,sans-serif;color:#18181b;background:#fbbf24;border-radius:8px;padding:0 5px}'
      + '#o .p span{left:9px;top:-8px}#o .on.r{border-color:#6366f1;background:rgba(99,102,241,.2)}#o .on span,#o .on.p::after{background:#818cf8}'
      + '#o .pend.r{border-style:dashed;border-color:#fff}#o .pend.p::after{background:#fff;border-color:#f59e0b}</style></head>'
      + `<body><div id="w"><img src="${esc(src)}" alt="${esc(title)}" draggable="false"><div id="o"></div></div>`
      + `<script>${regionBridge(appOrigin, path)}</script></body></html>`;
  }
  const el = t.startsWith('image/')
    ? `<img src="${esc(src)}" alt="${esc(title)}">`
    : t.startsWith('audio/')
      ? `<audio controls preload="metadata" src="${esc(src)}"></audio>`
      : `<video controls preload="metadata" src="${esc(src)}"></video>`;
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(title)}</title>`
    + '<style>html,body{margin:0;height:100%}body{display:grid;place-items:center;background:#18181b}'
    + 'img,video{max-width:100%;max-height:100vh;object-fit:contain}audio{width:min(40rem,92vw)}</style></head>'
    + `<body>${el}</body></html>`;
}
