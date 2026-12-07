const {test} = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {join} = require('node:path');
const vm = require('node:vm');

const html = readFileSync(join(__dirname,'..','index.html'), 'utf8');
const source = html.match(/<script>([\s\S]*?)<\/script>/)[1];
const product = {id:'live',n:'Produk uji',p:100000,g:'pria',c:'rtw',s:'tee',nw:true};
const media = 'https://example.invalid/storage/v1/object/public/media/photo.webp';
const deferred = () => {
  let resolve;
  const promise = new Promise(r => { resolve = r; });
  return {promise,resolve};
};

// DOM dan Supabase lokal: pengujian tidak mengakses jaringan atau data pembeli.
function boot({sdk=true,configured=true,missingConfig=false,clientError=false,stored={},reducedMotion=true,request}={}) {
  const timers=[],calls=[],storage=new Map(Object.entries(stored)),elements=new Map();
  class Element {
    constructor(id='') {
      this.id=id;this.dataset={};this.style={};this.children=[];this.events={};
      this.hidden=['shop','pdp','kr','admin','checkout','legal'].includes(id);
      this.innerHTML='';this.textContent='';
      const classes=new Set();
      this.classList={add:(...v)=>v.forEach(x=>classes.add(x)),remove:(...v)=>v.forEach(x=>classes.delete(x)),contains:x=>classes.has(x),toggle:(x,on)=>on?classes.add(x):classes.delete(x)};
    }
    addEventListener(type,fn) {(this.events[type]??=[]).push(fn);}
    async emit(type,target=this) {
      for(const fn of this.events[type]||[])await fn({target,preventDefault(){}});
    }
    setAttribute() {}
    querySelector(selector) {return selector==='video'?this.children.find(x=>x.tagName==='VIDEO')||null:null;}
    querySelectorAll() {return [];}
    closest() {return this;}
    contains() {return false;}
    append(child) {this.children.push(child);}
    prepend(child) {this.children.unshift(child);}
    remove() {}
    focus() {}
  }
  const document=new Element();
  document.body=new Element();
  document.querySelector=selector=>elements.get(selector)||null;
  document.createElement=tag=>Object.assign(new Element(),{tagName:tag.toUpperCase()});
  document.querySelectorAll=()=>[];
  for(const id of ['burger','navpanel','scrim','drawer','cartBtn','npclose','dclose','dgo','cn','dsum','ditems','home','shop','pdp','kr','admin','checkout','legal','film','hM','hW','cookie','cookieOk'])elements.set('#'+id,new Element(id));
  const backend={
    from(table) {
      const query={table,action:'select'};
      const builder={then(resolve,reject) {
        return Promise.resolve().then(()=>{
          calls.push({...query});
          if(request)return request({...query});
          return {data:table==='products'?[product]:table==='site'?null:[],error:null};
        }).then(resolve,reject);
      }};
      for(const method of ['select','order','eq','maybeSingle','delete','not','insert','upsert','update'])builder[method]=(...args)=>{
        if(['delete','insert','upsert','update'].includes(method)){query.action=method;query.value=args[0];}
        return builder;
      };
      return builder;
    },
    auth:{getSession:()=>new Promise(()=>{}),onAuthStateChange(){}},
    storage:{from:()=>({remove:paths=>{calls.push({action:'removeMedia',paths:Array.from(paths)});return Promise.resolve({error:null});}})}
  };
  const context={document,location:{hash:'#/'},matchMedia:()=>({matches:reducedMotion,addEventListener(){}}),
    IntersectionObserver:class {observe(){} unobserve(){} disconnect(){}},
    localStorage:{getItem:k=>storage.get(k)??null,setItem:(k,v)=>storage.set(k,v),removeItem:k=>storage.delete(k)},
    FormData:class extends Map {constructor(form){super(form.entries);}},
    setTimeout:(fn,ms)=>{timers.push({fn,ms});return timers.length;},addEventListener(){},scrollTo(){},
    console:{error(){}},X_CONFIG:configured?{SUPABASE_URL:'https://example.invalid',SUPABASE_ANON_KEY:'test-placeholder'}:{}
  };
  context.window=context;
  if(missingConfig)delete context.X_CONFIG;
  if(sdk)context.supabase={createClient:()=>{if(clientError)throw new Error('Invalid configuration');return backend;}};
  const marker=source.lastIndexOf('\n});');
  vm.runInNewContext(source.slice(0,marker)+'\nglobalThis.evaluate = expression => eval(expression);'+source.slice(marker),context,{timeout:1000});
  document.events.DOMContentLoaded[0]();
  return {evaluate:context.evaluate,storage,calls,timers,elements,context,Element};
}

