const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { createHash, randomUUID } = require('node:crypto');
const { createServer } = require('node:http');
const { readFileSync, existsSync, mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');

// Browser nyata, backend fixture localhost, tanpa dependency atau data production.
const root = resolve(__dirname, '..');
const chrome = process.argv[2] || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const products = ['live', 'next'].map((id, index) => ({
  id,
  n: 'Browser fixture ' + id,
  p: 100000 + index * 10000,
  g: 'pria',
  c: 'rtw',
  s: 'tee',
  z: ['M'],
  nw: true,
  hidden: false,
  revision: '11111111-1111-4111-8111-111111111111',
}));
const customer = {
  email: 'customer@example.invalid',
  ln: 'Browser fixture',
  address: 'Fixture address',
  city: 'Fixture city',
  prov: 'Bali',
  zip: '12345',
  phone: '0000000000',
  country: 'Indonesia',
  pay: 'QRIS',
};
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

class CDP {
  constructor(socket) {
    this.socket = socket;
    this.sequence = 0;
    this.pending = new Map();
    this.listeners = [];
    socket.addEventListener('message', ({ data }) => {
      const message = JSON.parse(data);
      if (message.id) {
        const waiter = this.pending.get(message.id);
        if (!waiter) return;
        this.pending.delete(message.id);
        clearTimeout(waiter.timer);
        message.error
          ? waiter.reject(new Error(message.error.message))
          : waiter.resolve(message.result);
      } else for (const listener of this.listeners) listener(message);
    });
    socket.addEventListener('close', () => {
      for (const waiter of this.pending.values()) {
        clearTimeout(waiter.timer);
        waiter.reject(new Error('Chrome connection closed'));
      }
      this.pending.clear();
    });
  }
  static async connect(url) {
    const socket = new WebSocket(url);
    await new Promise((resolve, reject) => {
      socket.addEventListener('open', resolve, { once: true });
      socket.addEventListener('error', () => reject(new Error('Could not connect to Chrome')), {
        once: true,
      });
    });
    return new CDP(socket);
  }
  send(method, params = {}, sessionId) {
    const id = ++this.sequence;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error('CDP timeout: ' + method));
      }, 15000);
      this.pending.set(id, { resolve, reject, timer });
      this.socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    });
  }
}

// Proses anak Chrome bisa masih menulis ke profil sesaat setelah proses utama keluar.
async function removeProfile(path) {
  const deadline = Date.now() + 10000;
  for (;;) {
    try {
      rmSync(path, { recursive: true, force: true });
      return;
    } catch (error) {
      if (!['ENOTEMPTY', 'EBUSY', 'EPERM'].includes(error.code) || Date.now() > deadline)
        throw error;
      await delay(100);
    }
  }
}

async function until(check, label) {
  const deadline = Date.now() + 12000;
  while (Date.now() < deadline) {
    if (await check()) return;
    await delay(30);
  }
  throw new Error('Timeout: ' + label);
}

function fixtureScript() {
  return `window.X_CONFIG={SUPABASE_URL:location.origin,SUPABASE_ANON_KEY:'browser-fixture'};
window.supabase={createClient(){
  const run=query=>fetch('/fixture',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(query)}).then(response=>response.json());
  return {
    from(table){
      const query={table,action:'select'},builder={then(resolve,reject){return run(query).then(resolve,reject)}};
      for(const name of ['select','order','eq','in','range','maybeSingle','insert','upsert','update','delete','not'])builder[name]=(...args)=>{
        if(['insert','upsert','update','delete'].includes(name)){query.action=name;query.value=args[0]}
        if(name==='select'){query.columns=args[0];query.exact=args[1]?.count==='exact';}
        if(name==='order')(query.orders??=[]).push({column:args[0],ascending:args[1]?.ascending??true});
        if(name==='maybeSingle')query.single=true;
        if(name==='eq')query.filters={...query.filters,[args[0]]:args[1]};
        if(name==='in')query.in={column:args[0],values:args[1]};
        if(name==='range')query.range=args;
        return builder;
      };
      return builder;
    },
    rpc(name,args){return run({rpc:name,args})},
    auth:{getSession:async()=>({data:{session:null},error:null}),onAuthStateChange(){return {data:{subscription:{unsubscribe(){}}}}},signOut:async()=>({error:null})},
    storage:{from(){return {
      upload:(name,file)=>run({upload:name,type:file.type}),
      remove:paths=>run({remove:paths}),
      getPublicUrl:name=>({data:{publicUrl:location.origin+'/media/'+encodeURIComponent(name)}})
    }}}
  };
}};
`;
}

