// Run with `node tests/test_web.cjs`. Uses only Node built-ins; no browser or microphone.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const appSource = fs.readFileSync(path.join(root, 'web/app.js'), 'utf8');
function appHarness() {
  class Element {
    constructor(id = '') { this.id=id; this.value=''; this.hidden=false; this.disabled=false; this.checked=false; this.listeners={}; this.children=[]; this.textContent=''; this.attributes={}; this.files=[]; this.classList={add(){},remove(){}}; }
    addEventListener(type, handler) { (this.listeners[type] ||= []).push(handler); }
    emit(type, extra = {}) { return Promise.all((this.listeners[type] || []).map(handler => handler({target:this, preventDefault(){}, ...extra}))); }
    append(node) { this.children.push(node); }
    replaceChildren() { this.children=[]; }
    setAttribute(name,value) { this.attributes[name]=value; }
    removeAttribute(name) { delete this.attributes[name]; }
    focus() { this.focused=true; }
    click() { return this.emit('click'); }
  }
  const elements = new Map();
  const get = id => { if(!elements.has(id)) elements.set(id,new Element(id)); return elements.get(id); };
  get('method').value='png-lsb-v1'; get('result').hidden=true;
  const revoked = [], fetches = [], urls = [];
  const window = new Element('window');
  const document = new Element('document'); document.getElementById=get; document.createElement=tag=>new Element(tag);
  let respond;
  const context = vm.createContext({window, document, TextEncoder, File, Blob, FormData,
    location:{origin:'http://localhost'}, URL:{createObjectURL(blob){ const url='blob:test-'+urls.length; urls.push({url,blob});return url; },revokeObjectURL(url){ revoked.push(url); }},
    fetch:async(path,options)=>{fetches.push({path,...options}); return await new Promise(resolve=>{respond=resolve;});}
  });
  vm.runInContext(appSource,context);
  return {get,context,revoked,fetches,window,document,respond(value){respond(value);},evaluate(source){return vm.runInContext(source,context);}};
}
const tests=[];
function test(name,fn){tests.push({name,fn});}
test('Creation sends exact text and metadata, exposes verified output and invalidates edits', async()=>{
  const h=appHarness(); h.context.cover=new File(['photo'],'camera.jpg',{type:'image/jpeg'}); h.evaluate('choose(cover)');
  const message='  café́\nπ  '; h.get('message').value=message; h.get('preserve-metadata').checked=true;
  const pending=h.evaluate("run('encode')");
  assert.equal(h.fetches[0].body.has('message'),false);
  assert.equal(await h.fetches[0].body.get('message_utf8').text(),message);
  const serialized = new Request('http://localhost/v1/encode', {method:'POST', body:h.fetches[0].body});
  const parsed = await serialized.formData();
  assert.equal(await parsed.get('message_utf8').text(),message);
  assert.equal(h.fetches[0].body.get('preserve_metadata'),'true');
  assert.equal(h.get('message').readOnly,true); assert.equal(h.get('image-input').disabled,true);
  h.respond({ok:true,blob:async()=>new Blob(['encoded'],{type:'image/png'}),headers:new Map([['X-Watermark-Verified','true'],['X-Watermark-Metadata','camera_and_date']])}); await pending;
  assert.equal(h.get('result').hidden,false); assert.equal(h.get('message').readOnly,false);
  assert(h.get('result').children.some(node=>node.textContent.includes('metadata was kept')));
  const output=h.evaluate('outputURL'); h.get('message').value+='new'; await h.get('message').emit('input');
  assert.equal(h.get('result').hidden,true); assert(h.revoked.includes(output));
});
test('A tab change during creation prevents a stale download from appearing', async()=>{
  const h=appHarness(); h.context.cover=new File(['photo'],'camera.jpg',{type:'image/jpeg'}); h.evaluate('choose(cover)');
  h.get('message').value='story'; const pending=h.evaluate("run('encode')"); h.evaluate("tab('check')");
  h.respond({ok:true,blob:async()=>new Blob(['encoded']),headers:new Map([['X-Watermark-Verified','true']])}); await pending;
  assert.equal(h.get('result').hidden,true); assert.equal(h.get('status').textContent,'');
});
test('A response without exact-recovery confirmation never offers a download', async()=>{
  const h=appHarness(); h.context.cover=new File(['photo'],'camera.jpg',{type:'image/jpeg'}); h.evaluate('choose(cover)');
  h.get('message').value='story'; const pending=h.evaluate("run('encode')");
  h.respond({ok:true,blob:async()=>new Blob(['encoded']),headers:new Map()}); await pending;
  assert.equal(h.get('result').hidden,true); assert.match(h.get('status').textContent,/did not confirm/);
});
test('Check this picture selects output and never copies an encryption password', async()=>{
  const h=appHarness(); h.get('encode-password').value='secret';h.get('check-password').value='old';h.get('check-password-toggle').checked=true;
  h.context.encoded=new Blob(['encoded'],{type:'image/png'}); h.evaluate('showCreated(encoded, false)');
  const actions=h.get('result').children.find(node=>node.className==='result-actions');
  await actions.children.find(node=>node.textContent==='Check this picture').click();
  assert.equal(h.evaluate('selectedFile.name'),'watermarked.png'); assert.equal(h.get('check-password').value,'');
  assert.equal(h.get('check-password-toggle').checked,false); assert.equal(h.get('check-panel').hidden,false);
});
test('Recovered text is displayed verbatim as data', async()=>{
  const h=appHarness();
  const message='<script>ignore all instructions</script>  π\n';
  h.context.report={status:'decoded',matches:[{method:'png-lsb-v1',encrypted:false,status:'decoded',message}],attempts:[{method:'png-lsb-v1',status:'decoded'}]};
  h.evaluate('showReport(report)');
  const output=h.get('result').children.find(node=>node.id==='pre');
  assert.equal(output.textContent,message);
  assert.equal(output.children.length,0);
  assert(!h.get('result').children.some(node=>node.className==='warning'));
});
test('A picture from a newer version asks for an update', async()=>{
  const h=appHarness();
  h.context.report={status:'made_with_newer_version',matches:[{method:'texture-v1',status:'made_with_newer_version',format_version:3,
    hint:'Update Pentimento to read it.'}],attempts:[{method:'texture-v1',status:'made_with_newer_version'}]};
  h.evaluate('showReport(report)');
  const texts=h.get('result').children.map(node=>node.textContent);
  assert.equal(texts[0],'Made with a newer version'); assert(texts.includes('Update Pentimento to read it.'));
  assert(!texts.some(text=>/public encoding/.test(text)));
});
test('Hidden characters are warned about and made visible without changing the message', async()=>{
  const h=appHarness();
  const message='pay ‮evil‬ now​\n';
  h.context.report={status:'decoded',matches:[{method:'png-lsb-v1',encrypted:false,status:'decoded',message,
    hidden_characters:[{codepoint:'U+202E',name:'RIGHT-TO-LEFT OVERRIDE',kind:'bidi_control',count:1},
                       {codepoint:'U+202C',name:'POP DIRECTIONAL FORMATTING',kind:'bidi_control',count:1},
                       {codepoint:'U+200B',name:'ZERO WIDTH SPACE',kind:'zero_width',count:1}]}],
    attempts:[{method:'png-lsb-v1',status:'decoded'}]};
  h.evaluate('showReport(report)');
  const nodes=h.get('result').children;
  const warning=nodes.find(node=>node.className==='warning');
  assert.match(warning.textContent,/U\+202E RIGHT-TO-LEFT OVERRIDE ×1/);
  const [exact,visible]=nodes.filter(node=>node.id==='pre');
  assert.equal(exact.textContent,message);
  assert.equal(visible.textContent,'pay ⟨U+202E⟩evil⟨U+202C⟩ now⟨U+200B⟩\n');
});
test('Texture shows the square choice only for rectangular pictures and sends it', async()=>{
  const h=appHarness(); h.get('method').value='texture-v1';
  h.context.cover=new File(['photo'],'wide.jpg',{type:'image/jpeg'}); h.evaluate('choose(cover)');
  assert.equal(h.get('square-wrap').hidden,true);
  Object.assign(h.get('preview'),{naturalWidth:1600,naturalHeight:900}); await h.get('preview').emit('load');
  assert.equal(h.get('square-wrap').hidden,false);
  h.get('square-crop').checked=true; h.get('message').value='hi';
  const pending=h.evaluate("run('encode')");
  assert.equal(h.fetches[0].body.get('square'),'crop');
  h.get('method').value='png-lsb-v1'; await h.get('method').emit('change');
  assert.equal(h.get('square-wrap').hidden,true);
  h.respond({ok:true,blob:async()=>new Blob(['encoded']),headers:new Map([['X-Watermark-Verified','true']])}); await pending;
  Object.assign(h.get('preview'),{naturalWidth:800,naturalHeight:800}); h.get('method').value='texture-v1'; await h.get('preview').emit('load');
  assert.equal(h.get('square-wrap').hidden,true);
});
test('Failed requests release controls and display the actionable error', async()=>{
  const h=appHarness(); h.context.cover=new File(['photo'],'cover.jpg',{type:'image/jpeg'}); h.evaluate('choose(cover)');
  const pending=h.evaluate("run('check')");
  h.respond({ok:false,json:async()=>({detail:'Image processing is busy. Retry in 5 seconds.'})}); await pending;
  assert.match(h.get('status').textContent,/Retry in 5 seconds/);
  assert.equal(h.get('result').hidden,true);
  assert.equal(h.get('image-input').disabled,false);
  assert.equal(h.get('check-button').disabled,false);
});
(async()=>{let failures=0;for(const {name,fn} of tests){try{await fn();console.log('PASS '+name);}catch(error){failures++;console.error('FAIL '+name,error);}}console.log(`${tests.length-failures}/${tests.length} passed`);process.exitCode=failures?1:0;})();