test('inline JavaScript compiles',()=>{new vm.Script(source);});

for(const options of [{sdk:false},{clientError:true}]) {
  test(`backend unavailable preserves saved cart (${JSON.stringify(options)})`,()=>{
    const cart=[{id:'live',z:'M',q:1}];
    const app=boot({...options,stored:{x_cart:JSON.stringify(cart)}});
    assert.deepEqual(JSON.parse(app.storage.get('x_cart')),cart);
    assert.equal(app.evaluate('LOADERR'),true);
    assert.equal(app.evaluate('ITEMS.length'),0);
  });
}

test('refresh on checkout removes products no longer available',()=>{
  const app=boot();
  app.evaluate(`LOADED=true;ITEMS=[${JSON.stringify(product)}];cart=[{id:'live',z:'M',q:1},{id:'deleted',z:'M',q:1}];`);
  app.elements.get('#checkout').hidden=false;
  app.evaluate('refresh()');
  assert.equal(app.evaluate('cart.length'),1);
  assert.equal(JSON.parse(app.storage.get('x_cart')).length,1);
});

test('network failure during refresh preserves unknown cart entries',async()=>{
  const app=boot({request:()=>{throw new Error('offline');}});
  app.evaluate(`LOADED=true;ITEMS=[${JSON.stringify(product)}];cart=[{id:'deleted',z:'M',q:1}];`);
  await app.evaluate('loadAll()');
  assert.equal(app.evaluate('LOADERR'),true);
  assert.equal(app.evaluate('cart.length'),1);
});

test('older data request cannot overwrite newer orders',async()=>{
  const first=deferred(),second=deferred();
  let orderReads=0;
  const app=boot({request:({table})=>{
    if(table==='orders')return (++orderReads===1?first:second).promise;
    return {data:table==='products'?[product]:table==='site'?null:[],error:null};
  }});
  app.evaluate('CAN=true');
  const older=app.evaluate('loadAll()');
  while(orderReads<1)await new Promise(r=>setImmediate(r));
  const newer=app.evaluate('loadAll()');
  while(orderReads<2)await new Promise(r=>setImmediate(r));
  second.resolve({data:[{no:'newer'}],error:null});await newer;
  first.resolve({data:[{no:'older'}],error:null});await older;
  assert.equal(app.evaluate('ORDERS[0].no'),'newer');
});

test('data refresh cancels a pending render with an outdated product snapshot',()=>{
  const app=boot({reducedMotion:false});
  app.context.location.hash='#/p/live';
  app.evaluate('route()');
  app.evaluate(`ITEMS=[${JSON.stringify(product)}];route(true)`);
  for(const timer of app.timers.filter(t=>t.ms===180))timer.fn();
  assert.match(app.elements.get('#pdp').innerHTML,/Produk uji/);
  assert.doesNotMatch(app.elements.get('#pdp').innerHTML,/Produk tidak ditemukan/);
});

test('refresh during navigation to checkout renders the checkout form',()=>{
  const app=boot({reducedMotion:false});
  app.context.location.hash='#/checkout';
  app.evaluate('route()');
  app.evaluate(`LOADED=true;ITEMS=[${JSON.stringify(product)}];cart=[{id:'live',z:'M',q:1}];refresh()`);
  for(const timer of app.timers.filter(t=>t.ms===180))timer.fn();
  assert.equal(app.elements.get('#checkout').hidden,false);
  assert.match(app.elements.get('#checkout').innerHTML,/<form id="f1"/);
});

