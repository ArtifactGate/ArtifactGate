/**
 * Selection bridge injected into artifact HTML on the content host. It reports the open page, text selections and the scroll
 * position to the viewer (parent), highlights a quote on request, and prints on request. It runs inside the sandboxed, opaque-origin frame,
 * so it can only talk to the parent through postMessage; everything it sends is treated as untrusted.
 */

// JSON for embedding inside <script>: escape "<" so a value can never close the tag.
const embed = (v: unknown) => JSON.stringify(v).replace(/</g, '\\u003c');

export function annotatorScript(opts: { appOrigin: string; file: string; files: string[]; mark?: string }): string {
  return `(function(){
var O=${embed(opts.appOrigin)},F=${embed(opts.file)},FILES=${embed(opts.files)}.map(function(f){return f.normalize('NFC').toLowerCase()}),MAX=500,CTX=64;
try{parent.postMessage({type:'ag:page',file:F},O)}catch(e){} // which page is open, for the viewer's Pages menu
${opts.mark ? markScript(opts.mark) : ''}function send(q,p,s){try{parent.postMessage({type:'ag:selection',file:F,quote:q||'',prefix:p||'',suffix:s||''},O)}catch(e){}}
function report(){
  var sel=window.getSelection();
  if(!sel||sel.isCollapsed||!sel.rangeCount)return; // a plain click keeps the pending pin; the viewer's x clears it
  var q=sel.toString().replace(/\\s+/g,' ').trim();
  if(!q)return;
  var r=sel.getRangeAt(0),a=r.startContainer,b=r.endContainer;
  var p=a.nodeType===3?a.textContent.slice(Math.max(0,r.startOffset-CTX),r.startOffset):'';
  var s=b.nodeType===3?b.textContent.slice(r.endOffset,r.endOffset+CTX):'';
  send(q.slice(0,MAX),p,s);
}
document.addEventListener('mouseup',function(){setTimeout(report,0)});
document.addEventListener('keyup',function(e){if(e.shiftKey)report()});
var style=document.createElement('style');
style.textContent='::highlight(ag-comment){background:rgba(250,204,21,.45)}';
(document.head||document.documentElement).appendChild(style);
function findRange(q){
  // Visible text across text nodes with whitespace collapsed (same normalization as the quote), mapped back to nodes.
  var w=document.createTreeWalker(document.body,NodeFilter.SHOW_TEXT,{acceptNode:function(n){var p=n.parentNode&&n.parentNode.nodeName;return p==='SCRIPT'||p==='STYLE'?2:1}}),n,text='',map=[],space=true;
  while((n=w.nextNode())){var t=n.textContent;for(var i=0;i<t.length;i++){var ws=/\\s/.test(t[i]);if(ws&&space)continue;text+=ws?' ':t[i];map.push([n,i]);space=ws}}
  var at=text.indexOf(q.replace(/\\s+/g,' ').trim());
  if(at<0)return null;
  var a=map[at],b=map[at+q.replace(/\\s+/g,' ').trim().length-1],r=document.createRange();
  r.setStart(a[0],a[1]);r.setEnd(b[0],b[1]+1);return r;
}
var ticking=false;
window.addEventListener('scroll',function(){ // scroll position only, so the viewer can tuck its toolbar away
  if(ticking)return;ticking=true;
  requestAnimationFrame(function(){ticking=false;try{parent.postMessage({type:'ag:scroll',y:Math.round(window.scrollY)},O)}catch(e){}});
},{passive:true});
window.addEventListener('message',function(e){
  if(e.source===parent&&e.data&&e.data.type==='ag:print'){window.print();return}
  if(e.source!==parent||!e.data||e.data.type!=='ag:highlight'||typeof e.data.quote!=='string')return;
  if(typeof e.data.file==='string'&&e.data.file!==F)return; // quote belongs to another file of this artifact
  var q=e.data.quote.slice(0,MAX),r=findRange(q);
  if(r){
    if(window.CSS&&CSS.highlights&&window.Highlight){CSS.highlights.set('ag-comment',new Highlight(r))}
    var el=r.startContainer.parentElement;if(el)el.scrollIntoView({block:'center',behavior:'smooth'});
  }
});
// A plain click on a relative link to something that isn't a file of this version (e.g. "q4-plan.md", a sibling
// artifact) can't work inside the frame: hand it to the viewer, which resolves it within the project.
document.addEventListener('click',function(e){
  if(e.defaultPrevented||e.button!==0||e.metaKey||e.ctrlKey||e.shiftKey||e.altKey)return;
  var a=e.target&&e.target.closest?e.target.closest('a[href]'):null;
  if(!a||(a.target&&a.target!=='_self')||a.hasAttribute('download'))return; // downloads stay with the browser
  var m=/^\\/t\\/[^/]+\\//.exec(location.pathname),u;
  try{u=new URL(a.href)}catch(x){return}
  if(!m||u.origin!==location.origin||u.pathname.indexOf(m[0])!==0)return;
  // Decode per segment: an encoded slash (%2F) inside a name must not turn into a folder separator.
  var rel,segs;try{segs=u.pathname.slice(m[0].length).split('/').map(decodeURIComponent)}catch(x){return}
  if(segs.some(function(p){return p.indexOf('/')>=0}))return;
  rel=segs.join('/');
  if(!rel||FILES.indexOf(rel.normalize('NFC').toLowerCase())>=0||FILES.indexOf((rel.replace(/\\/?$/,'/')+'index.html').normalize('NFC').toLowerCase())>=0)return; // own file, or own folder (served as its index.html)
  e.preventDefault();
  try{parent.postMessage({type:'ag:open',href:rel.slice(0,512)},O)}catch(x){}
});
})();`;
}

/**
 * Appends the annotator to the very end of an HTML document's bytes. Never searches for </body>: that text can
 * appear inside an artifact's own scripts. Browsers parse trailing content into the body. Bytes are not
 * re-encoded, so the artifact's own charset is preserved.
 */
export function injectAnnotator(html: Uint8Array, opts: { appOrigin: string; file: string; files: string[]; mark?: string }): Uint8Array {
  const tag = new TextEncoder().encode(`<script>${annotatorScript(opts)}</script>`);
  const out = new Uint8Array(html.length + tag.length);
  out.set(html, 0);
  out.set(tag, html.length);
  return out;
}

/**
 * The viewer's watermark inside the page itself (entity setting, signed-in viewers only; see src/web/viewer/watermark.ts):
 * a fixed layer on top of everything, `css` = its whole inline style. It puts itself back when removed, hidden or
 * restyled (MutationObserver + a 1 s check, which also covers a replaced document element), and prints with the page.
 */
export function markScript(css: string): string {
  return `(function(){
var C=${embed(css)},el=document.createElement('div'),root=null;
el.setAttribute('aria-hidden','true');
function fix(){
  var r=document.documentElement;
  if(r&&el.parentNode!==r)r.appendChild(el);
  if(el.getAttribute('style')!==C)el.setAttribute('style',C);
  ['hidden','class','id','inert'].forEach(function(a){if(el.hasAttribute(a))el.removeAttribute(a)});
  if(r&&r!==root){root=r;try{new MutationObserver(fix).observe(r,{childList:true})}catch(e){}}
}
fix();
try{new MutationObserver(fix).observe(el,{attributes:true})}catch(e){}
setInterval(fix,1000);
})();
`;
}