function fixtureHTML() {
  const original = readFileSync(join(root, 'index.html'), 'utf8');
  const match = original.match(/<script>([\s\S]*?)<\/script>/);
  assert.ok(match, 'Inline application script exists');
  const marker = match[1].search(/\n[ \t]*\}\);\s*$/);
  assert.ok(marker > 0, 'Application closure exists');
  const script =
    match[1].slice(0, marker) +
    '\nwindow.__app=expression=>eval(expression);' +
    match[1].slice(marker);
  return original
    .replace(/<script\b[^>]*\bsrc=[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(match[0], () => '<script>' + fixtureScript() + script + '</script>');
}

function newState() {
  return {
    products: structuredClone(products),
    archive: [],
    recordWrites: [],
    orders: new Map(),
    orderCalls: [],
    adminOrders: [],
    orderReads: [],
    failOrdersPage: null,
    config: {},
    configWrites: [],
    uploads: [],
    failUploadSuffix: null,
    waitingOrders: [],
    holdOrders: false,
    waitingConfig: [],
    holdFirstConfig: false,
    directConfigWrites: 0,
    cleanupResult: { claimed: [], retained: [] },
    cleanupCalls: [],
    removals: [],
  };
}

async function main() {
  assert.equal(
    typeof WebSocket,
    'function',
    'Use Node.js with native WebSocket (Node 24 recommended)',
  );
  assert.ok(
    existsSync(chrome),
    'Pass the path of an already installed Chrome as the first argument',
  );
  const temporary = mkdtempSync(join(tmpdir(), 'x-browser-concurrency-'));
  const applicationHTML = fixtureHTML();
  let browser,
    child,
    childExited = false,
    state = newState(),
    scenarios = 0;
  const runtimeErrors = [],
    blockedRequests = [];
  const server = createServer(async (req, res) => {
    try {
      if (req.url === '/fixture' && req.method === 'POST') {
        let body = '';
        for await (const chunk of req) body += chunk;
        const query = JSON.parse(body);
        let result = { data: null, error: null };
        if (query.rpc === 'place_order') {
          state.orderCalls.push(query.args);
          const { p_request_id: id, p_order: order } = query.args;
          const prior = state.orders.get(id);
          if (prior && JSON.stringify(prior) !== JSON.stringify(order))
            result = { data: null, error: { code: 'P0001', message: 'request reused' } };
          else {
            state.orders.set(id, order);
            result.data = { no: order.no };
          }
          if (state.holdOrders) await new Promise((resolve) => state.waitingOrders.push(resolve));
        } else if (query.rpc === 'admin_claim_media_cleanup') {
          state.cleanupCalls.push(query.args.p_paths);
          result.data = state.cleanupResult;
        } else if (query.remove) {
          state.removals.push(query.remove);
          result.data = query.remove.map((name) => ({ name }));
        } else if (query.rpc === 'admin_set_site') {
          const { p_key: key, p_value: value } = query.args,
            previous = state.config[key] ?? null;
          if (value === null) delete state.config[key];
          else state.config[key] = value;
          result.data = { previous, data: { ...state.config } };
          state.configWrites.push({ ...state.config });
          if (state.holdFirstConfig && state.configWrites.length === 1)
            await new Promise((resolve) => state.waitingConfig.push(resolve));
        } else if (query.upload) {
          state.uploads.push(query.upload);
          if (state.failUploadSuffix && query.upload.endsWith(state.failUploadSuffix))
            result.error = { message: 'Fixture upload refused' };
        } else if (['products', 'archive'].includes(query.table)) {
          const rows = state[query.table],
            matches = (row) =>
              Object.entries(query.filters || {}).every(([key, value]) => row[key] === value);
          if (query.action === 'update') {
            state.recordWrites.push(query);
            const row = rows.find(matches);
            if (row) {
              Object.assign(row, query.value, { revision: randomUUID() });
              result.data = { id: row.id, revision: row.revision };
            }
          } else if (query.action === 'insert') {
            state.recordWrites.push(query);
            if (rows.some((row) => row.id === query.value.id))
              result.error = { code: '23505', message: 'Fixture ID already exists' };
            else {
              const row = { ...query.value, revision: randomUUID() };
              rows.push(row);
              result.data = { id: row.id, revision: row.revision };
            }
          } else if (query.action === 'select') {
            result.data = rows.filter(
              (row) =>
                matches(row) && (!query.in || query.in.values.includes(row[query.in.column])),
            );
            if (query.exact) result.count = result.data.length;
            if (query.range) result.data = result.data.slice(query.range[0], query.range[1] + 1);
          } else throw new Error('Unexpected fixture record write: ' + query.action);
        } else if (query.table === 'orders' && query.action === 'select') {
          state.orderReads.push(query);
          const start = query.range?.[0] || 0,
            end = Math.min((query.range?.[1] ?? 999) + 1, start + 400);
          if (start === state.failOrdersPage)
            result.error = { message: 'Fixture orders page refused' };
          else {
            const rows = state.adminOrders.slice().sort((a, b) => {
              for (const { column, ascending } of query.orders || []) {
                if (a[column] !== b[column])
                  return (a[column] < b[column] ? -1 : 1) * (ascending ? 1 : -1);
              }
              return 0;
            });
            result.data = rows.slice(start, end);
            if (query.exact) result.count = rows.length;
          }
        } else if (query.table === 'site' && query.action !== 'select') {
          ++state.directConfigWrites;
          result.error = { message: 'Direct config writes refused' };
        } else if (query.table === 'site')
          result.data = query.single
            ? { id: 'config', data: { ...state.config } }
            : [{ id: 'config', data: { ...state.config } }];
        else result.data = [];
        if (query.exact && !result.error) result.count ??= result.data.length;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(result));
        return;
      }
      if (req.url?.split('?')[0] === '/') {
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Content-Security-Policy':
            "default-src 'self' data: blob:; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; media-src 'self' blob:; font-src 'self'; frame-src 'none'; base-uri 'self'",
        });
        res.end(applicationHTML);
        return;
      }
      res.writeHead(204);
      res.end();
    } catch (error) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: error.message } }));
    }
  });
  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    const origin = 'http://127.0.0.1:' + server.address().port;
    child = spawn(
      chrome,
      [
        '--headless=new',
        '--disable-gpu',
        '--disable-background-networking',
        '--disable-sync',
        '--disable-extensions',
        '--disable-component-update',
        '--no-first-run',
        '--no-default-browser-check',
        '--remote-debugging-address=127.0.0.1',
        '--remote-debugging-port=0',
        '--user-data-dir=' + temporary,
        'about:blank',
      ],
      { stdio: 'ignore' },
    );
    child.once('exit', () => {
      childExited = true;
    });
    child.once('error', () => {
      childExited = true;
    });
    const portFile = join(temporary, 'DevToolsActivePort');
    await until(() => {
      if (childExited) throw new Error('Chrome exited before debugging became available');
      return existsSync(portFile);
    }, 'Chrome debugging startup');
    const [port, endpoint] = readFileSync(portFile, 'utf8').trim().split('\n');
    browser = await CDP.connect('ws://127.0.0.1:' + port + endpoint);
    browser.listeners.push((message) => {
      if (message.method === 'Runtime.exceptionThrown')
        runtimeErrors.push(
          message.params.exceptionDetails.exception?.description ||
            message.params.exceptionDetails.text,
        );
      if (message.method === 'Fetch.requestPaused') {
        const url = message.params.request.url;
        const allowed =
          url.startsWith(origin + '/') ||
          url.startsWith('data:') ||
          url.startsWith('blob:') ||
          url === 'about:blank';
        if (!allowed) blockedRequests.push(new URL(url).origin);
        void browser
          .send(
            allowed ? 'Fetch.continueRequest' : 'Fetch.failRequest',
            {
              requestId: message.params.requestId,
              ...(!allowed ? { errorReason: 'BlockedByClient' } : {}),
            },
            message.sessionId,
          )
          .catch(() => {});
      }
    });
    async function page(contextId) {
      const { targetId } = await browser.send('Target.createTarget', {
        url: 'about:blank',
        browserContextId: contextId,
      });
      const { sessionId } = await browser.send('Target.attachToTarget', {
        targetId,
        flatten: true,
      });
      const send = (method, params) => browser.send(method, params, sessionId);
      await send('Runtime.enable');
      await send('Page.enable');
      await send('Fetch.enable', { patterns: [{ urlPattern: '*' }] });
      await send('Emulation.setEmulatedMedia', {
        features: [{ name: 'prefers-reduced-motion', value: 'reduce' }],
      });
      const evaluate = async (expression) => {
        const result = await send('Runtime.evaluate', {
          expression,
          returnByValue: true,
          awaitPromise: true,
        });
        if (result.exceptionDetails)
          throw new Error(
            result.exceptionDetails.exception?.description || result.exceptionDetails.text,
          );
        return result.result.value;
      };
      const app = (expression) => evaluate('window.__app(' + JSON.stringify(expression) + ')');
      await send('Page.navigate', { url: origin + '/' });
      await until(
        () => evaluate('typeof window.__app==="function"&&window.__app("LOADED&&!LOADERR")'),
        'fixture application ready',
      );
      return { evaluate, app, send };
    }
    async function scenario(label, run) {
      state = newState();
      const { browserContextId } = await browser.send('Target.createBrowserContext');
      try {
        await run(browserContextId);
        ++scenarios;
        console.log('PASS ' + label);
      } finally {
        state.holdOrders = false;
        for (const resume of [...state.waitingOrders.splice(0), ...state.waitingConfig.splice(0)])
          resume();
        await browser.send('Target.disposeBrowserContext', { browserContextId });
      }
    }
    async function preparePayment(tab, items) {
      await tab.app(
        `(async()=>{await updateCart(()=>${JSON.stringify(items)});info=${JSON.stringify(customer)};ship=25000;step=3;location.hash='#/checkout';route(true)})()`,
      );
      await until(() => tab.evaluate('!!document.querySelector("#f3")'), 'payment form visible');
    }
    async function submit(tab) {
      await tab.evaluate('document.querySelector("#f3").requestSubmit()');
    }
    async function addProduct(tab, id) {
      await tab.app(`location.hash='#/p/${id}';route(true)`);
      await tab.evaluate('document.querySelector("#add").click()');
    }
    async function waitForQuantity(tab, id, quantity) {
      await until(
        () => tab.app(`readCart()?.find(item=>item.id===${JSON.stringify(id)})?.q===${quantity}`),
        'cart quantity ' + id + '=' + quantity,
      );
    }
    async function appearance(tab) {
      await tab.app(
        "setSession({user:{id:'browser-admin'}});AT='tampilan';location.hash='#/admin';route(true)",
      );
    }
    async function uploadAppearance(tab, key, name) {
      await tab.evaluate(
        `(()=>{const input=document.querySelector('[data-cfg="${key}"]');const transfer=new DataTransfer();transfer.items.add(new File(['fixture-video'],'${name}',{type:'video/mp4'}));input.files=transfer.files;input.dispatchEvent(new Event('change',{bubbles:true}));})()`,
      );
    }
    async function center(tab, selector) {
      return tab.evaluate(
        `(()=>{const rect=document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();return {x:rect.x+rect.width/2,y:rect.y+rect.height/2}})()`,
      );
    }
    async function mouse(tab, selector, click = false) {
      const point = await center(tab, selector);
      await tab.send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...point });
      if (click) {
        await tab.send('Input.dispatchMouseEvent', {
          type: 'mousePressed',
          button: 'left',
          clickCount: 1,
          ...point,
        });
        await tab.send('Input.dispatchMouseEvent', {
          type: 'mouseReleased',
          button: 'left',
          clickCount: 1,
          ...point,
        });
      }
    }
    async function key(tab, value, code) {
      await tab.send('Input.dispatchKeyEvent', {
        type: 'keyDown',
        key: value,
        windowsVirtualKeyCode: code,
        nativeVirtualKeyCode: code,
      });
      await tab.send('Input.dispatchKeyEvent', {
        type: 'keyUp',
        key: value,
        windowsVirtualKeyCode: code,
        nativeVirtualKeyCode: code,
      });
    }
    const menuVisible = (tab, index, visible) =>
      tab.evaluate(
        `getComputedStyle(document.querySelectorAll('.hn-menu')[${index}]).visibility===${JSON.stringify(visible ? 'visible' : 'hidden')}`,
      );
    await scenario(
      'customer favorites persist and order lookup renders on mobile',
      async (contextId) => {
        const tab = await page(contextId);
        await tab.send('Emulation.setDeviceMetricsOverride', {
          width: 390,
          height: 844,
          deviceScaleFactor: 1,
          mobile: true,
        });
        await tab.app("location.hash='#/p/live';route(true)");
        await until(() => tab.evaluate('!!document.querySelector("#saveLook")'), 'save product');
        await tab.evaluate('document.querySelector("#saveLook").click()');
        assert.equal(await tab.app("favorites().includes('live')"), true);
        await tab.app("location.hash='#/akun';route(true)");
        await until(
          () => tab.evaluate('!!document.querySelector("#findOrder")'),
          'tracking available',
        );
        assert.equal(
          await tab.evaluate(
            'document.querySelector("#shop").textContent.includes("Browser fixture live")',
          ),
          true,
        );
        assert.equal(await tab.evaluate('document.documentElement.scrollWidth<=390'), true);
      },
    );
    await scenario(
      'catalog grid, empty real collection, CSV and parcel label',
      async (contextId) => {
        const tab = await page(contextId);
        assert.equal(await tab.app("ITEMS.some(i=>i.g==='wanita')"), false);
        await tab.app("location.hash='#/pria/rtw';route(true)");
        await until(() => tab.evaluate("!!document.querySelector('[data-cols]')"), 'layout');
        await tab.evaluate("document.querySelector('[data-cols]').click()");
        assert.equal(await tab.evaluate("localStorage.getItem('hdv_cols')"), '2');
        assert.equal(
          await tab.app(
            `parseCatalog('id,revision,n,p,color,capsule,d\\n,,"Tee, test",5000,,,"ABC"')[0].n`,
          ),
          'Tee, test',
        );
        await tab.app("printParcel({no:'X-LABEL',info:{ln:'Test customer'},items:[{q:3}]})");
        assert.equal(
          await tab.evaluate("document.querySelector('.parcel').textContent.includes('3 unit')"),
          true,
        );
      },
    );
    await scenario(
      'customer recovery request, login and password form with fixture auth',
      async (contextId) => {
        const tab = await page(contextId);
        await tab.app(
          `customerClient={auth:{getSession:async()=>({data:{session:window.signed}}),resetPasswordForEmail:async()=>{window.requested=true;return {}},signInWithPassword:async()=>({data:{session:window.signed=true}}),updateUser:async()=>{window.changed=true;return {}}},rpc:async()=>({data:[]}),from:()=>({select:async()=>({data:[]})})};location.hash='#/akun';route(true)`,
        );
        await until(
          () => tab.evaluate("!!document.querySelector('#customerLogin button[type=button]')"),
          'recovery button',
        );
        await tab.evaluate(
          "document.querySelector('#customerLogin input').value='demo@example.invalid';document.querySelector('#customerLogin button[type=button]').click()",
        );
        await until(() => tab.evaluate('window.requested'), 'recovery invoked');
        await tab.evaluate(
          "document.querySelector('#customerLogin input[type=password]').value='fixture-only';document.querySelector('#customerLogin').requestSubmit()",
        );
        await until(() => tab.evaluate("!!document.querySelector('#leaveAccount')"), 'login');
        await tab.evaluate(
          "document.querySelector('#leaveAccount').previousElementSibling.click();document.querySelectorAll('dialog input').forEach(e=>e.value='fixture-change');document.querySelector('dialog form').requestSubmit()",
        );
        await until(() => tab.evaluate('window.changed'), 'password changed');
      },
    );
    await scenario('shop story, FAQ, maintenance, sale and upcoming product', async (contextId) => {
      const tab = await page(contextId);
      await tab.app("location.hash='#/faq';route(true)");
      await until(() => tab.evaluate("!!document.querySelector('.story details')"), 'FAQ');
      await tab.app("ITEMS[0].coming=true;location.hash='#/p/'+ITEMS[0].id;route(true)");
      assert.equal(await tab.evaluate("document.querySelector('#add').disabled"), true);
      assert.equal(
        await tab.evaluate("document.querySelector('#add').textContent"),
        'Segera hadir',
      );
      await tab.app("identity.maintenance=true;location.hash='#/pria';route(true)");
      assert.equal(
        await tab.evaluate(
          "document.querySelector('#shop').textContent.includes('Pemesanan baru dijeda')",
        ),
        true,
      );
      await tab.app("identity.maintenance=false;location.hash='#/tentang';route(true)");
      assert.equal(
        await tab.evaluate("document.querySelector('#shop h1').textContent"),
        'Héritiers du Vide',
      );
      assert.equal(
        await tab.app('countdown(new Date(Date.now()+119950).toISOString())'),
        '00:02:00',
      );
      await tab.app(
        "sb.rpc=async()=>({data:[{code:'PROMO',amount:5000,ends:new Date(Date.now()+5000).toISOString()}]});deals()",
      );
      await until(
        () => tab.evaluate("document.querySelector('#deals').textContent.includes('PROMO')"),
        'live voucher',
      );
    });
    await scenario(
      'proof dialog compresses image and calls member order service',
      async (contextId) => {
        const tab = await page(contextId);
        await tab.app(
          "customerClient={rpc:async(name,args)=>{window.lastProof=[name,args.p_action,args.p_image.startsWith('data:image/jpeg;base64,/9j/')];return {error:null}}};manualDialog('X-DEMO',false)",
        );
        await tab.evaluate(
          `new Promise(done=>{const c=document.createElement('canvas');c.toBlob(blob=>{const transfer=new DataTransfer();transfer.items.add(new File([blob],'proof.png',{type:'image/png'}));document.querySelector('dialog input').files=transfer.files;document.querySelector('dialog .btn-d').click();done(true)})})`,
        );
        await until(() => tab.evaluate('!!window.lastProof'), 'proof sent to fixture');
        assert.deepEqual(await tab.evaluate('window.lastProof'), ['manual_order', 'upload', true]);
      },
    );
    await scenario(
      'mobile suggestions, complementary items and seven-day report',
      async (contextId) => {
        const tab = await page(contextId);
        await tab.send('Emulation.setDeviceMetricsOverride', {
          width: 360,
          height: 800,
          deviceScaleFactor: 2,
          mobile: true,
        });
        await tab.send('Emulation.setCPUThrottlingRate', { rate: 4 });
        await tab.app(
          "ITEMS.find(i=>i.id==='next').c='tas';location.hash='#/pria/rtw';route(true)",
        );
        await until(() => tab.evaluate('!!document.querySelector("#sq")'), 'search ready');
        await tab.evaluate(
          "document.querySelector('#sq').value='next';document.querySelector('#sq').dispatchEvent(new Event('input',{bubbles:true}))",
        );
        assert.equal(
          await tab.evaluate("document.querySelector('#matches a').getAttribute('href')"),
          '#/p/next',
        );
        await tab.app("location.hash='#/p/live';route(true)");
        assert.equal(
          await tab.evaluate(
            "document.querySelector('#pdp').textContent.includes('Complete the Look')",
          ),
          true,
        );
        assert.equal(await tab.app("weekChart(new Map()).split('week').length-1"), 7);
      },
    );
    await scenario(
      'catalogue without quick view, size guidance, history and print preview',
      async (contextId) => {
        const tab = await page(contextId);
        await tab.app("location.hash='#/pria/rtw';route(true)");
        await until(
          () => tab.evaluate('!!document.querySelector("#shop .tile")'),
          'catalogue ready',
        );
        assert.equal(
          await tab.evaluate('document.querySelectorAll("[data-peek], .peek").length'),
          0,
          'catalogue tiles offer no quick view',
        );
        await tab.app(
          "ITEMS.find(i=>i.id==='live').z=['S','M'];ITEMS.find(i=>i.id==='live').measurements='S=90,M=100';location.hash='#/p/live';route(true)",
        );
        await until(
          () => tab.evaluate('!!document.querySelector("#bodySize")'),
          'size guide visible',
        );
        await tab.evaluate(
          "document.querySelector('#bodySize').value='95';document.querySelector('#bodySize').dispatchEvent(new Event('input'))",
        );
        assert.equal(
          await tab.evaluate("document.querySelector('#yourSize').textContent"),
          'Rekomendasi ukuran M',
        );
        assert.equal(await tab.app("savedList('hdv_seen')[0]"), 'live');
        await tab.app(
          "invoice({no:'X-DEMO',total:125000,ts:1,status:'menunggu',ship:25000,items:[{n:'Tee',p:100000,z:'M',q:1}]})",
        );
        assert.equal(
          await tab.evaluate(
            "document.querySelector('#invoiceRows').textContent.includes('125.000')",
          ),
          true,
        );
      },
    );
    await scenario(
      'desktop dropdown closes after selection and reopens with mouse or keyboard',
      async (contextId) => {
        const tab = await page(contextId);
        await tab.send('Emulation.setDeviceMetricsOverride', {
          width: 1440,
          height: 900,
          deviceScaleFactor: 1,
          mobile: false,
        });
        const trigger = '.hn-drop:first-child',
          link = trigger + ' .hn-menu a[href="#/pria/rtw"]';
        for (let i = 0; i < 2; i++) {
          await tab.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 10, y: 120 });
          await mouse(tab, trigger);
          await until(() => menuVisible(tab, 0, true), 'desktop dropdown opens');
          await mouse(tab, link, true);
          await until(
            () => tab.evaluate('location.hash==="#/pria/rtw"'),
            'selected category loads',
          );
          await until(
            () => menuVisible(tab, 0, false),
            'dropdown closes even for the current category',
          );
          assert.equal(
            await tab.evaluate('getComputedStyle(document.querySelector("header")).opacity'),
            '1',
          );
        }
        await tab.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 10, y: 120 });
        await tab.evaluate(
          'document.querySelector("#cartBtn").focus();document.querySelector(".hn-drop").focus()',
        );
        await until(() => menuVisible(tab, 0, true), 'keyboard focus opens dropdown');
        await key(tab, 'ArrowDown', 40);
        await key(tab, 'Enter', 13);
        await until(
          () => tab.evaluate('location.hash==="#/pria/baru"'),
          'keyboard selection loads',
        );
        await until(() => menuVisible(tab, 0, false), 'keyboard selection closes dropdown');
        assert.equal(
          await tab.evaluate('document.activeElement===document.querySelector(".hn-drop")'),
          true,
        );
        await key(tab, 'Enter', 13);
        await until(() => menuVisible(tab, 0, true), 'Enter reopens closed dropdown');
        await key(tab, 'Enter', 13);
        await until(() => menuVisible(tab, 0, false), 'same category closes without hash change');
        await key(tab, 'Tab', 9);
        await until(() => menuVisible(tab, 1, true), 'Tab opens the next navigation menu');
        await key(tab, 'Escape', 27);
        await until(() => menuVisible(tab, 1, false), 'Escape closes dropdown');
        await mouse(tab, '.hn-drop:last-child');
        await until(() => menuVisible(tab, 2, true), 'another menu still opens');
        await mouse(tab, '.hn-drop:last-child .hn-menu a[href="#/wanita/tas"]', true);
        await until(() => menuVisible(tab, 2, false), 'another menu closes after selection');
        assert.equal(await tab.evaluate('location.hash'), '#/wanita/tas');
      },
    );
    await scenario(
      'mobile navigation closes after selecting a category including the current one',
      async (contextId) => {
        const tab = await page(contextId);
        await tab.send('Emulation.setDeviceMetricsOverride', {
          width: 390,
          height: 844,
          deviceScaleFactor: 1,
          mobile: true,
        });
        await tab.send('Emulation.setTouchEmulationEnabled', { enabled: true });
        const tap = async (selector) => {
          await tab.send('Input.dispatchTouchEvent', {
            type: 'touchStart',
            touchPoints: [{ ...(await center(tab, selector)), radiusX: 1, radiusY: 1, force: 1 }],
          });
          await tab.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        };
        for (let i = 0; i < 2; i++) {
          await tap('#burger');
          await until(
            () => tab.evaluate('document.querySelector("#navpanel").classList.contains("on")'),
            'mobile panel opens',
          );
          if (!(await tab.evaluate('document.querySelector(".npnav details").open')))
            await tap('.npnav summary');
          await tap('.npnav a[href="#/pria/rtw"]');
          await until(
            () =>
              tab.evaluate(
                'location.hash==="#/pria/rtw"&&!document.querySelector("#navpanel").classList.contains("on")&&!document.body.classList.contains("lock")',
              ),
            'mobile selection closes panel and unlocks page',
          );
          await until(
            () => tab.evaluate('getComputedStyle(document.querySelector("header")).opacity==="1"'),
            'header is visible again',
          );
        }
        assert.equal(await tab.evaluate('document.documentElement.scrollWidth<=innerWidth'), true);
      },
    );
    await scenario(
      'cart changes update another tab and preserve its checkout draft and focus',
      async (contextId) => {
        const first = await page(contextId),
          other = await page(contextId);
        await other.evaluate('document.querySelector("#cartBtn").click()');
        assert.match(
          await other.evaluate('document.querySelector("#ditems").textContent'),
          /Keranjang Anda kosong/,
        );
        await addProduct(first, 'live');
        await waitForQuantity(first, 'live', 1);
        await until(
          () =>
            other.evaluate(
              'document.querySelector("#cn").textContent==="1"&&document.querySelector("#ditems").textContent.includes("Browser fixture live")',
            ),
          'other tab drawer receives cart addition',
        );
        await addProduct(first, 'next');
        await waitForQuantity(first, 'next', 1);
        await until(
          () =>
            other.evaluate(
              'document.querySelector("#cn").textContent==="2"&&document.querySelector("#ditems").textContent.includes("Browser fixture next")',
            ),
          'other tab drawer receives second product',
        );
        await other.app("closeCart();step=1;info={};location.hash='#/checkout';route(true)");
        await other.evaluate(
          `(()=>{document.querySelector('[name="email"]').value='draft@example.invalid';const address=document.querySelector('[name="address"]');address.value='Fixture draft address';address.focus();address.setSelectionRange(5,5)})()`,
        );
        await addProduct(first, 'live');
        await waitForQuantity(first, 'live', 2);
        await until(
          () =>
            other.evaluate(
              'document.querySelector("#cn").textContent==="3"&&document.querySelector("#cright .sl i").textContent==="2"',
            ),
          'other tab checkout summary receives quantity change',
        );
        assert.equal(
          await other.evaluate('document.querySelector("[name=email]").value'),
          'draft@example.invalid',
        );
        assert.equal(
          await other.evaluate('document.querySelector("[name=address]").value'),
          'Fixture draft address',
        );
        assert.equal(await other.evaluate('document.activeElement.name'), 'address');
        assert.equal(await other.evaluate('document.activeElement.selectionStart'), 5);
        const emptied = JSON.stringify({ items: [], appliedRequestId: 'fixture-applied' });
        await first.evaluate('localStorage.setItem("x_cart",' + JSON.stringify(emptied) + ')');
        await until(
          () =>
            other.evaluate(
              'document.querySelector("#cn").textContent==="0"&&document.querySelector("#checkout").textContent.includes("Keranjang Anda kosong")',
            ),
          'other tab receives empty cart',
        );
        assert.equal(await other.evaluate('localStorage.getItem("x_cart")'), emptied);
        assert.equal(await other.app('info.address'), 'Fixture draft address');
        await addProduct(first, 'next');
        await waitForQuantity(first, 'next', 1);
        await until(
          () => other.evaluate('!!document.querySelector("#f1")'),
          'checkout form returns after another tab adds a product',
        );
        assert.equal(
          await other.evaluate('document.querySelector("[name=address]").value'),
          'Fixture draft address',
        );
        assert.equal(state.orderCalls.length, 0);
      },
    );
    await scenario(
      'cart quantity change or removal while checkout waits requires review without sending',
      async (contextId) => {
        const first = await page(contextId),
          other = await page(contextId);
        await preparePayment(other, [{ id: 'live', z: 'M', q: 1 }]);
        for (const change of ['quantity', 'removed']) {
          await first.evaluate(
            'void navigator.locks.request("x_checkout",()=>new Promise(resolve=>{window.releaseCheckout=resolve}))',
          );
          await until(
            () => first.evaluate('typeof window.releaseCheckout==="function"'),
            'fixture holds checkout lock',
          );
          await submit(other);
          await until(
            () =>
              other.evaluate(
                'navigator.locks.query().then(result=>result.pending.some(lock=>lock.name==="x_checkout"))',
              ),
            'checkout is waiting before cart changes',
          );
          if (change === 'quantity') await first.app("updateCart(()=>[{id:'live',z:'M',q:2}])");
          else await first.evaluate('localStorage.removeItem("x_cart")');
          await until(
            () => other.app(change === 'quantity' ? 'cart[0]?.q===2' : 'cart.length===0'),
            'waiting tab receives native storage event',
          );
          await first.evaluate('window.releaseCheckout();delete window.releaseCheckout');
          await until(
            () => other.app('!placingOrder&&payErr.includes("Keranjang berubah di tab lain")'),
            'changed cart requires review',
          );
          assert.match(
            await other.evaluate('document.querySelector("#checkout").textContent'),
            /Keranjang berubah di tab lain/,
          );
          assert.equal(state.orderCalls.length, 0);
        }
      },
    );
    await scenario(
      'media deletion requires a server claim and confirms the Storage response',
      async (contextId) => {
        const tab = await page(contextId),
          url = origin + '/storage/v1/object/public/media/browser-fixture.webp';
        await appearance(tab);
        state.cleanupResult = { claimed: [], retained: ['browser-fixture.webp'] };
        assert.equal(await tab.app('cleanupMedia([' + JSON.stringify(url) + '])'), false);
        assert.equal(state.removals.length, 0);
        state.cleanupResult = { claimed: ['browser-fixture.webp'], retained: [] };
        assert.equal(await tab.app('cleanupMedia([' + JSON.stringify(url) + '])'), true);
        assert.deepEqual(state.cleanupCalls, [['browser-fixture.webp'], ['browser-fixture.webp']]);
        assert.deepEqual(state.removals, [['browser-fixture.webp']]);
      },
    );
    await scenario(
      'stale media events and retries cannot hide or restart a replacement video',
      async (contextId) => {
        const tab = await page(contextId);
        await tab.evaluate(`(()=>{
        const probe=window.__videoProbe={operations:[],observers:[],timers:[]};
        const timeout=window.setTimeout.bind(window),clear=window.clearTimeout.bind(window);
        window.setTimeout=(callback,ms,...args)=>{
          if([1200,2400,3600].includes(ms)){const timer={id:-1-probe.timers.length,callback,ms};probe.timers.push(timer);return timer.id}
          return timeout(callback,ms,...args);
        };
        window.clearTimeout=id=>{const timer=probe.timers.find(timer=>timer.id===id);if(timer)timer.cleared=true;else clear(id)};
        window.IntersectionObserver=class {
          constructor(callback){this.callback=callback;probe.observers.push(this)}
          observe(){}
          disconnect(){this.disconnected=true}
        };
        Object.defineProperty(HTMLMediaElement.prototype,'src',{configurable:true,get(){return this.fixtureSrc||''},set(value){this.fixtureSrc=value}});
        HTMLMediaElement.prototype.load=function(){probe.operations.push({video:this,action:'load'})};
        HTMLMediaElement.prototype.play=function(){probe.operations.push({video:this,action:'play'});return Promise.resolve()};
        HTMLMediaElement.prototype.pause=function(){probe.operations.push({video:this,action:'pause'})};
      })()`);
        const oldURL = origin + '/old-fixture.mp4',
          currentURL = origin + '/current-fixture.mp4';
        await tab.app(
          `setVideo(null);setVideo(${JSON.stringify(oldURL)});window.__oldVideo=document.querySelector('#film video')`,
        );
        await tab.evaluate(
          `(()=>{const probe=window.__videoProbe,observer=probe.observers[0];observer.callback([{isIntersecting:true}],observer);window.__oldVideo.dispatchEvent(new Event('error'))})()`,
        );
        await tab.app(
          `setVideo(${JSON.stringify(currentURL)});window.__currentVideo=document.querySelector('#film video')`,
        );
        const result = await tab.evaluate(`(()=>{
        const probe=window.__videoProbe,old=window.__oldVideo,current=window.__currentVideo,observer=probe.observers.at(-1);
        observer.callback([{isIntersecting:true}],observer);current.dispatchEvent(new Event('loadeddata'));
        const before=probe.operations.filter(operation=>operation.video===old).length;
        old.dispatchEvent(new Event('loadeddata'));old.dispatchEvent(new Event('canplay'));
        for(let i=0;i<4;i++)old.dispatchEvent(new Event('error'));
        probe.timers[0].callback();probe.observers[0].callback([{isIntersecting:true}],probe.observers[0]);
        return {oldDetached:!old.isConnected,current:document.querySelector('#film video')===current,
          ready:document.querySelector('#film').classList.contains('real')&&current.classList.contains('on'),
          oldMediaUnchanged:probe.operations.filter(operation=>operation.video===old).length===before,
          retryCancelled:probe.timers[0].cleared===true,observerCancelled:probe.observers[0].disconnected===true};
      })()`);
        assert.deepEqual(result, {
          oldDetached: true,
          current: true,
          ready: true,
          oldMediaUnchanged: true,
          retryCancelled: true,
          observerCancelled: true,
        });
        assert.equal(await tab.app('curV'), currentURL);
        await tab.app('setVideo(null)');
        await tab.evaluate(
          "window.__currentVideo.dispatchEvent(new Event('loadeddata'));window.__currentVideo.dispatchEvent(new Event('canplay'));window.__currentVideo.dispatchEvent(new Event('error'))",
        );
        assert.equal(await tab.app('curV'), null);
        assert.equal(
          await tab.evaluate(
            "document.querySelector('#film video')===null&&!document.querySelector('#film').classList.contains('real')",
          ),
          true,
        );
      },
    );
    await scenario(
      'two product editors reject a stale save without overwriting the newer price',
      async (contextId) => {
        const first = await page(contextId),
          other = await page(contextId);
        for (const tab of [first, other]) {
          await tab.app(
            "setSession({user:{id:'browser-admin'}});AT='produk';location.hash='#/admin';route(true)",
          );
          await until(() => tab.app("ALL.some(row=>row.id==='live')"), 'admin product data loaded');
          await tab.evaluate('document.querySelector("[data-a=edit][data-id=live]").click()');
          await until(
            () => tab.evaluate('!!document.querySelector("#af")'),
            'product editor visible',
          );
        }
        await first.evaluate(
          'document.querySelector("#af [name=p]").value="150000";document.querySelector("#af").requestSubmit()',
        );
        await until(() => first.app('ED===null'), 'first editor saved');
        await other.evaluate(
          'document.querySelector("#af [name=hidden]").checked=true;document.querySelector("#af").requestSubmit()',
        );
        await until(
          () =>
            other.evaluate(
              'document.querySelector("#af").textContent.includes("Data telah berubah atau dihapus")',
            ),
          'stale edit conflict displayed',
        );
        const stored = state.products.find((row) => row.id === 'live');
        assert.equal(stored.p, 150000);
        assert.equal(stored.hidden, false);
        assert.equal(
          await other.evaluate('document.querySelector("#af [name=hidden]").checked'),
          true,
        );
        assert.equal(await other.app('ED.revision'), '11111111-1111-4111-8111-111111111111');
        assert.equal(state.recordWrites.length, 2);
        assert.ok(
          state.recordWrites.every(
            (query) =>
              query.action === 'update' &&
              query.filters.revision === '11111111-1111-4111-8111-111111111111',
          ),
        );
      },
    );
    await scenario(
      'admin reaches every paginated order and sees a failed page without partial bulk actions',
      async (contextId) => {
        state.adminOrders = Array.from({ length: 1001 }, (_, index) => ({
          id: 'order-' + String(index).padStart(4, '0'),
          no: 'ORDER-' + index,
          ts: Math.floor((1000 - index) / 2),
          status: 'baru',
          items: [],
          info: {},
        })).reverse();
        const tab = await page(contextId);
        await tab.app(
          "setSession({user:{id:'browser-admin'}});AT='pesanan';location.hash='#/admin';route(true)",
        );
        await until(() => tab.app('ORDERS.length===1001'), 'all order pages loaded');
        assert.deepEqual(
          state.orderReads.map((query) => query.range),
          [
            [0, 499],
            [400, 899],
            [800, 1299],
          ],
        );
        assert.ok(
          state.orderReads.every(
            (query) =>
              query.exact &&
              JSON.stringify(query.orders) ===
                JSON.stringify([
                  { column: 'ts', ascending: false },
                  { column: 'id', ascending: true },
                ]),
          ),
        );
        assert.equal(
          await tab.evaluate('document.querySelectorAll("#admin [data-st]").length'),
          50,
        );
        await tab.evaluate(
          'for(let i=0;i<21;i++){const more=document.querySelector("#admin [data-a=moreO]");if(!more)break;more.click()}',
        );
        assert.equal(
          await tab.evaluate('document.querySelectorAll("#admin [data-st]").length'),
          1001,
        );
        assert.equal(
          await tab.evaluate('document.querySelector("#admin [data-st=order-1000]")!==null'),
          true,
        );
        assert.equal(await tab.evaluate('document.querySelector("#admin [data-a=moreO]")'), null);
        await tab.evaluate('document.querySelector("#admin [data-a=delask]").click()');
        assert.equal(
          await tab.evaluate(
            'document.querySelector("#admin").textContent.includes("Hapus semua 1001 data ini")',
          ),
          true,
        );
        state.failOrdersPage = 400;
        await tab.app('loadAll()');
        assert.equal(
          await tab.evaluate(
            'document.querySelector("#admin [role=alert]").textContent.includes("Gagal memuat seluruh pesanan")',
          ),
          true,
        );
        assert.equal(
          await tab.evaluate(
            'document.querySelector("#admin [data-st],#admin [data-a=delask],#admin [data-a=delall],#admin [data-a=moreO]")',
          ),
          null,
        );
        assert.equal(await tab.app('ORDERS.length'), 0);
      },
    );
    await scenario(
      'old receipt does not confirm a new purchase without sending it',
      async (contextId) => {
        const first = await page(contextId),
          other = await page(contextId);
        await preparePayment(first, [{ id: 'live', z: 'M', q: 1 }]);
        await submit(first);
        await until(() => first.app('step===4'), 'first order confirmed');
        assert.equal(
          await first.evaluate(
            "document.querySelector('#checkout').textContent.includes('12 jam')",
          ),
          true,
        );
        const receipt = await first.evaluate('JSON.parse(localStorage.getItem("x_order_result"))');
        await addProduct(other, 'next');
        await waitForQuantity(other, 'next', 1);
        await preparePayment(other, await other.app('readCart()'));
        await submit(other);
        await until(
          () => other.app('step===4'),
          'new purchase in the already open second tab confirmed',
        );
        assert.equal(state.orderCalls.length, 2);
        assert.equal(state.orders.size, 2);
        assert.equal(state.orderCalls[1].p_order.items[0].id, 'next');
        assert.notEqual(await other.app('orderNo'), receipt.no);
        assert.deepEqual(await other.app('readCart()'), []);
      },
    );
    await scenario(
      'held checkout preserves quantities and other products added in another tab',
      async (contextId) => {
        const first = await page(contextId),
          other = await page(contextId);
        await preparePayment(first, [{ id: 'live', z: 'M', q: 1 }]);
        state.holdOrders = true;
        await submit(first);
        await until(() => state.waitingOrders.length === 1, 'held order response');
        await addProduct(other, 'next');
        await waitForQuantity(other, 'next', 1);
        await addProduct(other, 'next');
        await waitForQuantity(other, 'next', 2);
        await addProduct(other, 'live');
        await waitForQuantity(other, 'live', 2);
        state.holdOrders = false;
        for (const resume of state.waitingOrders.splice(0)) resume();
        await until(() => first.app('step===4'), 'held order confirmed');
        const cart = await first.app('readCart()');
        assert.deepEqual(
          cart.slice().sort((a, b) => a.id.localeCompare(b.id)),
          [
            { id: 'live', z: 'M', q: 1 },
            { id: 'next', z: 'M', q: 2 },
          ],
        );
        assert.equal(state.orderCalls[0].p_order.items[0].q, 1);
        assert.equal(state.orders.size, 1);
      },
    );
    await scenario(
      'independent browser profiles preserve concurrent Appearance slots with out-of-order replies',
      async (contextId) => {
        const { browserContextId: independent } = await browser.send('Target.createBrowserContext');
        try {
          const first = await page(contextId),
            other = await page(independent);
          for (const tab of [first, other]) await appearance(tab);
          state.holdFirstConfig = true;
          await uploadAppearance(first, 'video', 'desktop.mp4');
          await until(() => state.waitingConfig.length === 1, 'first Appearance response held');
          await uploadAppearance(other, 'videoM', 'mobile.mp4');
          await until(() => state.configWrites.length === 2, 'both Appearance saves');
          for (const resume of state.waitingConfig.splice(0)) resume();
          await until(
            async () =>
              (await first.app('!!CFG.video&&!!CFG.videoM')) &&
              (await other.app('!!CFG.video&&!!CFG.videoM')),
            'both independent profiles show saved slots',
          );
          assert.match(state.config.video, /desktop\.mp4$/);
          assert.match(state.config.videoM, /mobile\.mp4$/);
          assert.equal(state.uploads.length, 2);
          assert.equal(state.directConfigWrites, 0);
          assert.ok(
            Object.hasOwn(state.configWrites[1], 'video') &&
              Object.hasOwn(state.configWrites[1], 'videoM'),
          );
        } finally {
          for (const resume of state.waitingConfig.splice(0)) resume();
          await browser.send('Target.disposeBrowserContext', { browserContextId: independent });
        }
      },
    );
    await scenario(
      'one refused Appearance upload leaves the other successful slot intact',
      async (contextId) => {
        const first = await page(contextId),
          other = await page(contextId);
        for (const tab of [first, other]) await appearance(tab);
        state.failUploadSuffix = 'desktop.mp4';
        await Promise.all([
          uploadAppearance(first, 'video', 'desktop.mp4'),
          uploadAppearance(other, 'videoM', 'mobile.mp4'),
        ]);
        await until(
          () => state.uploads.length === 2 && state.configWrites.length === 1,
          'one failed and one successful Appearance upload',
        );
        await until(
          () =>
            first.evaluate(
              'document.querySelector("#admin").textContent.includes("Fixture upload refused")',
            ),
          'refused upload displayed',
        );
        assert.equal(state.config.video, undefined);
        assert.match(state.config.videoM, /mobile\.mp4$/);
        assert.equal(state.configWrites.length, 1);
      },
    );
    await scenario(
      'two tabs submitting the same cart create one order and share its receipt',
      async (contextId) => {
        const first = await page(contextId),
          other = await page(contextId),
          cart = [{ id: 'live', z: 'M', q: 1 }];
        await preparePayment(first, cart);
        await preparePayment(other, cart);
        state.holdOrders = true;
        await submit(first);
        await until(() => state.waitingOrders.length === 1, 'first tab order response held');
        await submit(other);
        await until(
          () =>
            other.evaluate(
              'navigator.locks.query().then(result=>result.pending.some(lock=>lock.name==="x_checkout"))',
            ),
          'second tab waits for checkout lock',
        );
        state.holdOrders = false;
        for (const resume of state.waitingOrders.splice(0)) resume();
        await until(
          async () => (await first.app('step===4')) && (await other.app('step===4')),
          'both tabs confirmed',
        );
        // Tab kedua boleh mengirim ulang jika localStorage tab pertama belum terlihat,
        // asalkan request_id sama: server mengembalikan pesanan yang sudah ada.
        assert.equal(new Set(state.orderCalls.map((call) => call.p_request_id)).size, 1);
        assert.equal(state.orders.size, 1);
        assert.equal(await first.app('orderNo'), await other.app('orderNo'));
        assert.deepEqual(await first.app('readCart()'), []);
      },
    );
    assert.deepEqual(runtimeErrors, [], 'No uncaught browser exceptions');
    console.log(
      scenarios +
        ' browser scenarios passed; external requests blocked; no production services used.',
    );
    console.log(
      'Fixture HTML SHA-256: ' + createHash('sha256').update(applicationHTML).digest('hex'),
    );
  } finally {
    if (state) {
      state.holdOrders = false;
      for (const resume of [...state.waitingOrders.splice(0), ...state.waitingConfig.splice(0)])
        resume();
    }
    if (browser) {
      await browser.send('Browser.close').catch(() => {});
      browser.socket.close();
    }
    if (child && !childExited) {
      child.kill('SIGTERM');
      await Promise.race([new Promise((resolve) => child.once('exit', resolve)), delay(3000)]);
      if (!childExited) {
        child.kill('SIGKILL');
        await new Promise((resolve) => child.once('exit', resolve));
      }
    }
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    await removeProfile(temporary);
    console.log('Own temporary Chrome profile, localhost server, and browser process cleaned up.');
  }
}

module.exports = { CDP, removeProfile, until };
if (require.main === module)
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