test('failed archive load shows an error instead of demo products',async()=>{
  const app=boot({request:({table})=>({data:table==='products'?[product]:null,error:table==='archive'?new Error('offline'):null})});
  await app.evaluate('loadAll();');
  app.evaluate("renderKr('pria')");
  assert.match(app.elements.get('#kr').innerHTML,/Gagal memuat arsip/);
  assert.doesNotMatch(app.elements.get('#kr').innerHTML,/Habis terjual/);
});

test('unconfigured storefront clearly labels demo catalogue and archive',()=>{
  const app=boot({configured:false});
  app.evaluate("renderShop();renderKr('pria')");
  assert.match(app.elements.get('#shop').innerHTML,/katalog contoh/);
  assert.match(app.elements.get('#kr').innerHTML,/arsip contoh/);
});

test('signing out clears previously loaded admin orders',async()=>{
  const app=boot();
  app.evaluate("ORDERS=[{no:'previous-session'}];CAN=false");
  await app.evaluate('loadAll()');
  assert.equal(app.evaluate('ORDERS.length'),0);
  assert.equal(app.calls.some(x=>x.table==='orders'),false);
});

for(const action of ['del','delall'])for(const succeeds of [false,true]) {
  test(`${action}: media cleanup follows a successful database deletion (${succeeds})`,async()=>{
    const app=boot({request:({table,action})=>({data:table==='products'?[product]:table==='site'?null:[],error:action==='delete'&&!succeeds?new Error('delete refused'):null})});
    app.evaluate(`CAN=true;LOADED=true;ALL=[${JSON.stringify({...product,img:media})}];CD='live'`);
    const target=new app.Element();target.dataset={a:action,id:'live',k:'products'};
    await app.elements.get('#admin').emit('click',target);
    const deleted=app.calls.findIndex(x=>x.action==='delete');
    const cleaned=app.calls.findIndex(x=>x.action==='removeMedia');
    assert.ok(deleted>=0);
    if(succeeds)assert.ok(cleaned>deleted);
    else assert.equal(cleaned,-1);
  });
}

test('checkout draft is saved while typing and survives a reload',async()=>{
  const app=boot();
  const form=new app.Element('f1');
  form.entries=[['email','customer@example.invalid'],['ln','Pembeli uji'],['country','Indonesia'],['prov','Bali']];
  const input=new app.Element();input.form=form;input.name='email';input.value='customer@example.invalid';
  await app.elements.get('#checkout').emit('input',input);
  const draft=app.storage.get('x_co');
  assert.ok(draft);
  const reloaded=boot({stored:{x_co:draft}});
  assert.equal(reloaded.evaluate('info.email'),'customer@example.invalid');
  assert.equal(reloaded.evaluate('info.news'),false);
});

test('country change updates address controls and clears previous region',async()=>{
  const app=boot();
  app.evaluate(`LOADED=true;cart=[{id:'live',z:'M',q:1}];info={country:'Indonesia',prov:'Bali'}`);
  const form=new app.Element('f1');
  const region={value:'Bali'};
  Object.defineProperty(form,'entries',{get:()=>[['country','Singapura'],['prov',region.value]]});
  form.querySelector=()=>region;
  app.elements.set('#f1',form);
  const input=new app.Element();input.form=form;input.name='country';input.value='Singapura';
  await app.elements.get('#checkout').emit('change',input);
  assert.equal(app.evaluate('info.country'),'Singapura');
  assert.equal(app.evaluate('info.prov'),'');
  const view=app.elements.get('#checkout').innerHTML;
  assert.match(view,/<input name="prov"/);
  assert.match(view,/pattern="\[0-9\]\{6\}"/);
  assert.equal(JSON.parse(app.storage.get('x_co')).info.prov,'');
});

test('payment selection is retained when the page reloads',async()=>{
  const app=boot();
  const input=new app.Element();input.name='pay';input.value='QRIS';
  await app.elements.get('#checkout').emit('change',input);
  assert.equal(JSON.parse(app.storage.get('x_co')).info.pay,'QRIS');
});

