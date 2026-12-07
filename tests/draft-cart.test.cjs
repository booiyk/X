const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {resolve}=require('node:path');
const Module=require('node:module');

// Gunakan fixture DOM/backend yang sama tanpa mendaftarkan ulang tes storefront.
const fixturePath=resolve(__dirname,'storefront.test.cjs');
const fixtureSource=readFileSync(fixturePath,'utf8');
const fixtureEnd=fixtureSource.indexOf("test('inline JavaScript compiles'");
assert.ok(fixtureEnd>0,'Batas fixture storefront tersedia');
const fixtureModule=new Module(fixturePath,module);
fixtureModule.filename=fixturePath;
fixtureModule.paths=Module._nodeModulePaths(__dirname);
fixtureModule._compile(fixtureSource.slice(0,fixtureEnd)+'\nmodule.exports={boot};',fixturePath);
const {boot}=fixtureModule.exports;

const savedMedia='https://example.invalid/storage/v1/object/public/media/saved.webp';
const initialRevision='11111111-1111-4111-8111-111111111111',nextRevision='22222222-2222-4222-8222-222222222222';
const original={id:'draft-product',n:'Draft fixture',p:100000,g:'pria',c:'rtw',s:'tee',z:['M'],hidden:false,img:savedMedia,revision:initialRevision};
const deferred=()=>{let resolve;const promise=new Promise(done=>{resolve=done});return {promise,resolve}};
async function waitFor(check){
  for(let attempt=0;attempt<100;attempt++){if(check())return;await new Promise(done=>setImmediate(done));}
  throw new Error('Fixture tidak mencapai penghalang yang diharapkan');
}
function draft({request,upload,removeMedia}={}){
  const app=boot({upload,removeMedia,request:q=>{
    if(request){const result=request(q);if(result!==undefined)return result;}
    if(q.rpc==='admin_claim_media_cleanup')return {data:{claimed:q.paths,retained:[]},error:null};
    return {data:q.table==='products'?[original]:[],error:null};
  }});
  app.evaluate(`CAN=true;LOADED=true;ALL=[${JSON.stringify(original)}];ED={kind:'p',id:'draft-product',revision:${JSON.stringify(initialRevision)},data:${JSON.stringify(original)}};PH=[${JSON.stringify(savedMedia)}];PHDEL=[]`);
  return app;
}
async function uploadPhoto(app,name='draft.mp4'){
  const input=Object.assign(new app.Element('pf'),{files:[{name,type:'video/mp4',size:1}]});
  await app.elements.get('#admin').emit('change',input);
  return app.evaluate('PH[PH.length-1]');
}
const click=(app,dataset)=>app.elements.get('#admin').emit('click',Object.assign(new app.Element(),{dataset}));
const removals=app=>app.calls.filter(q=>q.action==='removeMedia').flatMap(q=>q.paths);
const mediaName=value=>decodeURIComponent(new URL(value).pathname.split('/').at(-1));

test('a successful partial catalogue response preserves omitted cart entries',async()=>{
  const cart=[{id:'first-page',z:'M',q:1},{id:'later-page',z:'L',q:2}];
  const app=boot({stored:{x_cart:JSON.stringify(cart)},request:q=>({data:q.table==='products'?[{...original,id:'first-page'}]:q.table==='site'?null:[],error:null})});
  await app.evaluate('loadAll()');
  assert.deepEqual(JSON.parse(app.evaluate('JSON.stringify(cart)')),cart);
  assert.deepEqual(JSON.parse(app.storage.get('x_cart')),cart);
});

test('cancelling a draft cleans only new uploads and preserves its saved photo',async()=>{
  const app=draft(),uploaded=await uploadPhoto(app);
  await click(app,{a:'cancel'});
  assert.equal(app.evaluate('ED'),null);
  assert.equal(app.evaluate('PH.length'),0);
  assert.deepEqual(removals(app),[mediaName(uploaded)]);
  assert.ok(!removals(app).includes('saved.webp'));
});

