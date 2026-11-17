/**
 * Selection bridge injected into artifact HTML on the content host. It reports text selections to the
 * viewer (parent) and highlights a quote on request. It runs inside the sandboxed, opaque-origin frame,
 * so it can only talk to the parent through postMessage; everything it sends is treated as untrusted.
 */

// JSON for embedding inside <script>: escape "<" so a value can never close the tag.
const embed = (v: unknown) => JSON.stringify(v).replace(/</g, '\\u003c');

export function annotatorScript(opts: { appOrigin: string; file: string }): string {
  return `(function(){
var O=${embed(opts.appOrigin)},F=${embed(opts.file)},MAX=500,CTX=64;
function send(q,p,s){try{parent.postMessage({type:'ag:selection',file:F,quote:q||'',prefix:p||'',suffix:s||''},O)}catch(e){}}
function report(){
  var sel=window.getSelection();
  if(!sel||sel.isCollapsed||!sel.rangeCount){send('');return}
  var q=sel.toString().replace(/\\s+/g,' ').trim();
  if(!q){send('');return}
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
  var w=document.createTreeWalker(document.body,NodeFilter.SHOW_TEXT),n;
  while((n=w.nextNode())){var i=n.textContent.indexOf(q);if(i>=0){var r=document.createRange();r.setStart(n,i);r.setEnd(n,i+q.length);return r}}
  return null;
}
window.addEventListener('message',function(e){
  if(e.source!==parent||!e.data||e.data.type!=='ag:highlight'||typeof e.data.quote!=='string')return;
  var q=e.data.quote.slice(0,MAX),r=findRange(q);
  if(r){
    if(window.CSS&&CSS.highlights&&window.Highlight){CSS.highlights.set('ag-comment',new Highlight(r))}
    var el=r.startContainer.parentElement;if(el)el.scrollIntoView({block:'center',behavior:'smooth'});
  }else if(window.find){window.getSelection().removeAllRanges();window.find(q)}
});
})();`;
}

/** Adds the annotator before the last </body> (or at the end). Only call for text/html responses. */
export function injectAnnotator(html: string, opts: { appOrigin: string; file: string }): string {
  const tag = `<script>${annotatorScript(opts)}</script>`;
  const i = html.toLowerCase().lastIndexOf('</body>');
  return i === -1 ? html + tag : html.slice(0, i) + tag + html.slice(i);
}