for(const succeeds of [true,false])test(`checkout handles a saved or rejected order (${succeeds})`,async()=>{
  const app=boot({request:({table,action})=>({data:table==='products'?[product]:table==='site'?null:[],error:table==='orders'&&action==='insert'&&!succeeds?new Error('insert refused'):null})});
  app.evaluate(`LOADED=true;ITEMS=[${JSON.stringify(product)}];cart=[{id:'live',z:'M',q:2}]`);
  const checkout=app.elements.get('#checkout');checkout.hidden=false;
  const contact=new app.Element('f1');
  contact.entries=[['email','customer@example.invalid'],['ln','Pembeli uji'],['country','Indonesia'],['address','Alamat uji'],['city','Kota uji'],['prov','Bali'],['zip','12345'],['phone','0000000000']];
  await checkout.emit('submit',contact);
  assert.equal(app.evaluate('step'),2);
  const shipping=new app.Element('f2');shipping.entries=[['ship','60000']];
  await checkout.emit('submit',shipping);
  assert.equal(app.evaluate('step'),3);
  const payment=new app.Element('f3');payment.entries=[['pay','QRIS']];
  await checkout.emit('submit',payment);
  const insert=app.calls.find(x=>x.table==='orders'&&x.action==='insert');
  assert.equal(insert.value.total,260000);
  assert.equal(insert.value.info.pay,'QRIS');
  if(succeeds){
    assert.equal(app.evaluate('step'),4);
    assert.equal(app.evaluate('cart.length'),0);
    assert.equal(app.evaluate('Object.keys(info).length'),0);
    assert.match(checkout.innerHTML,/Pesanan diterima/);
    assert.equal(app.storage.has('x_co'),false);
  }else{
    assert.equal(app.evaluate('step'),3);
    assert.equal(app.evaluate('cart.length'),1);
    assert.equal(app.evaluate('info.email'),'customer@example.invalid');
    assert.match(checkout.innerHTML,/Pesanan gagal disimpan/);
  }
});

test('order confirmation does not claim an email was sent',()=>{
  const app=boot();
  app.evaluate("step=4;orderNo='TEST-ORDER'");
  assert.doesNotMatch(app.evaluate('leftHTML()'),/Konfirmasi dikirim/);
});

async function waitFor(predicate){
  for(let i=0;i<30;i++){
    if(predicate())return;
    await new Promise(r=>setImmediate(r));
  }
  assert.fail('Expected asynchronous operation did not start');
}

function checkoutAtPayment(app){
  app.evaluate(`LOADED=true;ITEMS=[${JSON.stringify(product)}];cart=[{id:'live',z:'M',q:1}];step=3;info={email:'customer@example.invalid',ln:'Pembeli uji'};let randomCounter=0;Math.random=()=>++randomCounter/10`);
  app.elements.get('#checkout').hidden=false;
  const form=new app.Element('f3');form.entries=[['pay','QRIS']];
  return form;
}

for(const options of [{missingConfig:true},{configured:false}])test(`missing backend configuration preserves real cart (${JSON.stringify(options)})`,()=>{
  const cart=[{id:'live',z:'M',q:1}];
  const app=boot({...options,stored:{x_cart:JSON.stringify(cart)}});
  assert.deepEqual(JSON.parse(app.storage.get('x_cart')),cart);
  if(options.missingConfig){assert.equal(app.evaluate('LOADERR'),true);assert.equal(app.evaluate('ITEMS.length'),0);}
});

test('checkout rerender cannot submit a second order while the first is pending',async()=>{
  const inserts=[];
  const app=boot({request:query=>{
    if(query.table==='orders'&&query.action==='insert'){const gate=deferred();inserts.push(gate);return gate.promise;}
    return {data:query.table==='products'?[product]:query.table==='site'?null:[],error:null};
  }});
  const form=checkoutAtPayment(app),checkout=app.elements.get('#checkout');
  const first=checkout.emit('submit',form);await waitFor(()=>inserts.length===1);
  app.evaluate('renderCo()');
  const pendingView=checkout.innerHTML;
  const second=checkout.emit('submit',form);
  for(let i=0;i<5;i++)await new Promise(r=>setImmediate(r));
  for(const gate of inserts)gate.resolve({error:null});
  await Promise.all([first,second]);
  assert.equal(inserts.length,1);
  assert.match(pendingView,/<button class="cbtn" disabled>Memproses…<\/button>/);
});