test('cancelling also cleans a new upload already removed from the draft gallery',async()=>{
  const app=draft(),uploaded=await uploadPhoto(app);
  await click(app,{a:'phdel',k:'1'});
  assert.equal(app.evaluate('PH.length'),1);
  await click(app,{a:'cancel'});
  assert.deepEqual(removals(app),[mediaName(uploaded)]);
});

for(const transition of [{tab:'tampilan'},{a:'new'},{a:'edit',id:'draft-product'}])test('leaving a draft cleans uploads before transition '+JSON.stringify(transition),async()=>{
  const app=draft(),uploaded=await uploadPhoto(app);
  await click(app,transition);
  assert.deepEqual(removals(app),[mediaName(uploaded)]);
  if(transition.tab)assert.equal(app.evaluate('AT'),transition.tab);
  if(transition.a==='new')assert.equal(app.evaluate('!!ED.isNew'),true);
  if(transition.a==='edit')assert.equal(app.evaluate('ED.id'),'draft-product');
});

test('failed cleanup of a discarded draft keeps the file and shows a notice',async()=>{
  const app=draft({request:q=>q.rpc==='admin_claim_media_cleanup'?{data:null,error:new Error('Fixture claim refused')}:undefined});
  await uploadPhoto(app);
  await click(app,{a:'cancel'});
  assert.equal(app.evaluate('ED'),null);
  assert.deepEqual(removals(app),[]);
  assert.match(app.elements.get('#admin').innerHTML,/tetap disimpan/);
});

test('discarding a draft preserves an uploaded file referenced by another product',async()=>{
  let uploaded;
  const app=draft({request:q=>q.table==='products'&&q.action==='select'&&uploaded?{data:[original,{id:'shared',img:uploaded}],error:null}:undefined});
  uploaded=await uploadPhoto(app);
  await click(app,{a:'cancel'});
  assert.equal(app.evaluate('ED'),null);
  assert.deepEqual(removals(app),[]);
});

test('discard during a pending save never claims images before its result is known',async()=>{
  const gate=deferred();let saving=false,stored={...original};
  const app=draft({request:q=>{
    if(q.table==='products'&&q.action==='update'){
      saving=true;
      return gate.promise.then(()=>{stored={...stored,...q.value,revision:nextRevision};return {data:{id:stored.id,revision:nextRevision},error:null}});
    }
    if(q.table==='products'&&q.action==='select')return {data:[stored],error:null};
  }});
  const uploaded=await uploadPhoto(app);
  const form=Object.assign(new app.Element('af'),{entries:[['n',original.n],['p','100000'],['g','pria'],['c','rtw'],['s','tee'],['z','M'],['x',''],['d','']]});
  const pending=app.elements.get('#admin').emit('submit',form);
  await waitFor(()=>saving);
  const discard=click(app,{a:'cancel'});
  await new Promise(done=>setImmediate(done));
  assert.equal(app.calls.filter(q=>q.rpc==='admin_claim_media_cleanup').length,0);
  gate.resolve();
  await Promise.all([pending,discard]);
  assert.deepEqual(JSON.parse(stored.img),[savedMedia,uploaded]);
  assert.deepEqual(removals(app),[]);
});

test('a delayed cleanup cannot replace the editor opened by a later transition',async()=>{
  const gate=deferred();let claiming=false;
  const app=draft({request:q=>{
    if(q.rpc==='admin_claim_media_cleanup'){claiming=true;return gate.promise;}
  }});
  const uploaded=await uploadPhoto(app);
  app.evaluate(`ALL.push({...ALL[0],id:'editor-B',n:'Editor B'},{...ALL[0],id:'editor-C',n:'Editor C'})`);
  const first=click(app,{a:'edit',id:'editor-B'});
  await waitFor(()=>claiming);
  await click(app,{a:'edit',id:'editor-C'});
  assert.equal(app.evaluate('ED.id'),'editor-C');
  gate.resolve({data:{claimed:[mediaName(uploaded)],retained:[]},error:null});
  await first;
  assert.equal(app.evaluate('ED.id'),'editor-C');
  assert.deepEqual(removals(app),[mediaName(uploaded)]);
});