test('an order uses submitted quantities and preserves items added during verification',async()=>{
  const verification=deferred();let verifying=false;
  const app=boot({request:query=>{
    if(query.table==='products'){verifying=true;return verification.promise;}
    return {data:null,error:null};
  }});
  const form=checkoutAtPayment(app);
  const pending=app.elements.get('#checkout').emit('submit',form);
  await waitFor(()=>verifying);
  app.evaluate('cart[0].q+=2');
  verification.resolve({data:[product],error:null});await pending;
  const insert=app.calls.find(x=>x.table==='orders'&&x.action==='insert');
  assert.equal(insert.value.items[0].q,1);
  assert.equal(insert.value.total,125000);
  assert.equal(app.evaluate('cart[0].q'),2);
});

test('failed verification releases the submission lock for a retry',async()=>{
  let reads=0;
  const app=boot({request:query=>({data:query.table==='products'?[product]:null,error:query.table==='products'&&++reads===1?new Error('offline'):null})});
  const form=checkoutAtPayment(app),checkout=app.elements.get('#checkout');
  await checkout.emit('submit',form);
  assert.match(checkout.innerHTML,/Tidak bisa memverifikasi/);
  await checkout.emit('submit',form);
  assert.equal(app.calls.filter(x=>x.table==='orders'&&x.action==='insert').length,1);
  assert.equal(app.evaluate('step'),4);
});

test('changed server price is shown for review and the next submission succeeds',async()=>{
  const updated={...product,p:120000};
  const app=boot({request:query=>({data:query.table==='products'?[updated]:query.table==='site'?null:[],error:null})});
  const form=checkoutAtPayment(app),checkout=app.elements.get('#checkout');
  await checkout.emit('submit',form);
  assert.equal(app.calls.filter(x=>x.table==='orders'&&x.action==='insert').length,0);
  assert.equal(app.evaluate("PM('live').p"),120000);
  assert.match(checkout.innerHTML,/Keranjang berubah/);
  await checkout.emit('submit',form);
  const insert=app.calls.find(x=>x.table==='orders'&&x.action==='insert');
  assert.equal(insert.value.total,145000);
  assert.equal(app.evaluate('step'),4);
});

for(const succeeds of [true,false])test(`saving product A preserves a newer edit of B (${succeeds})`,async()=>{
  const gate=deferred();let saving=false;
  const rows=[{...product,id:'A',n:'Produk A',img:media.replace('photo','A')},{...product,id:'B',n:'Produk B',img:media.replace('photo','B')}];
  const app=boot({request:query=>{
    if(query.action==='upsert'){saving=true;return gate.promise;}
    return {data:query.table==='products'?rows:query.table==='site'?null:[],error:null};
  }});
  app.evaluate(`CAN=true;LOADED=true;ALL=${JSON.stringify(rows)};ED={kind:'p',id:'A',data:ALL[0]};PH=[ALL[0].img];PHDEL=['https://example.invalid/media/old-A.webp']`);
  const form=new app.Element('af');form.entries=[['n','Produk A'],['p','100000'],['s','tee'],['g','pria'],['c','rtw'],['z','M'],['x','']];
  const admin=app.elements.get('#admin'),pending=admin.emit('submit',form);
  await waitFor(()=>saving);
  for(const dataset of [{tab:'produk'},{a:'edit',id:'B'},{a:'phdel',k:'0'}]){
    const button=new app.Element();button.dataset=dataset;await admin.emit('click',button);
  }
  const formB=new app.Element('af');app.elements.set('#af',formB);
  const currentView=admin.innerHTML;
  gate.resolve({error:succeeds?null:new Error('save refused')});await pending;
  assert.equal(app.evaluate('ED.id'),'B');
  assert.equal(app.evaluate('ED.data.n'),'Produk B');
  assert.equal(app.evaluate('PHDEL[0]'),rows[1].img);
  assert.equal(admin.innerHTML,currentView);
  assert.match(formB.children[0].textContent,succeeds?/Tersimpan: Produk A/:/Gagal menyimpan Produk A/);
  const deleted=app.calls.filter(x=>x.action==='removeMedia').flatMap(x=>x.paths);
  assert.deepEqual(deleted,succeeds?['old-A.webp']:[]);
});
