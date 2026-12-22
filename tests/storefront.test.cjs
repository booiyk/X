const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const vm = require('node:vm');
const { webcrypto } = require('node:crypto');

const html = readFileSync(join(__dirname, '..', 'index.html'), 'utf8');
const source = html.match(/<script>([\s\S]*?)<\/script>/)[1];
const revision = '11111111-1111-4111-8111-111111111111',
  nextRevision = '22222222-2222-4222-8222-222222222222';
const product = {
  id: 'live',
  n: 'Produk uji',
  p: 100000,
  g: 'pria',
  c: 'rtw',
  s: 'tee',
  nw: true,
  revision,
};
const media = 'https://example.invalid/storage/v1/object/public/media/photo.webp';
const deferred = () => {
  let resolve;
  const promise = new Promise((r) => {
    resolve = r;
  });
  return { promise, resolve };
};
function lockManager() {
  const tails = new Map();
  return {
    request(name, fn) {
      const result = (tails.get(name) || Promise.resolve()).then(fn);
      tails.set(
        name,
        result.catch(() => {}),
      );
      return result;
    },
  };
}

// DOM dan Supabase lokal: pengujian tidak mengakses jaringan atau data pembeli.
function boot({
  sdk = true,
  configured = true,
  missingConfig = false,
  clientError = false,
  stored = {},
  reducedMotion = true,
  request,
  upload,
  removeMedia,
  locks = lockManager(),
  sharedStorage,
} = {}) {
  const timers = [],
    calls = [],
    storage = sharedStorage || new Map(Object.entries(stored)),
    elements = new Map(),
    windowEvents = {};
  class Element {
    constructor(id = '') {
      this.id = id;
      this.dataset = {};
      this.style = {};
      this.children = [];
      this.events = {};
      this.hidden = ['shop', 'pdp', 'kr', 'admin', 'checkout', 'legal'].includes(id);
      this.innerHTML = '';
      this.textContent = '';
      const classes = new Set();
      this.classList = {
        add: (...v) => v.forEach((x) => classes.add(x)),
        remove: (...v) => v.forEach((x) => classes.delete(x)),
        contains: (x) => classes.has(x),
        toggle: (x, on) => (on ? classes.add(x) : classes.delete(x)),
      };
    }
    addEventListener(type, fn) {
      (this.events[type] ??= []).push(fn);
    }
    async emit(type, target = this) {
      for (const fn of this.events[type] || []) await fn({ target, preventDefault() {} });
    }
    setAttribute() {}
    querySelector(selector) {
      return selector === 'video' ? this.children.find((x) => x.tagName === 'VIDEO') || null : null;
    }
    querySelectorAll() {
      return [];
    }
    closest() {
      return this;
    }
    contains() {
      return false;
    }
    append(child) {
      this.children.push(child);
    }
    prepend(child) {
      this.children.unshift(child);
    }
    remove() {}
    focus() {}
  }
  const document = new Element();
  document.body = new Element();
  document.querySelector = (selector) => elements.get(selector) || null;
  document.createElement = (tag) =>
    Object.assign(
      new Element(),
      { tagName: tag.toUpperCase() },
      tag.toLowerCase() === 'video'
        ? {
            load() {},
            pause() {},
            play() {
              return Promise.resolve();
            },
            removeAttribute() {},
          }
        : {},
    );
  document.querySelectorAll = () => [];
  for (const id of [
    'burger',
    'navpanel',
    'scrim',
    'drawer',
    'cartBtn',
    'npclose',
    'dclose',
    'dgo',
    'cn',
    'dsum',
    'ditems',
    'home',
    'shop',
    'pdp',
    'kr',
    'admin',
    'checkout',
    'legal',
    'film',
    'hM',
    'hW',
    'cookie',
    'cookieOk',
  ])
    elements.set('#' + id, new Element(id));
  async function dispatch(query) {
    calls.push({ ...query });
    const result = await (request
      ? request({ ...query })
      : {
          data:
            query.single && ['insert', 'update'].includes(query.action)
              ? {
                  id: query.filters?.id ?? query.value.id,
                  revision: query.action === 'insert' ? revision : nextRevision,
                }
              : query.table === 'products'
                ? [product]
                : [],
          error: null,
        });
    if (
      query.rpc === 'place_order' &&
      !result.error &&
      (result.data == null || Array.isArray(result.data))
    )
      return { ...result, data: { no: query.value.no } };
    return query.exact && Array.isArray(result.data)
      ? { count: result.data.length, ...result }
      : result;
  }
  const backend = {
    from(table) {
      const query = { table, action: 'select' };
      const builder = {
        then(resolve, reject) {
          return dispatch(query).then(resolve, reject);
        },
      };
      for (const method of [
        'select',
        'order',
        'eq',
        'in',
        'range',
        'maybeSingle',
        'delete',
        'not',
        'insert',
        'upsert',
        'update',
      ])
        builder[method] = (...args) => {
          if (['delete', 'insert', 'upsert', 'update'].includes(method)) {
            query.action = method;
            query.value = args[0];
          }
          if (method === 'select') {
            query.columns = args[0];
            query.exact = args[1]?.count === 'exact';
          }
          if (method === 'order')
            (query.orders ??= []).push({ column: args[0], ascending: args[1]?.ascending ?? true });
          if (method === 'maybeSingle') query.single = true;
          if (method === 'eq') query.filters = { ...query.filters, [args[0]]: args[1] };
          if (method === 'in') query.in = { column: args[0], values: Array.from(args[1]) };
          if (method === 'range') query.range = Array.from(args);
          return builder;
        };
      return builder;
    },
    rpc(name, args) {
      return dispatch(
        name === 'place_order'
          ? {
              rpc: name,
              table: 'orders',
              action: 'insert',
              value: args.p_order,
              requestId: args.p_request_id,
            }
          : name === 'admin_set_site'
            ? { rpc: name, table: 'site', action: 'patch', key: args.p_key, value: args.p_value }
            : name === 'admin_claim_media_cleanup'
              ? { rpc: name, paths: Array.from(args.p_paths) }
              : { rpc: name, table: args.p_table, action: 'delete' },
      );
    },
    auth: {
      getSession: () => new Promise(() => {}),
      onAuthStateChange() {},
      signOut: async () => ({ error: null }),
    },
    storage: {
      from: () => ({
        remove: (paths) => {
          calls.push({ action: 'removeMedia', paths: Array.from(paths) });
          return removeMedia
            ? removeMedia(paths)
            : Promise.resolve({ data: Array.from(paths, (name) => ({ name })), error: null });
        },
        upload: (name, file) => (upload ? upload(name, file) : Promise.resolve({ error: null })),
        getPublicUrl: (name) => ({ data: { publicUrl: media.replace('photo.webp', name) } }),
      }),
    },
  };
  const context = {
    document,
    location: { hash: '#/' },
    matchMedia: () => ({ matches: reducedMotion, addEventListener() {} }),
    IntersectionObserver: class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
    localStorage: {
      getItem: (k) => storage.get(k) ?? null,
      setItem: (k, v) => storage.set(k, v),
      removeItem: (k) => storage.delete(k),
    },
    FormData: class extends Map {
      constructor(form) {
        super(form.entries);
      }
    },
    setTimeout: (fn, ms) => {
      timers.push({ fn, ms });
      return timers.length;
    },
    clearTimeout: (id) => {
      if (timers[id - 1]) timers[id - 1].cleared = true;
    },
    addEventListener(type, fn) {
      (windowEvents[type] ??= []).push(fn);
    },
    scrollTo() {},
    navigator: { locks },
    crypto: webcrypto,
    TextEncoder,
    URL,
    console: { error() {} },
    X_CONFIG: configured
      ? { SUPABASE_URL: 'https://example.invalid', SUPABASE_ANON_KEY: 'test-placeholder' }
      : {},
  };
  context.window = context;
  if (missingConfig) delete context.X_CONFIG;
  if (sdk)
    context.supabase = {
      createClient: () => {
        if (clientError) throw new Error('Invalid configuration');
        return backend;
      },
    };
  const marker = source.search(/\n[ \t]*\}\);\s*$/);
  vm.runInNewContext(
    source.slice(0, marker) +
      '\nglobalThis.evaluate = expression => eval(expression);' +
      source.slice(marker),
    context,
    { timeout: 1000 },
  );
  document.events.DOMContentLoaded[0]();
  const emitWindow = async (type, event) => {
    for (const fn of windowEvents[type] || []) await fn(event);
  };
  return {
    evaluate: context.evaluate,
    storage,
    calls,
    timers,
    elements,
    context,
    Element,
    emitWindow,
  };
}

function videoFixture() {
  const app = boot(),
    film = app.elements.get('#film'),
    observers = [],
    operations = [];
  app.evaluate('setVideo(null)');
  film.children = [];
  const create = app.context.document.createElement;
  app.context.document.createElement = (tag) => {
    const node = create(tag);
    if (tag.toLowerCase() === 'video')
      Object.assign(node, {
        load() {
          operations.push({ node, action: 'load', src: this.src || null });
        },
        play() {
          operations.push({ node, action: 'play' });
          return Promise.resolve();
        },
        pause() {
          operations.push({ node, action: 'pause' });
        },
        removeAttribute(name) {
          delete this[name];
        },
        remove() {
          film.children = film.children.filter((child) => child !== this);
        },
      });
    return node;
  };
  app.context.IntersectionObserver = class {
    constructor(callback) {
      this.callback = callback;
      observers.push(this);
    }
    observe() {}
    disconnect() {
      this.disconnected = true;
    }
  };
  return {
    ...app,
    film,
    observers,
    operations,
    setVideo(src) {
      app.evaluate(`setVideo(${JSON.stringify(src)})`);
      return film.children.at(-1);
    },
    intersect(observer = observers.at(-1)) {
      observer.callback([{ isIntersecting: true }], observer);
    },
  };
}

test('inline JavaScript compiles', () => {
  new vm.Script(source);
});

test('callbacks queued by an old video cannot alter or restart its replacement', async () => {
  const app = videoFixture(),
    old = app.setVideo('https://example.invalid/old.mp4');
  app.intersect();
  await old.emit('error');
  const retry = app.timers.find((timer) => timer.ms === 1200),
    oldObserver = app.observers.at(-1);
  const current = app.setVideo('https://example.invalid/current.mp4');
  app.intersect();
  await current.emit('loadeddata');
  assert.equal(retry.cleared, true);
  assert.equal(oldObserver.disconnected, true);
  const oldOperations = app.operations.filter((operation) => operation.node === old).length;
  await old.emit('loadeddata');
  await old.emit('canplay');
  for (let i = 0; i < 4; i++) await old.emit('error');
  retry.fn();
  app.intersect(oldObserver);
  assert.equal(app.evaluate('curV'), 'https://example.invalid/current.mp4');
  assert.equal(app.film.classList.contains('real'), true);
  assert.equal(current.classList.contains('on'), true);
  assert.deepEqual(app.film.children, [current]);
  assert.equal(app.operations.filter((operation) => operation.node === old).length, oldOperations);
});

test('a replaced observer and loadeddata cannot reveal an unloaded current video', async () => {
  const app = videoFixture(),
    old = app.setVideo('https://example.invalid/never-visible.mp4'),
    observer = app.observers.at(-1);
  const current = app.setVideo('https://example.invalid/next.mp4');
  const oldOperations = app.operations.filter((operation) => operation.node === old).length;
  assert.equal(observer.disconnected, true);
  app.intersect(observer);
  await old.emit('loadeddata');
  assert.equal(app.operations.filter((operation) => operation.node === old).length, oldOperations);
  assert.equal(app.film.classList.contains('real'), false);
  assert.equal(current.classList.contains('on'), false);
  app.intersect();
  await current.emit('canplay');
  await current.emit('loadeddata');
  assert.equal(app.film.classList.contains('real'), true);
  assert.equal(current.classList.contains('on'), true);
});

test('clearing the video cancels retries and leaves old callbacks inactive', async () => {
  const app = videoFixture(),
    old = app.setVideo('https://example.invalid/old.mp4');
  app.intersect();
  await old.emit('error');
  const retry = app.timers.find((timer) => timer.ms === 1200),
    observer = app.observers.at(-1);
  app.setVideo(null);
  const oldOperations = app.operations.filter((operation) => operation.node === old).length;
  retry.fn();
  app.intersect(observer);
  await old.emit('loadeddata');
  await old.emit('canplay');
  await old.emit('error');
  assert.equal(retry.cleared, true);
  assert.equal(observer.disconnected, true);
  assert.equal(app.evaluate('curV'), null);
  assert.deepEqual(app.film.children, []);
  assert.equal(app.film.classList.contains('real'), false);
  assert.equal(app.operations.filter((operation) => operation.node === old).length, oldOperations);
});

test('the current video retries normally and selecting its same source preserves it', async () => {
  const app = videoFixture(),
    current = app.setVideo('https://example.invalid/current.mp4');
  app.intersect();
  await current.emit('error');
  const retry = app.timers.find((timer) => timer.ms === 1200),
    before = app.operations.length;
  assert.equal(app.setVideo('https://example.invalid/current.mp4'), current);
  assert.notEqual(retry.cleared, true);
  assert.equal(app.observers.length, 1);
  retry.fn();
  assert.ok(
    app.operations
      .slice(before)
      .some(
        (operation) =>
          operation.action === 'load' && operation.src === 'https://example.invalid/current.mp4',
      ),
  );
  await current.emit('canplay');
  await current.emit('loadeddata');
  assert.equal(app.evaluate('curV'), 'https://example.invalid/current.mp4');
  assert.equal(app.film.classList.contains('real'), true);
  assert.ok(
    app.operations.some((operation) => operation.node === current && operation.action === 'play'),
  );
});

test('duplicate video errors share one retry and the third failed retry ends playback', async () => {
  const app = videoFixture(),
    src = 'https://example.invalid/current.mp4',
    current = app.setVideo(src);
  app.intersect();
  await current.emit('loadeddata');
  await current.emit('error');
  await current.emit('error');
  assert.equal(app.timers.filter((timer) => timer.ms === 1200).length, 1);
  for (const delay of [1200, 2400, 3600]) {
    const retry = app.timers.find((timer) => timer.ms === delay);
    assert.ok(retry);
    retry.fn();
    await current.emit('error');
  }
  assert.equal(app.evaluate('curV'), null);
  assert.deepEqual(app.film.children, []);
  assert.equal(app.film.classList.contains('real'), false);
  const operations = app.operations.length;
  await current.emit('loadeddata');
  await current.emit('canplay');
  await current.emit('error');
  assert.equal(app.operations.length, operations);
  assert.equal(app.film.classList.contains('real'), false);
  assert.notEqual(app.setVideo(src), current);
  assert.equal(app.evaluate('curV'), src);
});

for (const options of [{ sdk: false }, { clientError: true }]) {
  test(`backend unavailable preserves saved cart (${JSON.stringify(options)})`, () => {
    const cart = [{ id: 'live', z: 'M', q: 1 }];
    const app = boot({ ...options, stored: { x_cart: JSON.stringify(cart) } });
    assert.deepEqual(JSON.parse(app.storage.get('x_cart')), cart);
    assert.equal(app.evaluate('LOADERR'), true);
    assert.equal(app.evaluate('ITEMS.length'), 0);
  });
}

test('refresh preserves cart entries omitted from a partial catalogue response', async () => {
  const saved = [
    { id: 'live', z: 'M', q: 1 },
    { id: 'beyond-first-page', z: 'M', q: 1 },
  ];
  const app = boot({ stored: { x_cart: JSON.stringify(saved) } });
  app.evaluate(`LOADED=true;ITEMS=[${JSON.stringify(product)}]`);
  app.elements.get('#checkout').hidden = false;
  await app.evaluate('refresh()');
  assert.equal(app.evaluate('cart.length'), 2);
  assert.deepEqual(JSON.parse(app.storage.get('x_cart')), saved);
});

test('network failure during refresh preserves unknown cart entries', async () => {
  const app = boot({
    request: () => {
      throw new Error('offline');
    },
  });
  app.evaluate(`LOADED=true;ITEMS=[${JSON.stringify(product)}];cart=[{id:'deleted',z:'M',q:1}];`);
  await app.evaluate('loadAll()');
  assert.equal(app.evaluate('LOADERR'), true);
  assert.equal(app.evaluate('cart.length'), 1);
});

test('catalogue loading follows short server pages until the exact total is loaded', async () => {
  const rows = [product, { ...product, id: 'second' }, { ...product, id: 'third' }];
  const app = boot({
    request: (q) => {
      if (q.table === 'products') {
        const start = q.range?.[0] || 0;
        return { data: rows.slice(start, start + 2), count: rows.length, error: null };
      }
      return { data: q.single ? null : [], error: null };
    },
  });
  await app.evaluate('loadAll()');
  assert.equal(app.evaluate('LOADERR'), false);
  assert.deepEqual(JSON.parse(app.evaluate('JSON.stringify(ALL.map(row=>row.id))')), [
    'live',
    'second',
    'third',
  ]);
  const pages = app.calls.filter((q) => q.table === 'products');
  assert.deepEqual(
    pages.map((q) => q.range[0]),
    [0, 2],
  );
  assert.ok(pages.every((q) => q.exact));
});

for (const problem of ['failed-page', 'empty-page', 'changed-count', 'duplicate-row'])
  test(`an incomplete catalogue never prunes the saved cart (${problem})`, async () => {
    const saved = [{ id: 'third', z: 'M', q: 1 }],
      app = boot({
        stored: { x_cart: JSON.stringify(saved) },
        request: (q) => {
          if (q.table === 'products') {
            if (!q.range?.[0]) return { data: [product], count: 2, error: null };
            if (problem === 'failed-page')
              return { data: null, count: null, error: new Error('Fixture second page failed') };
            if (problem === 'empty-page') return { data: [], count: 2, error: null };
            if (problem === 'changed-count')
              return { data: [{ ...product, id: 'third' }], count: 3, error: null };
            return { data: [product], count: 2, error: null };
          }
          return { data: q.single ? null : [], error: null };
        },
      });
    await app.evaluate('loadAll()');
    assert.equal(app.evaluate('LOADERR'), true);
    assert.deepEqual(savedItems(app.storage), saved);
    assert.equal(app.evaluate('cart.length'), 1);
  });

test('admin orders load all 1001 rows through short server pages in a stable order', async () => {
  const rows = Array.from({ length: 1001 }, (_, index) => ({
    id: 'order-' + String(index).padStart(4, '0'),
    no: 'ORDER-' + index,
    ts: Math.floor((1000 - index) / 2),
    status: 'baru',
    items: [],
    info: {},
  }));
  const app = boot({
    request: (q) => {
      if (q.table === 'orders') {
        const sorted = rows
          .slice()
          .reverse()
          .sort((a, b) => {
            for (const { column, ascending } of q.orders || []) {
              if (a[column] !== b[column])
                return (a[column] < b[column] ? -1 : 1) * (ascending ? 1 : -1);
            }
            return 0;
          });
        const start = q.range?.[0] || 0,
          end = Math.min((q.range?.[1] ?? 999) + 1, start + 400);
        return { data: sorted.slice(start, end), count: rows.length, error: null };
      }
      return { data: q.single ? null : [], error: null };
    },
  });
  app.evaluate("CAN=true;AT='pesanan'");
  await app.evaluate('loadAll()');
  assert.equal(app.evaluate('ORDERSERR'), false);
  assert.deepEqual(
    JSON.parse(app.evaluate('JSON.stringify(ORDERS.map(row=>row.id))')),
    rows.map((row) => row.id),
  );
  const reads = app.calls.filter((q) => q.table === 'orders');
  assert.deepEqual(
    reads.map((q) => q.range[0]),
    [0, 400, 800],
  );
  assert.ok(reads.every((q) => q.exact));
  assert.ok(
    reads.every(
      (q) =>
        JSON.stringify(q.orders) ===
        JSON.stringify([
          { column: 'ts', ascending: false },
          { column: 'id', ascending: true },
        ]),
    ),
  );
  assert.match(app.evaluate('ORDERS_SHOWN=1000;listO()'), /data-a="moreO"/);
  const more = new app.Element();
  more.dataset.a = 'moreO';
  await app.elements.get('#admin').emit('click', more);
  assert.match(app.elements.get('#admin').innerHTML, /ORDER-1000/);
  assert.doesNotMatch(app.elements.get('#admin').innerHTML, /data-a="moreO"/);
  assert.match(app.evaluate("CA='orders';listO()"), /Hapus semua 1001 data ini/);
});

for (const problem of ['failed-page', 'empty-page', 'changed-count', 'duplicate-row'])
  test(`an incomplete orders response shows an error without partial actions (${problem})`, async () => {
    const app = boot({
      request: (q) => {
        if (q.table === 'orders') {
          if (!q.range?.[0]) return { data: [{ id: 'first', no: 'FIRST' }], count: 2, error: null };
          if (problem === 'failed-page')
            return { data: null, count: null, error: new Error('Fixture second page failed') };
          if (problem === 'empty-page') return { data: [], count: 2, error: null };
          if (problem === 'changed-count')
            return { data: [{ id: 'second', no: 'SECOND' }], count: 3, error: null };
          return { data: [{ id: 'first', no: 'FIRST' }], count: 2, error: null };
        }
        return { data: q.single ? null : [], error: null };
      },
    });
    app.evaluate("CAN=true;AT='pesanan';ORDERS=[{id:'old'}];CA='orders'");
    await app.evaluate('loadAll()');
    assert.equal(app.evaluate('ORDERSERR'), true);
    assert.equal(app.evaluate('ORDERS.length'), 0);
    const rendered = app.evaluate('listO()');
    assert.match(rendered, /role="alert".*Gagal memuat seluruh pesanan/);
    assert.doesNotMatch(rendered, /Belum ada pesanan|data-a="(?:delask|delall|moreO)"|data-st=/);
  });

test('a genuine empty orders response remains distinct from a failed load', async () => {
  const app = boot();
  app.evaluate('CAN=true');
  await app.evaluate('loadAll()');
  assert.equal(app.evaluate('ORDERSERR'), false);
  assert.match(app.evaluate('listO()'), /Belum ada pesanan/);
});

test('older data request cannot overwrite newer orders', async () => {
  const first = deferred(),
    second = deferred();
  let orderReads = 0;
  const app = boot({
    request: ({ table }) => {
      if (table === 'orders') return (++orderReads === 1 ? first : second).promise;
      return { data: table === 'products' ? [product] : [], error: null };
    },
  });
  app.evaluate('CAN=true');
  const older = app.evaluate('loadAll()');
  while (orderReads < 1) await new Promise((r) => setImmediate(r));
  const newer = app.evaluate('loadAll()');
  while (orderReads < 2) await new Promise((r) => setImmediate(r));
  second.resolve({ data: [{ no: 'newer' }], error: null });
  await newer;
  first.resolve({ data: [{ no: 'older' }], error: null });
  await older;
  assert.equal(app.evaluate('ORDERS[0].no'), 'newer');
});

test('data refresh cancels a pending render with an outdated product snapshot', () => {
  const app = boot({ reducedMotion: false });
  app.context.location.hash = '#/p/live';
  app.evaluate('route()');
  app.evaluate(`ITEMS=[${JSON.stringify(product)}];route(true)`);
  for (const timer of app.timers.filter((t) => t.ms === 180)) timer.fn();
  assert.match(app.elements.get('#pdp').innerHTML, /Produk uji/);
  assert.doesNotMatch(app.elements.get('#pdp').innerHTML, /Produk tidak ditemukan/);
});

test('refresh during navigation to checkout renders the checkout form', () => {
  const app = boot({ reducedMotion: false });
  app.context.location.hash = '#/checkout';
  app.evaluate('route()');
  app.evaluate(
    `LOADED=true;ITEMS=[${JSON.stringify(product)}];cart=[{id:'live',z:'M',q:1}];refresh()`,
  );
  for (const timer of app.timers.filter((t) => t.ms === 180)) timer.fn();
  assert.equal(app.elements.get('#checkout').hidden, false);
  assert.match(app.elements.get('#checkout').innerHTML, /<form id="f1"/);
});

test('failed archive load shows an error instead of demo products', async () => {
  const app = boot({
    request: ({ table }) => ({
      data: table === 'products' ? [product] : null,
      error: table === 'archive' ? new Error('offline') : null,
    }),
  });
  await app.evaluate('loadAll();');
  app.evaluate("renderKr('pria')");
  assert.match(app.elements.get('#kr').innerHTML, /Gagal memuat arsip/);
  assert.doesNotMatch(app.elements.get('#kr').innerHTML, /Habis terjual/);
});

test('unconfigured storefront clearly labels demo catalogue and archive', () => {
  const app = boot({ configured: false });
  app.evaluate("renderShop();renderKr('pria')");
  assert.match(app.elements.get('#shop').innerHTML, /katalog contoh/);
  assert.match(app.elements.get('#kr').innerHTML, /arsip contoh/);
});

test('signing out clears previously loaded admin orders', async () => {
  const app = boot();
  app.evaluate("ORDERS=[{no:'previous-session'}];CAN=false");
  await app.evaluate('loadAll()');
  assert.equal(app.evaluate('ORDERS.length'), 0);
  assert.equal(
    app.calls.some((x) => x.table === 'orders'),
    false,
  );
});

for (const action of ['del', 'delall'])
  for (const succeeds of [false, true]) {
    test(`${action}: media reference checks follow a successful database deletion and never remove files (${succeeds})`, async () => {
      const app = boot({
        request: ({ table, action }) => ({
          data: table === 'products' ? [product] : [],
          error: action === 'delete' && !succeeds ? new Error('delete refused') : null,
        }),
      });
      app.evaluate(
        `CAN=true;LOADED=true;ALL=[${JSON.stringify({ ...product, img: media })}];CD='live'`,
      );
      const target = new app.Element();
      target.dataset = { a: action, id: 'live', k: 'products' };
      await app.elements.get('#admin').emit('click', target);
      const deleted = app.calls.findIndex((x) => x.action === 'delete');
      const cleaned = app.calls.findIndex((x) => x.action === 'removeMedia');
      assert.ok(deleted >= 0);
      const checked = app.calls.findIndex((x) => x.exact);
      assert.equal(cleaned, -1);
      if (succeeds) assert.ok(checked > deleted);
      else assert.equal(checked, -1);
    });
  }

test('checkout draft is saved while typing and survives a reload', async () => {
  const app = boot();
  const form = new app.Element('f1');
  form.entries = [
    ['email', 'customer@example.invalid'],
    ['ln', 'Pembeli uji'],
    ['country', 'Indonesia'],
    ['prov', 'Bali'],
  ];
  const input = new app.Element();
  input.form = form;
  input.name = 'email';
  input.value = 'customer@example.invalid';
  await app.elements.get('#checkout').emit('input', input);
  const draft = app.storage.get('x_co');
  assert.ok(draft);
  const reloaded = boot({ stored: { x_co: draft } });
  assert.equal(reloaded.evaluate('info.email'), 'customer@example.invalid');
  assert.equal(reloaded.evaluate('info.news'), false);
});

test('country change updates address controls and clears previous region', async () => {
  const app = boot();
  app.evaluate(`LOADED=true;cart=[{id:'live',z:'M',q:1}];info={country:'Indonesia',prov:'Bali'}`);
  const form = new app.Element('f1');
  const region = { value: 'Bali' };
  Object.defineProperty(form, 'entries', {
    get: () => [
      ['country', 'Singapura'],
      ['prov', region.value],
    ],
  });
  form.querySelector = () => region;
  app.elements.set('#f1', form);
  const input = new app.Element();
  input.form = form;
  input.name = 'country';
  input.value = 'Singapura';
  await app.elements.get('#checkout').emit('change', input);
  assert.equal(app.evaluate('info.country'), 'Singapura');
  assert.equal(app.evaluate('info.prov'), '');
  const view = app.elements.get('#checkout').innerHTML;
  assert.match(view, /<input name="prov"/);
  assert.match(view, /pattern="\[0-9\]\{6\}"/);
  assert.equal(JSON.parse(app.storage.get('x_co')).info.prov, '');
});

test('payment selection is retained when the page reloads', async () => {
  const app = boot();
  const input = new app.Element();
  input.name = 'pay';
  input.value = 'QRIS';
  await app.elements.get('#checkout').emit('change', input);
  assert.equal(JSON.parse(app.storage.get('x_co')).info.pay, 'QRIS');
});

test('payment details appear on the receipt only when complete and are escaped', () => {
  const app = boot();
  const receipt = (profile, deadline = null) =>
    app.evaluate(
      `identity=${JSON.stringify({ name: 'Toko Uji', ...profile })};step=4;onlineReceipt=false;orderNo='X-UJI';orderTotal=260000;holdDeadline=${JSON.stringify(deadline)};leftHTML()`,
    );
  const bank = { bank_name: 'BANK <b>', bank_number: '1234567890', bank_holder: 'Toko Uji' };
  const shown = receipt({ ...bank, qris_url: 'https://media.example.invalid/q.webp' });
  assert.match(shown, /BANK &lt;b&gt;/);
  assert.match(shown, /data-copy="1234567890"/);
  assert.match(shown, /260\.000/);
  assert.match(shown, /src="https:\/\/media\.example\.invalid\/q\.webp"/);
  assert.doesNotMatch(shown, /tunggu instruksi/);
  for (const hidden of [
    receipt({ ...bank, bank_holder: null }),
    receipt({ qris_url: 'javascript:alert(1)' }),
    receipt(bank, '2020-01-01T00:00:00Z'),
  ]) {
    assert.doesNotMatch(hidden, /Cara membayar|1234567890|javascript:/);
    assert.match(hidden, /260\.000/);
    assert.match(hidden, /tunggu instruksi/);
  }
});

for (const succeeds of [true, false])
  test(`checkout handles a saved or rejected order (${succeeds})`, async () => {
    const app = boot({
      request: ({ table, action }) => ({
        data: table === 'products' ? [product] : [],
        error:
          table === 'orders' && action === 'insert' && !succeeds
            ? { message: 'insert refused', code: 'P0001' }
            : null,
      }),
    });
    app.evaluate(`LOADED=true;ITEMS=[${JSON.stringify(product)}];cart=[{id:'live',z:'M',q:2}]`);
    app.storage.set('x_cart', app.evaluate('JSON.stringify(cart)'));
    const checkout = app.elements.get('#checkout');
    checkout.hidden = false;
    const contact = new app.Element('f1');
    contact.entries = [
      ['email', 'customer@example.invalid'],
      ['ln', 'Pembeli uji'],
      ['country', 'Indonesia'],
      ['address', 'Alamat uji'],
      ['city', 'Kota Denpasar'],
      ['prov', 'Bali'],
      ['zip', '12345'],
      ['phone', '0000000000'],
    ];
    await checkout.emit('submit', contact);
    assert.equal(app.evaluate('step'), 2);
    const shipping = new app.Element('f2');
    shipping.entries = [['ship', '60000']];
    await checkout.emit('submit', shipping);
    assert.equal(app.evaluate('step'), 3);
    const payment = new app.Element('f3');
    payment.entries = [['pay', 'QRIS']];
    await checkout.emit('submit', payment);
    const insert = app.calls.find((x) => x.table === 'orders' && x.action === 'insert');
    assert.equal(insert.value.total, 260000);
    assert.equal(insert.value.info.pay, 'QRIS');
    if (succeeds) {
      assert.equal(app.evaluate('step'), 4);
      assert.equal(app.evaluate('cart.length'), 0);
      assert.equal(app.evaluate('Object.keys(info).length'), 0);
      assert.match(checkout.innerHTML, /Pesanan diterima/);
      assert.equal(app.storage.has('x_co'), false);
    } else {
      assert.equal(app.evaluate('step'), 3);
      assert.equal(app.evaluate('cart.length'), 1);
      assert.equal(app.evaluate('info.email'), 'customer@example.invalid');
      assert.match(checkout.innerHTML, /Pesanan ditolak/);
    }
  });

test('order confirmation does not claim an email was sent', () => {
  const app = boot();
  app.evaluate("step=4;orderNo='TEST-ORDER'");
  assert.doesNotMatch(app.evaluate('leftHTML()'), /Konfirmasi dikirim/);
});

async function waitFor(predicate) {
  const deadline = Date.now() + 2000;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 2));
  }
  assert.fail('Expected asynchronous operation did not start');
}

function checkoutAtPayment(app) {
  app.evaluate(
    `LOADED=true;ITEMS=[${JSON.stringify(product)}];cart=[{id:'live',z:'M',q:1}];step=3;info={email:'customer@example.invalid',ln:'Pembeli uji',address:'Alamat uji',city:'Kota Denpasar',prov:'Bali',zip:'12345',phone:'0000000000',country:'Indonesia'}`,
  );
  if (!app.storage.has('x_cart')) app.storage.set('x_cart', app.evaluate('JSON.stringify(cart)'));
  app.elements.get('#checkout').hidden = false;
  const form = new app.Element('f3');
  form.entries = [['pay', 'QRIS']];
  return form;
}

for (const options of [{ missingConfig: true }, { configured: false }])
  test(`missing backend configuration preserves real cart (${JSON.stringify(options)})`, () => {
    const cart = [{ id: 'live', z: 'M', q: 1 }];
    const app = boot({ ...options, stored: { x_cart: JSON.stringify(cart) } });
    assert.deepEqual(JSON.parse(app.storage.get('x_cart')), cart);
    if (options.missingConfig) {
      assert.equal(app.evaluate('LOADERR'), true);
      assert.equal(app.evaluate('ITEMS.length'), 0);
    }
  });

test('checkout rerender cannot submit a second order while the first is pending', async () => {
  const inserts = [];
  const app = boot({
    request: (query) => {
      if (query.table === 'orders' && query.action === 'insert') {
        const gate = deferred();
        inserts.push(gate);
        return gate.promise;
      }
      return { data: query.table === 'products' ? [product] : [], error: null };
    },
  });
  const form = checkoutAtPayment(app),
    checkout = app.elements.get('#checkout');
  const first = checkout.emit('submit', form);
  await waitFor(() => inserts.length === 1);
  app.evaluate('renderCo()');
  const pendingView = checkout.innerHTML;
  const second = checkout.emit('submit', form);
  for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
  for (const gate of inserts) gate.resolve({ error: null });
  await Promise.all([first, second]);
  assert.equal(inserts.length, 1);
  assert.match(pendingView, /<button class="cbtn" disabled>Memproses…<\/button>/);
});

test('an order uses submitted quantities and preserves items added during verification', async () => {
  const verification = deferred();
  let verifying = false;
  const app = boot({
    request: (query) => {
      if (query.table === 'products') {
        verifying = true;
        return verification.promise;
      }
      return { data: null, error: null };
    },
  });
  const form = checkoutAtPayment(app);
  const pending = app.elements.get('#checkout').emit('submit', form);
  await waitFor(() => verifying);
  await app.evaluate('updateCart(rows=>rows.map(c=>({...c,q:c.q+2})))');
  verification.resolve({ data: [product], error: null });
  await pending;
  const insert = app.calls.find((x) => x.table === 'orders' && x.action === 'insert');
  assert.equal(insert.value.items[0].q, 1);
  assert.equal(insert.value.total, 125000);
  assert.equal(app.evaluate('cart[0].q'), 2);
});

test('failed verification releases the submission lock for a retry', async () => {
  let reads = 0;
  const app = boot({
    request: (query) => ({
      data: query.table === 'products' ? [product] : null,
      error: query.table === 'products' && ++reads === 1 ? new Error('offline') : null,
    }),
  });
  const form = checkoutAtPayment(app),
    checkout = app.elements.get('#checkout');
  await checkout.emit('submit', form);
  assert.match(checkout.innerHTML, /Tidak bisa memverifikasi/);
  await checkout.emit('submit', form);
  assert.equal(app.calls.filter((x) => x.table === 'orders' && x.action === 'insert').length, 1);
  assert.equal(app.evaluate('step'), 4);
});

test('changed server price is shown for review and the next submission succeeds', async () => {
  const updated = { ...product, p: 120000 };
  const app = boot({
    request: (query) => ({ data: query.table === 'products' ? [updated] : [], error: null }),
  });
  const form = checkoutAtPayment(app),
    checkout = app.elements.get('#checkout');
  await checkout.emit('submit', form);
  assert.equal(app.calls.filter((x) => x.table === 'orders' && x.action === 'insert').length, 0);
  assert.equal(app.evaluate("PM('live').p"), 120000);
  assert.match(checkout.innerHTML, /Keranjang berubah/);
  await checkout.emit('submit', form);
  const insert = app.calls.find((x) => x.table === 'orders' && x.action === 'insert');
  assert.equal(insert.value.total, 145000);
  assert.equal(app.evaluate('step'), 4);
});

for (const succeeds of [true, false])
  test(`saving product A preserves a newer edit of B (${succeeds})`, async () => {
    const gate = deferred();
    let saving = false;
    const rows = [
      { ...product, id: 'A', n: 'Produk A', img: media.replace('photo', 'A') },
      { ...product, id: 'B', n: 'Produk B', img: media.replace('photo', 'B') },
    ];
    const app = boot({
      request: (query) => {
        if (query.table === 'products' && query.action === 'update') {
          saving = true;
          return gate.promise;
        }
        return { data: query.table === 'products' ? rows : [], error: null };
      },
    });
    app.evaluate(
      `CAN=true;LOADED=true;ALL=${JSON.stringify(rows)};ED={kind:'p',id:'A',revision:'11111111-1111-4111-8111-111111111111',data:ALL[0]};PH=[ALL[0].img];PHDEL=['https://example.invalid/storage/v1/object/public/media/old-A.webp']`,
    );
    const form = new app.Element('af');
    form.entries = [
      ['n', 'Produk A'],
      ['p', '100000'],
      ['s', 'tee'],
      ['g', 'pria'],
      ['c', 'rtw'],
      ['z', 'M'],
      ['x', ''],
    ];
    const admin = app.elements.get('#admin'),
      pending = admin.emit('submit', form);
    await waitFor(() => saving);
    for (const dataset of [{ tab: 'produk' }, { a: 'edit', id: 'B' }, { a: 'phdel', k: '0' }]) {
      const button = new app.Element();
      button.dataset = dataset;
      await admin.emit('click', button);
    }
    const formB = new app.Element('af');
    app.elements.set('#af', formB);
    const currentView = admin.innerHTML;
    gate.resolve({
      data: succeeds ? { id: 'A', revision: nextRevision } : null,
      error: succeeds ? null : new Error('save refused'),
    });
    await pending;
    assert.equal(app.evaluate('ED.id'), 'B');
    assert.equal(app.evaluate('ED.data.n'), 'Produk B');
    assert.equal(app.evaluate('PHDEL[0]'), rows[1].img);
    assert.equal(admin.innerHTML, currentView);
    assert.match(
      formB.children[0].textContent,
      succeeds ? /Tersimpan: Produk A/ : /Gagal menyimpan Produk A/,
    );
    const deleted = app.calls.filter((x) => x.action === 'removeMedia').flatMap((x) => x.paths);
    assert.deepEqual(deleted, []);
  });

test('lost order response retries the immutable request after reload', async () => {
  const received = [];
  const request = (query) => {
    if (query.rpc === 'place_order') {
      received.push(query);
      if (received.length === 1) throw new Error('response lost after commit');
      return { data: { no: query.value.no }, error: null };
    }
    return { data: query.table === 'products' ? [product] : [], error: null };
  };
  const app = boot({ request }),
    form = checkoutAtPayment(app);
  await app.elements.get('#checkout').emit('submit', form);
  assert.match(app.elements.get('#checkout').innerHTML, /belum dapat dikonfirmasi/);
  assert.equal(app.evaluate('cart.length'), 1);
  const saved = Object.fromEntries(app.storage);
  const reloaded = boot({ request, stored: saved });
  reloaded.evaluate('LOADED=true;cart=[];ITEMS=[];renderCo()');
  assert.match(reloaded.elements.get('#checkout').innerHTML, /Konfirmasi ulang pesanan/);
  const retry = new reloaded.Element('f3');
  retry.entries = [['pay', 'changed']];
  await reloaded.elements.get('#checkout').emit('submit', retry);
  assert.equal(received.length, 2);
  assert.equal(received[0].requestId, received[1].requestId);
  assert.equal(JSON.stringify(received[0].value), JSON.stringify(received[1].value));
  assert.equal(reloaded.evaluate('step'), 4);
  assert.equal(reloaded.storage.has('x_order_pending'), false);
});

test('a definitive database rejection releases the saved request', async () => {
  const app = boot({
    request: (q) =>
      q.rpc
        ? { error: { code: 'P0001', message: 'ukuran tidak tersedia' } }
        : { data: [product], error: null },
  });
  await app.elements.get('#checkout').emit('submit', checkoutAtPayment(app));
  assert.equal(app.storage.has('x_order_pending'), false);
  assert.equal(app.evaluate('pendingOrder'), null);
  assert.match(app.elements.get('#checkout').innerHTML, /Pesanan ditolak/);
});

test('an incomplete RPC confirmation keeps the order for a safe retry', async () => {
  const app = boot({
    request: (q) => (q.rpc ? { data: {}, error: null } : { data: [product], error: null }),
  });
  await app.elements.get('#checkout').emit('submit', checkoutAtPayment(app));
  assert.equal(app.evaluate('step'), 3);
  assert.ok(app.storage.has('x_order_pending'));
});

test('checkout stops before sending if the request identity cannot be persisted', async () => {
  const app = boot(),
    form = checkoutAtPayment(app);
  const save = app.context.localStorage.setItem;
  app.context.localStorage.setItem = (key, value) => {
    if (key === 'x_order_pending') throw new Error('storage disabled');
    save(key, value);
  };
  await app.elements.get('#checkout').emit('submit', form);
  assert.equal(
    app.calls.some((q) => q.rpc === 'place_order'),
    false,
  );
  assert.equal(app.evaluate('pendingOrder'), null);
  assert.equal(app.evaluate('cart.length'), 1);
  assert.match(app.elements.get('#checkout').innerHTML, /Aktifkan penyimpanan situs/);
});

function editorForm(app, name = 'Produk A') {
  const form = new app.Element('af');
  form.entries = [
    ['n', name],
    ['p', '100000'],
    ['s', 'tee'],
    ['g', 'pria'],
    ['c', 'rtw'],
    ['z', 'M'],
    ['x', ''],
    ['d', 'Draft deskripsi'],
  ];
  return form;
}

for (const kind of ['p', 'a'])
  test(`stale ${kind === 'p' ? 'product' : 'archive'} editor cannot overwrite a newer price`, async () => {
    const table = kind === 'p' ? 'products' : 'archive',
      tab = kind === 'p' ? 'produk' : 'kronologi';
    let stored = {
      ...product,
      id: 'shared',
      n: 'Shared fixture',
      season: 'pria:rtw',
      hidden: false,
    };
    const initial = structuredClone(stored),
      writes = [];
    const request = (q) => {
      if (q.table === table && q.action === 'update') {
        writes.push(q);
        assert.equal(q.filters.id, 'shared');
        if (q.filters.revision !== stored.revision) return { data: null, error: null };
        stored = { ...stored, ...q.value, revision: nextRevision };
        return { data: { id: stored.id, revision: stored.revision }, error: null };
      }
      return {
        data: q.table === table ? [structuredClone(stored)] : q.single ? null : [],
        error: null,
      };
    };
    const a = boot({ request }),
      b = boot({ request });
    for (const app of [a, b]) {
      app.evaluate(
        `CAN=true;LOADED=true;AT=${JSON.stringify(tab)};${kind === 'p' ? 'ALL' : 'ARC'}=[${JSON.stringify(initial)}]`,
      );
      const edit = Object.assign(new app.Element(), { dataset: { a: 'edit', id: 'shared' } });
      await app.elements.get('#admin').emit('click', edit);
      assert.equal(app.evaluate('ED.revision'), revision);
    }
    const formA = editorForm(a, 'Shared fixture');
    formA.entries = formA.entries.map(([key, value]) => [key, key === 'p' ? '150000' : value]);
    await a.elements.get('#admin').emit('submit', formA);
    assert.equal(stored.p, 150000);
    assert.equal(stored.revision, nextRevision);
    const formB = editorForm(b, 'Changed from old draft');
    if (kind === 'p') formB.entries.push(['hidden', 'on']);
    b.elements.set('#af', formB);
    await b.elements.get('#admin').emit('submit', formB);
    assert.equal(stored.p, 150000);
    assert.equal(stored.n, 'Shared fixture');
    assert.equal(b.evaluate('ED.id'), 'shared');
    assert.equal(b.evaluate('ED.data.n'), 'Changed from old draft');
    assert.equal(b.evaluate('ED.revision'), revision);
    assert.match(formB.children[0].textContent, /Data telah berubah atau dihapus/);
    assert.equal(writes.length, 2);
    assert.ok(writes.every((q) => q.filters.revision === revision));
    assert.equal(
      [...a.calls, ...b.calls].some((q) => q.action === 'upsert'),
      false,
    );
  });

test('saving a deleted record preserves the draft and cannot recreate its row', async () => {
  const app = boot({ request: (q) => ({ data: q.action === 'update' ? null : [], error: null }) });
  app.evaluate(
    `CAN=true;ED={kind:'p',id:'deleted',revision:${JSON.stringify(revision)},data:{n:'Deleted fixture'}};PH=[]`,
  );
  const form = editorForm(app, 'Keep this draft');
  app.elements.set('#af', form);
  await app.elements.get('#admin').emit('submit', form);
  assert.equal(app.evaluate('ED.id'), 'deleted');
  assert.equal(app.evaluate('ED.data.n'), 'Keep this draft');
  const writes = app.calls.filter((q) => ['insert', 'upsert', 'update'].includes(q.action));
  assert.equal(writes.length, 1);
  assert.equal(writes[0].action, 'update');
  assert.deepEqual(writes[0].filters, { id: 'deleted', revision });
  assert.match(form.children[0].textContent, /Data telah berubah atau dihapus/);
  assert.equal(
    app.calls.some((q) => q.rpc === 'admin_claim_media_cleanup' || q.action === 'removeMedia'),
    false,
  );
});

test('a colliding new record ID is rejected instead of replacing an existing row', async () => {
  const app = boot({
    request: (q) => ({
      data: null,
      error: q.action === 'insert' ? { code: '23505', message: 'Fixture ID already exists' } : null,
    }),
  });
  app.evaluate("CAN=true;ED={kind:'p',isNew:1,id:'existing',data:{n:'New draft'}};PH=[]");
  const form = editorForm(app, 'New draft');
  app.elements.set('#af', form);
  await app.elements.get('#admin').emit('submit', form);
  const writes = app.calls.filter((q) => ['insert', 'upsert', 'update'].includes(q.action));
  assert.equal(writes.length, 1);
  assert.equal(writes[0].action, 'insert');
  assert.equal(writes[0].value.id, 'existing');
  assert.equal(writes[0].single, true);
  assert.equal(app.evaluate('ED.isNew'), 1);
  assert.match(form.children[0].textContent, /Fixture ID already exists/);
});

test('a new record uses insert and accepts its server-issued revision', async () => {
  const app = boot();
  app.evaluate("CAN=true;ED={kind:'p',isNew:1,id:'new-record',data:{n:'New record'}};PH=[]");
  const edit = app.evaluate('ED');
  await app.elements.get('#admin').emit('submit', editorForm(app, 'New record'));
  const writes = app.calls.filter((q) => ['insert', 'upsert', 'update'].includes(q.action));
  assert.equal(writes.length, 1);
  assert.equal(writes[0].action, 'insert');
  assert.equal(writes[0].value.id, 'new-record');
  assert.equal(writes[0].columns, 'id,revision');
  assert.equal(writes[0].single, true);
  assert.equal(edit.revision, revision);
  assert.equal(edit.isNew, false);
  assert.equal(app.evaluate('ED'), null);
});

for (const code of ['42703', 'PGRST204'])
  test(`missing revision column requests migration without a write fallback (${code})`, async () => {
    const app = boot({
      request: (q) => ({
        data: null,
        error: q.action === 'update' ? { code, message: 'Fixture column revision missing' } : null,
      }),
    });
    app.evaluate(
      `CAN=true;ED={kind:'p',id:'legacy',revision:${JSON.stringify(revision)},data:{n:'Legacy draft'}};PH=[]`,
    );
    const form = editorForm(app, 'Legacy draft');
    app.elements.set('#af', form);
    await app.elements.get('#admin').emit('submit', form);
    assert.equal(app.calls.filter((q) => q.action === 'update').length, 1);
    assert.equal(
      app.calls.some((q) => ['insert', 'upsert'].includes(q.action)),
      false,
    );
    assert.equal(app.evaluate('ED.id'), 'legacy');
    assert.match(form.children[0].textContent, /migrasi SQL revisi terbaru/);
  });

for (const token of [undefined, null, 0, 'invalid'])
  test(`missing revision migration fails closed (${String(token)})`, async () => {
    const app = boot();
    app.evaluate(
      `CAN=true;ED={kind:'p',id:'legacy',revision:${JSON.stringify(token) ?? 'undefined'},data:{n:'Legacy draft'}};PH=[]`,
    );
    const form = editorForm(app, 'Legacy draft');
    app.elements.set('#af', form);
    await app.elements.get('#admin').emit('submit', form);
    assert.equal(app.evaluate('ED.id'), 'legacy');
    assert.equal(
      app.calls.some((q) => ['insert', 'upsert', 'update'].includes(q.action)),
      false,
    );
    assert.match(form.children[0].textContent, /migrasi SQL revisi terbaru/);
  });

for (const reply of [
  null,
  {},
  { id: 'other', revision: nextRevision },
  { id: 'A', revision: 'invalid' },
])
  test(`invalid record save confirmation preserves the draft (${JSON.stringify(reply)})`, async () => {
    const app = boot({
      request: (q) => ({ data: q.action === 'update' ? reply : [], error: null }),
    });
    app.evaluate(
      `CAN=true;ED={kind:'p',id:'A',revision:${JSON.stringify(revision)},data:{n:'Keep draft'}};PH=[]`,
    );
    const form = editorForm(app, 'Keep draft');
    app.elements.set('#af', form);
    await app.elements.get('#admin').emit('submit', form);
    assert.equal(app.evaluate('ED.id'), 'A');
    assert.equal(app.evaluate('ED.revision'), revision);
    assert.match(
      form.children[0].textContent,
      reply === null
        ? /Data telah berubah atau dihapus/
        : /Konfirmasi penyimpanan produk tidak valid/,
    );
    assert.equal(
      app.calls.some((q) => q.rpc === 'admin_claim_media_cleanup' || q.action === 'removeMedia'),
      false,
    );
  });

test('a photo batch remains attached to editor A after opening B', async () => {
  const gate = deferred(),
    files = [];
  const app = boot({
    upload: (name, file) => {
      files.push(file.name);
      return files.length === 1 ? gate.promise : Promise.resolve({ error: null });
    },
  });
  app.evaluate(
    `CAN=true;ALL=[{id:'B',n:'Produk B',p:100000,s:'tee'}];ED={kind:'p',id:'A',data:{n:'Produk A'}};PH=[];globalThis.originalPhotos=PH`,
  );
  const input = new app.Element('pf');
  input.files = [
    { name: 'one.mp4', type: 'video/mp4', size: 1 },
    { name: 'two.mp4', type: 'video/mp4', size: 1 },
  ];
  const pending = app.elements.get('#admin').emit('change', input);
  await waitFor(() => files.length === 1);
  const button = new app.Element();
  button.dataset = { a: 'edit', id: 'B' };
  await app.elements.get('#admin').emit('click', button);
  gate.resolve({ error: null });
  await pending;
  assert.equal(app.evaluate('ED.id'), 'B');
  assert.equal(app.evaluate('PH.length'), 0);
  assert.equal(app.evaluate('originalPhotos.length'), 2);
  assert.deepEqual(files, ['one.mp4', 'two.mp4']);
});

test('saving locks the current fieldset and rejects duplicate submits', async () => {
  const gate = deferred();
  let writes = 0;
  const app = boot({
    request: (q) => {
      if (q.table === 'products' && q.action === 'update') {
        writes++;
        return gate.promise;
      }
      return { data: [], error: null };
    },
  });
  app.evaluate(
    "CAN=true;ED={kind:'p',id:'A',revision:'11111111-1111-4111-8111-111111111111',data:{n:'Produk A'}};PH=[]",
  );
  const fields = new app.Element();
  app.elements.set('#af fieldset', fields);
  const form = editorForm(app),
    admin = app.elements.get('#admin');
  const pending = admin.emit('submit', form);
  await waitFor(() => writes === 1);
  assert.equal(fields.disabled, true);
  assert.match(app.evaluate('formHTML()'), /<fieldset[^>]* disabled>/);
  await admin.emit('submit', form);
  assert.equal(writes, 1);
  gate.resolve({ data: { id: 'A', revision: nextRevision }, error: null });
  await pending;
  assert.equal(app.evaluate('ED'), null);
});

for (const succeeds of [true, false])
  test(`order status updates its cache or rolls back (${succeeds})`, async () => {
    const app = boot({
      request: (q) => ({
        data: [],
        error: q.action === 'update' && !succeeds ? new Error('update refused') : null,
      }),
    });
    app.evaluate("CAN=true;ORDERS=[{id:'order-1',no:'TEST',status:'baru',items:[]}]");
    const input = new app.Element();
    input.dataset.st = 'order-1';
    input.value = 'dikirim';
    await app.elements.get('#admin').emit('change', input);
    assert.equal(app.evaluate('ORDERS[0].status'), succeeds ? 'dikirim' : 'baru');
    assert.equal(input.value, succeeds ? 'dikirim' : 'baru');
    assert.equal(input.disabled, false);
    assert.match(
      app.evaluate('listO()'),
      succeeds ? /<option selected>dikirim/ : /<option selected>baru/,
    );
  });

for (const owner of ['products', 'archive', 'site', 'draft'])
  test(`media used by ${owner} is preserved`, async () => {
    const app = boot({
      request: (q) => ({
        data:
          q.table === owner
            ? owner === 'site'
              ? [{ data: { heroM: media } }]
              : [{ img: media }]
            : [],
        error: null,
      }),
    });
    if (owner === 'draft') app.evaluate(`ED={kind:'p',id:'B'};PH=[${JSON.stringify(media)}]`);
    assert.equal(await app.evaluate(`cleanupMedia([${JSON.stringify(media)}])`), true);
    assert.equal(
      app.calls.some((q) => q.action === 'removeMedia'),
      false,
    );
  });

test('unreferenced media is retained when the cleanup RPC is unavailable or incomplete', async () => {
  const app = boot({ request: () => ({ data: [], error: null }) });
  assert.equal(await app.evaluate(`cleanupMedia([${JSON.stringify(media)}])`), false);
  assert.equal(
    app.calls.some((q) => q.action === 'removeMedia'),
    false,
  );
  assert.match(app.evaluate('cleanupNote(false)'), /tetap disimpan/);
});

test('only server-claimed media is removed after checking references', async () => {
  const app = boot({
    request: (q) => ({
      data: q.rpc === 'admin_claim_media_cleanup' ? { claimed: ['photo.webp'], retained: [] } : [],
      error: null,
    }),
  });
  assert.equal(await app.evaluate(`cleanupMedia([${JSON.stringify(media)}])`), true);
  const claim = app.calls.findIndex((q) => q.rpc === 'admin_claim_media_cleanup'),
    removed = app.calls.findIndex((q) => q.action === 'removeMedia');
  assert.ok(claim >= 0 && removed > claim);
  assert.deepEqual(app.calls[removed].paths, ['photo.webp']);
});

test('a server reference added after client checks prevents media deletion', async () => {
  const app = boot({
    request: (q) => ({
      data: q.rpc === 'admin_claim_media_cleanup' ? { claimed: [], retained: ['photo.webp'] } : [],
      error: null,
    }),
  });
  assert.equal(await app.evaluate(`cleanupMedia([${JSON.stringify(media)}])`), false);
  assert.equal(
    app.calls.some((q) => q.action === 'removeMedia'),
    false,
  );
});

for (const reply of [
  null,
  {},
  { claimed: ['other.webp'], retained: [] },
  { claimed: ['photo.webp', 'photo.webp'], retained: [] },
  { claimed: ['photo.webp'], retained: ['photo.webp'] },
])
  test(`invalid cleanup claims never delete files (${JSON.stringify(reply)})`, async () => {
    const app = boot({
      request: (q) => ({ data: q.rpc === 'admin_claim_media_cleanup' ? reply : [], error: null }),
    });
    assert.equal(await app.evaluate(`cleanupMedia([${JSON.stringify(media)}])`), false);
    assert.equal(
      app.calls.some((q) => q.action === 'removeMedia'),
      false,
    );
  });

test('missing media migration retains files with a setup notice', async () => {
  const app = boot({
    request: (q) => ({
      data: [],
      error:
        q.rpc === 'admin_claim_media_cleanup'
          ? { code: 'PGRST202', message: 'function missing' }
          : null,
    }),
  });
  assert.equal(await app.evaluate(`cleanupMedia([${JSON.stringify(media)}])`), false);
  assert.equal(
    app.calls.some((q) => q.action === 'removeMedia'),
    false,
  );
  assert.match(app.evaluate('cleanupNote(false)'), /migrasi SQL media/);
});

test('a failed Storage deletion can retry the same server claim', async () => {
  let removals = 0;
  const app = boot({
    request: (q) => ({
      data: q.rpc === 'admin_claim_media_cleanup' ? { claimed: ['photo.webp'], retained: [] } : [],
      error: null,
    }),
    removeMedia: () =>
      ++removals === 1
        ? { data: null, error: new Error('fixture deletion failed') }
        : { data: [{ name: 'photo.webp' }], error: null },
  });
  assert.equal(await app.evaluate(`cleanupMedia([${JSON.stringify(media)}])`), false);
  assert.equal(await app.evaluate(`cleanupMedia([${JSON.stringify(media)}])`), true);
  assert.equal(app.calls.filter((q) => q.rpc === 'admin_claim_media_cleanup').length, 2);
  assert.equal(removals, 2);
});

test('an empty Storage confirmation does not report cleanup success', async () => {
  const app = boot({
    request: (q) => ({
      data: q.rpc === 'admin_claim_media_cleanup' ? { claimed: ['photo.webp'], retained: [] } : [],
      error: null,
    }),
    removeMedia: () => ({ data: [], error: null }),
  });
  assert.equal(await app.evaluate(`cleanupMedia([${JSON.stringify(media)}])`), false);
});

test('a cleanup claim returned after switching sessions never removes media', async () => {
  const gate = deferred();
  let claiming = false;
  const app = boot({
    request: (q) => {
      if (q.rpc === 'admin_claim_media_cleanup') {
        claiming = true;
        return gate.promise;
      }
      return { data: [], error: null };
    },
  });
  app.evaluate("setSession({user:{id:'admin-A'}})");
  const pending = app.evaluate(`cleanupMedia([${JSON.stringify(media)}])`);
  await waitFor(() => claiming);
  app.evaluate("setSession({user:{id:'admin-B'}})");
  gate.resolve({ data: { claimed: ['photo.webp'], retained: [] }, error: null });
  assert.equal(await pending, false);
  assert.equal(
    app.calls.some((q) => q.action === 'removeMedia'),
    false,
  );
});

test('large media cleanup uses bounded claims and confirms each batch', async () => {
  const urls = Array.from({ length: 205 }, (_, index) =>
    media.replace('photo.webp', `fixture-${index}.webp`),
  );
  const app = boot({
    request: (q) => ({
      data: q.rpc === 'admin_claim_media_cleanup' ? { claimed: q.paths, retained: [] } : [],
      error: null,
    }),
  });
  assert.equal(await app.evaluate(`cleanupMedia(${JSON.stringify(urls)})`), true);
  assert.deepEqual(
    app.calls.filter((q) => q.rpc === 'admin_claim_media_cleanup').map((q) => q.paths.length),
    [100, 100, 5],
  );
  assert.equal(
    app.calls.filter((q) => q.action === 'removeMedia').flatMap((q) => q.paths).length,
    205,
  );
});

test('product deletion claims its old media only after the database accepts the change', async () => {
  const app = boot({
    request: (q) => ({
      data: q.rpc === 'admin_claim_media_cleanup' ? { claimed: ['photo.webp'], retained: [] } : [],
      error: null,
    }),
  });
  app.evaluate(
    `CAN=true;LOADED=true;ALL=[${JSON.stringify({ ...product, img: media })}];CD='live'`,
  );
  const target = new app.Element();
  target.dataset = { a: 'del', id: 'live' };
  await app.elements.get('#admin').emit('click', target);
  const deleted = app.calls.findIndex((q) => q.action === 'delete'),
    claimed = app.calls.findIndex((q) => q.rpc === 'admin_claim_media_cleanup'),
    removed = app.calls.findIndex((q) => q.action === 'removeMedia');
  assert.ok(deleted >= 0 && claimed > deleted && removed > claimed);
});

test('a delayed cleanup snapshot cannot delete media restored by another editor', async () => {
  const gate = deferred();
  let reading = false,
    stored = { ...product, img: '' };
  const request = (q) => {
    if (q.exact && q.columns === 'img' && q.table === 'products') {
      reading = true;
      return gate.promise;
    }
    if (q.table === 'products' && q.action === 'update') {
      assert.deepEqual(q.filters, { id: 'live', revision });
      stored = { ...stored, ...q.value, revision: nextRevision };
      return { data: { id: stored.id, revision: stored.revision }, error: null };
    }
    return {
      data: q.table === 'products' ? [stored] : q.table === 'site' && q.single ? { data: {} } : [],
      error: null,
    };
  };
  const a = boot({ request }),
    b = boot({ request });
  b.evaluate(
    `CAN=true;LOADED=true;ALL=[${JSON.stringify({ ...product, img: media })}];ED={kind:'p',id:'live',revision:'11111111-1111-4111-8111-111111111111',data:ALL[0]};PH=[${JSON.stringify(media)}]`,
  );
  const cleanup = a.evaluate(`cleanupMedia([${JSON.stringify(media)}])`);
  await waitFor(() => reading);
  await b.elements.get('#admin').emit('submit', editorForm(b, 'Restored product'));
  assert.equal(stored.img, media);
  gate.resolve({ data: [], count: 0, error: null });
  assert.equal(await cleanup, false);
  assert.equal(stored.img, media);
  assert.equal(
    [...a.calls, ...b.calls].some((q) => q.action === 'removeMedia'),
    false,
  );
});

for (const problem of ['error', 'truncated'])
  test(`uncertain media references prevent cleanup (${problem})`, async () => {
    const app = boot({
      request: () => ({
        data: [],
        count: problem === 'truncated' ? 1001 : 0,
        error: problem === 'error' ? new Error('read failed') : null,
      }),
    });
    assert.equal(await app.evaluate(`cleanupMedia([${JSON.stringify(media)}])`), false);
    assert.equal(
      app.calls.some((q) => q.action === 'removeMedia'),
      false,
    );
  });

test('bulk deletion uses the atomic audit RPC and stops when it fails', async () => {
  const app = boot({
    request: (q) => ({
      data: [],
      error: q.rpc === 'admin_delete_all' ? new Error('audit refused') : null,
    }),
  });
  app.evaluate(`CAN=true;ALL=[${JSON.stringify({ ...product, img: media })}]`);
  const button = new app.Element();
  button.dataset = { a: 'delall', k: 'products' };
  await app.elements.get('#admin').emit('click', button);
  assert.equal(app.calls.filter((q) => q.rpc === 'admin_delete_all').length, 1);
  assert.equal(
    app.calls.some((q) => (q.action === 'delete' && !q.rpc) || q.action === 'removeMedia'),
    false,
  );
  assert.match(app.elements.get('#admin').innerHTML, /audit refused/);
});

test('session expiry hides the editor and restores its unsaved draft after login', async () => {
  const app = boot();
  app.elements.get('#admin').hidden = false;
  app.context.location.hash = '#/admin';
  app.evaluate(
    "setSession({user:{id:'admin-A'}});ED={kind:'p',id:'A',data:{n:'Old title'}};PH=[];ORDERS=[{id:'private'}]",
  );
  app.elements.set('#af', editorForm(app, 'Unsaved title'));
  app.evaluate('setSession(null)');
  await new Promise((r) => setImmediate(r));
  assert.equal(app.evaluate('ORDERS.length'), 0);
  assert.match(app.elements.get('#admin').innerHTML, /Masuk admin/);
  assert.doesNotMatch(app.elements.get('#admin').innerHTML, /id="af"/);
  app.evaluate("setSession({user:{id:'admin-A'}})");
  await new Promise((r) => setImmediate(r));
  assert.match(app.elements.get('#admin').innerHTML, /value="Unsaved title"/);
  assert.match(app.elements.get('#admin').innerHTML, /Draft deskripsi/);
});

test('session expiry during upload preserves the fields captured before locking', async () => {
  const gate = deferred();
  let uploading = false;
  const app = boot({
    upload: () => {
      uploading = true;
      return gate.promise;
    },
  });
  app.elements.get('#admin').hidden = false;
  app.context.location.hash = '#/admin';
  app.evaluate("setSession({user:{id:'admin-A'}});ED={kind:'p',id:'A',data:{n:'Old title'}};PH=[]");
  app.elements.set('#af', editorForm(app, 'Draft before upload'));
  const input = new app.Element('pf');
  input.files = [{ name: 'fixture.mp4', type: 'video/mp4', size: 1 }];
  const pending = app.elements.get('#admin').emit('change', input);
  await waitFor(() => uploading);
  app.evaluate('setSession(null)');
  gate.resolve({ error: null });
  await pending;
  app.evaluate("setSession({user:{id:'admin-A'}})");
  assert.match(app.elements.get('#admin').innerHTML, /value="Draft before upload"/);
  assert.equal(app.evaluate('PH.length'), 1);
});

test('real product without description never inherits sample fabric claims', () => {
  const app = boot();
  app.evaluate(`LOADED=true;ITEMS=[${JSON.stringify(product)}];renderPdp(ITEMS[0])`);
  assert.match(app.elements.get('#pdp').innerHTML, /Deskripsi belum tersedia/);
  assert.doesNotMatch(app.elements.get('#pdp').innerHTML, /240 gsm/);
});

test('product loading and connection errors are distinct from a confirmed 404', () => {
  const app = boot();
  app.context.location.hash = '#/p/missing';
  app.evaluate('LOADED=false;route()');
  assert.match(app.elements.get('#pdp').innerHTML, /Memuat/);
  app.evaluate('LOADED=true;LOADERR=true;route()');
  assert.match(app.elements.get('#pdp').innerHTML, /koneksi/);
  assert.doesNotMatch(app.elements.get('#pdp').innerHTML, /Produk tidak ditemukan/);
  app.evaluate('LOADERR=false;route()');
  assert.match(app.elements.get('#pdp').innerHTML, /Produk tidak ditemukan/);
});

for (const transition of ['direct', 'expiry', 'logout'])
  test(`admin state is cleared across identities (${transition})`, async () => {
    const app = boot();
    app.elements.get('#admin').hidden = false;
    app.context.location.hash = '#/admin';
    app.evaluate("setSession({user:{id:'admin-A'}})");
    await new Promise((r) => setImmediate(r));
    app.evaluate(
      "AT='pesanan';ED={kind:'p',id:'private-A',data:{n:'Private draft A'}};PH=['private-media-A'];PHDEL=['removed-A'];ORDERS=[{id:'order-A',no:'Private order A',items:[],info:{address:'Private address A'}}];renderAdmin()",
    );
    if (transition === 'expiry') app.evaluate('setSession(null)');
    if (transition === 'logout') {
      const out = new app.Element();
      out.dataset.a = 'out';
      await app.elements.get('#admin').emit('click', out);
      assert.equal(app.evaluate('ED'), null, 'explicit logout discards the draft');
    }
    app.evaluate("setSession({user:{id:'customer-B'}})");
    assert.equal(app.evaluate('ED'), null);
    assert.equal(app.evaluate('ORDERS.length'), 0);
    assert.equal(app.evaluate('PH.length+PHDEL.length'), 0);
    assert.doesNotMatch(app.elements.get('#admin').innerHTML, /Private (draft|order|address)/);
  });

test('an admin response from an old identity cannot repopulate the new session', async () => {
  const gate = deferred();
  let reads = 0;
  const app = boot({
    request: (q) =>
      q.table === 'orders'
        ? ++reads === 1
          ? gate.promise
          : { data: [], error: null }
        : { data: [], error: null },
  });
  app.evaluate("setSession({user:{id:'admin-A'}})");
  await waitFor(() => reads === 1);
  app.evaluate("setSession({user:{id:'customer-B'}})");
  gate.resolve({ data: [{ id: 'private-A', no: 'Private order A' }], error: null });
  await new Promise((r) => setImmediate(r));
  assert.equal(app.evaluate('ORDERS.length'), 0);
});

for (const oldFails of [false, true])
  test(`an orders page from an old identity cannot change the new session (${oldFails})`, async () => {
    const gate = deferred();
    let oldSecondPage = false;
    const app = boot({
      request: (q) => {
        if (q.table === 'orders') {
          if (app.evaluate('sessionUid') === 'admin-A') {
            if (!q.range?.[0])
              return {
                data: [{ id: 'private-first', no: 'Private first' }],
                count: 2,
                error: null,
              };
            oldSecondPage = true;
            return gate.promise;
          }
          return { data: [{ id: 'current', no: 'Current order' }], count: 1, error: null };
        }
        return { data: q.single ? null : [], error: null };
      },
    });
    app.evaluate("setSession({user:{id:'admin-A'}})");
    await waitFor(() => oldSecondPage);
    app.evaluate("setSession({user:{id:'admin-B'}})");
    await waitFor(() => app.evaluate("ORDERS[0]?.id==='current'"));
    gate.resolve(
      oldFails
        ? { data: null, error: new Error('Old identity read failed') }
        : { data: [{ id: 'private-second', no: 'Private second' }], count: 2, error: null },
    );
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(app.evaluate('ORDERS.length'), 1);
    assert.equal(app.evaluate('ORDERS[0].id'), 'current');
    assert.equal(app.evaluate('ORDERSERR'), false);
    assert.doesNotMatch(app.evaluate('listO()'), /Private/);
  });

test('a save response after switching account does not reveal the previous draft', async () => {
  const gate = deferred();
  let saving = false;
  const app = boot({
    request: (q) => {
      if (q.table === 'products' && q.action === 'update') {
        saving = true;
        return gate.promise;
      }
      return { data: [], error: null };
    },
  });
  app.elements.get('#admin').hidden = false;
  app.context.location.hash = '#/admin';
  app.evaluate(
    "setSession({user:{id:'admin-A'}});ED={kind:'p',id:'A',revision:'11111111-1111-4111-8111-111111111111',data:{n:'Private draft A'}};PH=[]",
  );
  const pending = app.elements.get('#admin').emit('submit', editorForm(app, 'Private draft A'));
  await waitFor(() => saving);
  app.evaluate("setSession({user:{id:'customer-B'}})");
  gate.resolve({ data: { id: 'A', revision: nextRevision }, error: null });
  await pending;
  assert.doesNotMatch(app.elements.get('#admin').innerHTML, /Private draft A/);
});

for (const succeeds of [true, false])
  test(`status lock survives rerenders and releases after completion (${succeeds})`, async () => {
    const gate = deferred();
    let writes = 0;
    const app = boot({
      request: (q) => {
        if (q.action === 'update') {
          writes++;
          return gate.promise;
        }
        return { data: [], error: null };
      },
    });
    app.evaluate("CAN=true;AT='pesanan';ORDERS=[{id:'order-1',no:'TEST',status:'baru',items:[]}]");
    const input = new app.Element();
    input.dataset.st = 'order-1';
    input.value = 'diproses';
    const pending = app.elements.get('#admin').emit('change', input);
    await waitFor(() => writes === 1);
    app.evaluate('renderAdmin()');
    assert.match(app.elements.get('#admin').innerHTML, /<select data-st="order-1" disabled>/);
    const second = new app.Element();
    second.dataset.st = 'order-1';
    second.value = 'dikirim';
    await app.elements.get('#admin').emit('change', second);
    assert.equal(writes, 1);
    gate.resolve({ error: succeeds ? null : new Error('update refused') });
    await pending;
    assert.equal(app.evaluate('ORDERS[0].status'), succeeds ? 'diproses' : 'baru');
    assert.doesNotMatch(app.evaluate('listO()'), /<select[^>]* disabled>/);
    second.value = 'dikirim';
    await app.elements.get('#admin').emit('change', second);
    assert.equal(writes, 2);
  });

test('a data read begun before a status update cannot restore the old status', async () => {
  const read = deferred();
  let reading = false;
  const app = boot({
    request: (q) => {
      if (q.table === 'orders' && q.action === 'select') {
        reading = true;
        return read.promise;
      }
      return { data: q.table === 'products' ? [product] : [], error: null };
    },
  });
  app.evaluate("CAN=true;ORDERS=[{id:'order-1',no:'TEST',status:'baru',items:[]}]");
  const pending = app.evaluate('loadAll()');
  await waitFor(() => reading);
  const input = new app.Element();
  input.dataset.st = 'order-1';
  input.value = 'dikirim';
  await app.elements.get('#admin').emit('change', input);
  read.resolve({ data: [{ id: 'order-1', status: 'baru' }], error: null });
  await pending;
  assert.equal(app.evaluate('ORDERS[0].status'), 'dikirim');
});

for (const firstResult of ['lost', 'success'])
  test(`two open checkout tabs share one order (${firstResult})`, async () => {
    const locks = lockManager(),
      sharedStorage = new Map(),
      gate = deferred(),
      requests = [];
    const request = (q) => {
      if (q.rpc === 'place_order') {
        requests.push(q);
        return requests.length === 1 ? gate.promise : { data: { no: q.value.no }, error: null };
      }
      return { data: q.table === 'products' ? [product] : [], error: null };
    };
    const a = boot({ locks, sharedStorage, request }),
      b = boot({ locks, sharedStorage, request });
    const fa = checkoutAtPayment(a),
      fb = checkoutAtPayment(b);
    sharedStorage.set('x_cart', JSON.stringify([{ id: 'live', z: 'M', q: 1 }]));
    const first = a.elements.get('#checkout').emit('submit', fa);
    await waitFor(() => requests.length === 1);
    const second = b.elements.get('#checkout').emit('submit', fb);
    gate.resolve(
      firstResult === 'lost'
        ? { error: { message: 'response lost' } }
        : { data: { no: requests[0].value.no }, error: null },
    );
    await Promise.all([first, second]);
    assert.equal(new Set(requests.map((q) => q.requestId)).size, 1);
    assert.equal(requests.length, firstResult === 'lost' ? 2 : 1);
    assert.equal(b.evaluate('step'), 4);
    assert.equal(b.evaluate('cart.length'), 0);
  });

test('checkout without browser locks sends no order', async () => {
  const app = boot({ locks: null });
  await app.elements.get('#checkout').emit('submit', checkoutAtPayment(app));
  assert.equal(
    app.calls.some((q) => q.rpc === 'place_order'),
    false,
  );
  assert.match(app.elements.get('#checkout').innerHTML, /browser terbaru/i);
});

test('refreshing the same authenticated identity preserves its current editor', async () => {
  const app = boot();
  app.evaluate("setSession({user:{id:'admin-A'}})");
  await new Promise((r) => setImmediate(r));
  app.evaluate("ED={kind:'p',id:'A',data:{n:'Current draft'}};ORDERS=[{id:'order-A'}]");
  const reads = app.calls.length;
  app.evaluate("setSession({user:{id:'admin-A'}})");
  assert.equal(app.evaluate('ED.data.n'), 'Current draft');
  assert.equal(app.evaluate('ORDERS.length'), 1);
  assert.equal(app.calls.length, reads);
});

test('failure to save confirmation retains the same request for a retry', async () => {
  const app = boot(),
    form = checkoutAtPayment(app),
    save = app.context.localStorage.setItem;
  app.context.localStorage.setItem = (key, value) => {
    if (key === 'x_order_result') throw new Error('quota');
    save(key, value);
  };
  await app.elements.get('#checkout').emit('submit', form);
  assert.equal(app.evaluate('step'), 3);
  assert.ok(app.storage.has('x_order_pending'));
  assert.match(app.elements.get('#checkout').innerHTML, /Konfirmasi ulang/);
  app.context.localStorage.setItem = save;
  await app.elements.get('#checkout').emit('submit', form);
  const requests = app.calls.filter((q) => q.rpc === 'place_order');
  assert.equal(requests.length, 2);
  assert.equal(requests[0].requestId, requests[1].requestId);
  assert.equal(app.evaluate('step'), 4);
});

test('media cleanup never continues under a different identity after awaiting reads', async () => {
  const gate = deferred();
  let reading = false;
  const app = boot({
    request: (q) => {
      if (q.exact && q.columns === 'img') {
        reading = true;
        return gate.promise;
      }
      return { data: [], error: null };
    },
  });
  app.evaluate("setSession({user:{id:'admin-A'}})");
  const pending = app.evaluate(`cleanupMedia([${JSON.stringify(media)}])`);
  await waitFor(() => reading);
  app.evaluate("setSession({user:{id:'customer-B'}})");
  gate.resolve({ data: [], count: 0, error: null });
  assert.equal(await pending, false);
  assert.equal(
    app.calls.some((q) => q.action === 'removeMedia'),
    false,
  );
});

const nextProduct = { ...product, id: 'next', n: 'Produk berikutnya' };
async function addProduct(app, item) {
  app.evaluate(
    `LOADED=true;ITEMS=${JSON.stringify([product, nextProduct])};pI=${JSON.stringify(item)};selZ='M'`,
  );
  const button = new app.Element('add');
  button.closest = (selector) => (selector === '#add' ? button : null);
  await app.elements.get('#pdp').onclick({ target: button });
}
function savedItems(storage) {
  const value = JSON.parse(storage.get('x_cart'));
  return Array.isArray(value) ? value : value.items;
}

test('another tab cart change updates the count and an already open drawer without rewriting storage', async () => {
  const sharedStorage = new Map(),
    a = boot({ sharedStorage }),
    b = boot({ sharedStorage });
  b.evaluate(`LOADED=true;ITEMS=${JSON.stringify([product, nextProduct])};openCart()`);
  await addProduct(a, product);
  const saved = sharedStorage.get('x_cart');
  await b.emitWindow('storage', { key: 'x_cart', storageArea: b.context.localStorage });
  assert.equal(b.elements.get('#cn').textContent, 1);
  assert.match(b.elements.get('#ditems').innerHTML, /Produk uji/);
  assert.equal(b.elements.get('#drawer').classList.contains('on'), true);
  assert.equal(sharedStorage.get('x_cart'), saved);
  sharedStorage.set(
    'x_cart',
    JSON.stringify({ items: [{ id: 'next', z: 'M', q: 2 }], appliedRequestId: 'saved-order' }),
  );
  const envelope = sharedStorage.get('x_cart');
  await b.emitWindow('storage', { key: 'x_cart', storageArea: b.context.localStorage });
  assert.equal(b.elements.get('#cn').textContent, 2);
  assert.match(b.elements.get('#ditems').innerHTML, /Produk berikutnya/);
  assert.equal(sharedStorage.get('x_cart'), envelope);
});

test('opening the cart rereads shared storage even when its event was missed', () => {
  const app = boot({ stored: { x_cart: JSON.stringify([{ id: 'live', z: 'M', q: 1 }]) } });
  app.evaluate(`LOADED=true;ITEMS=${JSON.stringify([product, nextProduct])}`);
  app.storage.set('x_cart', JSON.stringify([{ id: 'next', z: 'M', q: 3 }]));
  app.elements.get('#cartBtn').onclick();
  assert.equal(app.elements.get('#cn').textContent, 3);
  assert.match(app.elements.get('#ditems').innerHTML, /Produk berikutnya/);
});

test('cart sync ignores other storage keys and session storage', async () => {
  const app = boot({ stored: { x_cart: JSON.stringify([{ id: 'live', z: 'M', q: 1 }]) } });
  app.evaluate('LOADED=true;drawCart(false)');
  app.storage.set('x_cart', JSON.stringify([{ id: 'live', z: 'M', q: 7 }]));
  for (const event of [
    { key: 'x_co', storageArea: app.context.localStorage },
    { key: 'x_cart', storageArea: {} },
  ])
    await app.emitWindow('storage', event);
  assert.equal(app.elements.get('#cn').textContent, 1);
  assert.equal(app.evaluate('cart[0].q'), 1);
});

for (const key of ['x_cart', null])
  test(`cart removal or storage clear refreshes an open checkout (${key})`, async () => {
    const app = boot({ stored: { x_cart: JSON.stringify([{ id: 'live', z: 'M', q: 1 }]) } });
    app.evaluate(`LOADED=true;ITEMS=[${JSON.stringify(product)}];renderCo()`);
    app.elements.get('#checkout').hidden = false;
    app.storage.delete('x_cart');
    await app.emitWindow('storage', { key, storageArea: app.context.localStorage });
    assert.equal(app.elements.get('#cn').textContent, 0);
    assert.match(app.elements.get('#checkout').innerHTML, /Keranjang Anda kosong/);
    assert.equal(app.storage.has('x_cart'), false);
  });

for (const failure of ['invalid', 'blocked'])
  test(`failed cart sync preserves the displayed items and draft (${failure})`, async () => {
    const app = boot({ stored: { x_cart: JSON.stringify([{ id: 'live', z: 'M', q: 1 }]) } });
    app.evaluate(
      `LOADED=true;ITEMS=[${JSON.stringify(product)}];info={ln:'Draft pembeli'};drawCart(false)`,
    );
    app.storage.set('x_cart', '{invalid');
    const read = app.context.localStorage.getItem;
    if (failure === 'blocked')
      app.context.localStorage.getItem = () => {
        throw new Error('storage blocked');
      };
    await app.emitWindow('storage', { key: 'x_cart', storageArea: app.context.localStorage });
    app.elements.get('#cartBtn').onclick();
    app.context.localStorage.getItem = read;
    assert.equal(app.evaluate('cart[0].q'), 1);
    assert.equal(app.evaluate('info.ln'), 'Draft pembeli');
    assert.equal(app.elements.get('#cn').textContent, 1);
    assert.equal(app.storage.get('x_cart'), '{invalid');
  });

test('a cart storage event preserves unsaved checkout fields while updating its total', async () => {
  const app = boot({ stored: { x_cart: JSON.stringify([{ id: 'live', z: 'M', q: 1 }]) } });
  app.evaluate(`LOADED=true;ITEMS=[${JSON.stringify(product)}];step=1;renderCo()`);
  app.elements.get('#checkout').hidden = false;
  const form = new app.Element('f1');
  form.entries = [
    ['email', 'draft@example.invalid'],
    ['ln', 'Draft baru'],
    ['country', 'Indonesia'],
    ['prov', 'Bali'],
  ];
  app.elements.set('#f1', form);
  app.storage.set('x_cart', JSON.stringify([{ id: 'live', z: 'M', q: 2 }]));
  await app.emitWindow('storage', { key: 'x_cart', storageArea: app.context.localStorage });
  assert.equal(app.evaluate('info.ln'), 'Draft baru');
  assert.match(app.elements.get('#checkout').innerHTML, /draft@example.invalid/);
  assert.match(app.elements.get('#checkout').innerHTML, /200\.000/);
  assert.equal(JSON.parse(app.storage.get('x_co')).info.ln, 'Draft baru');
});

test('cart sync leaves a pending order identity and submitted summary immutable', async () => {
  const app = boot();
  checkoutAtPayment(app);
  const pending = {
    requestId: 'pending-order',
    order: {
      no: 'X-PENDING',
      items: [{ ...product, z: 'M', q: 1 }],
      info: { email: 'pending@example.invalid' },
      ship: 25000,
      total: 125000,
    },
  };
  app.evaluate(
    `pendingOrder=${JSON.stringify(pending)};info=pendingOrder.order.info;ITEMS=${JSON.stringify([product, nextProduct])};renderCo()`,
  );
  app.storage.set('x_cart', JSON.stringify([{ id: 'next', z: 'M', q: 4 }]));
  await app.emitWindow('storage', { key: 'x_cart', storageArea: app.context.localStorage });
  assert.deepEqual(JSON.parse(app.evaluate('JSON.stringify(pendingOrder)')), pending);
  assert.equal(app.evaluate('step'), 3);
  assert.equal(app.elements.get('#cn').textContent, 4);
  assert.match(app.elements.get('#checkout').innerHTML, /Produk uji/);
  assert.doesNotMatch(app.elements.get('#checkout').innerHTML, /Produk berikutnya/);
  assert.equal(
    app.calls.some((q) => q.rpc === 'place_order'),
    false,
  );
});

for (const change of ['quantity', 'removed'])
  test(`a cart change while checkout waits requires review (${change})`, async () => {
    const locks = lockManager(),
      sharedStorage = new Map([['x_cart', JSON.stringify([{ id: 'live', z: 'M', q: 1 }])]]),
      gate = deferred();
    const blocked = locks.request('x_checkout', () => gate.promise),
      app = boot({ locks, sharedStorage });
    const pending = app.elements.get('#checkout').emit('submit', checkoutAtPayment(app));
    await waitFor(() => app.evaluate('placingOrder'));
    if (change === 'removed') sharedStorage.delete('x_cart');
    else sharedStorage.set('x_cart', JSON.stringify([{ id: 'live', z: 'M', q: 2 }]));
    await app.emitWindow('storage', { key: 'x_cart', storageArea: app.context.localStorage });
    gate.resolve();
    await Promise.all([pending, blocked]);
    assert.equal(
      app.calls.some((q) => q.rpc === 'place_order'),
      false,
    );
    assert.equal(app.evaluate('step'), 3);
    assert.equal(
      app.evaluate('payErr'),
      'Keranjang berubah di tab lain. Periksa kembali sebelum melanjutkan.',
    );
    assert.match(app.elements.get('#checkout').innerHTML, /Keranjang berubah di tab lain/);
  });

for (const eventDuringWait of [false, true])
  test(`an already removed shared cart cannot be submitted from stale memory (event during wait: ${eventDuringWait})`, async () => {
    const locks = lockManager(),
      gate = deferred(),
      blocked = locks.request('x_checkout', () => gate.promise),
      app = boot({ locks });
    const form = checkoutAtPayment(app);
    app.storage.delete('x_cart');
    const pending = app.elements.get('#checkout').emit('submit', form);
    await waitFor(() => app.evaluate('placingOrder'));
    if (eventDuringWait)
      await app.emitWindow('storage', { key: 'x_cart', storageArea: app.context.localStorage });
    gate.resolve();
    await Promise.all([pending, blocked]);
    assert.equal(
      app.calls.some((q) => q.rpc === 'place_order'),
      false,
    );
    assert.equal(app.evaluate('pendingOrder'), null);
    assert.equal(app.evaluate('step'), 3);
    assert.equal(app.evaluate('cart.length'), 0);
    assert.equal(app.storage.has('x_cart'), false);
    assert.match(app.elements.get('#checkout').innerHTML, /Keranjang berubah di tab lain/);
  });

test('an old receipt in an already open tab cannot confirm a new purchase', async () => {
  const sharedStorage = new Map(),
    locks = lockManager(),
    orders = [];
  const request = (q) => {
    if (q.rpc === 'place_order') orders.push(q);
    return { data: q.table === 'products' ? [product, nextProduct] : null, error: null };
  };
  const a = boot({ locks, sharedStorage, request }),
    b = boot({ locks, sharedStorage, request });
  await a.elements.get('#checkout').emit('submit', checkoutAtPayment(a));
  const form = checkoutAtPayment(b);
  await addProduct(b, nextProduct);
  await b.elements.get('#checkout').emit('submit', form);
  assert.equal(orders.length, 2);
  assert.deepEqual(
    Array.from(orders[1].value.items, (i) => i.id),
    ['next'],
  );
  assert.notEqual(orders[0].requestId, orders[1].requestId);
  assert.equal(b.evaluate('step'), 4);
  assert.deepEqual(savedItems(sharedStorage), []);
});

for (const item of [product, nextProduct])
  test(`checkout preserves another tab's addition (${item.id})`, async () => {
    const sharedStorage = new Map(),
      locks = lockManager(),
      gate = deferred();
    let sending = false;
    const request = (q) => {
      if (q.rpc === 'place_order') {
        sending = true;
        return gate.promise;
      }
      return { data: q.table === 'products' ? [product, nextProduct] : null, error: null };
    };
    const a = boot({ locks, sharedStorage, request }),
      b = boot({ locks, sharedStorage, request }),
      form = checkoutAtPayment(a);
    sharedStorage.set('x_cart', JSON.stringify([{ id: 'live', z: 'M', q: 1 }]));
    const pending = a.elements.get('#checkout').emit('submit', form);
    await waitFor(() => sending);
    await addProduct(b, item);
    gate.resolve({ error: null });
    await pending;
    assert.deepEqual(savedItems(sharedStorage), [{ id: item.id, z: 'M', q: 1 }]);
    assert.equal(a.evaluate('cart[0].id'), item.id);
    b.evaluate('drawCart(false)');
    await b.evaluate('refresh()');
    assert.deepEqual(savedItems(sharedStorage), [{ id: item.id, z: 'M', q: 1 }]);
  });

test('simultaneous additions from stale tabs preserve both quantity increments', async () => {
  const sharedStorage = new Map([['x_cart', JSON.stringify([{ id: 'live', z: 'M', q: 1 }])]]),
    locks = lockManager();
  const a = boot({ locks, sharedStorage }),
    b = boot({ locks, sharedStorage });
  await Promise.all([addProduct(a, product), addProduct(b, product)]);
  assert.equal(savedItems(sharedStorage)[0].q, 3);
});

test('quantity buttons apply their delta to the current shared cart', async () => {
  const sharedStorage = new Map([['x_cart', JSON.stringify([{ id: 'live', z: 'M', q: 1 }])]]),
    locks = lockManager();
  const a = boot({ locks, sharedStorage }),
    b = boot({ locks, sharedStorage });
  a.evaluate(`LOADED=true;ITEMS=${JSON.stringify([product, nextProduct])}`);
  await addProduct(b, product);
  const button = new a.Element();
  button.dataset = { k: '0', d: '1' };
  await a.elements.get('#ditems').onclick({ target: button });
  assert.equal(savedItems(sharedStorage)[0].q, 3);
});

test('refresh never prunes a missing local product or a different tab addition', async () => {
  const app = boot({
    stored: {
      x_cart: JSON.stringify([
        { id: 'deleted', z: 'M', q: 1 },
        { id: 'next', z: 'M', q: 1 },
      ]),
    },
  });
  app.evaluate(`LOADED=true;ITEMS=${JSON.stringify([product])};cart=[{id:'deleted',z:'M',q:1}]`);
  await app.evaluate('refresh()');
  assert.deepEqual(savedItems(app.storage), [
    { id: 'deleted', z: 'M', q: 1 },
    { id: 'next', z: 'M', q: 1 },
  ]);
});

test('cart storage failure after order success keeps its identity for retry', async () => {
  const app = boot(),
    form = checkoutAtPayment(app),
    save = app.context.localStorage.setItem;
  app.context.localStorage.setItem = (key, value) => {
    if (key === 'x_cart') throw new Error('cart quota');
    save(key, value);
  };
  await app.elements.get('#checkout').emit('submit', form);
  assert.equal(app.evaluate('step'), 3);
  const pending = JSON.parse(app.storage.get('x_order_pending'));
  app.context.localStorage.setItem = save;
  await app.elements.get('#checkout').emit('submit', form);
  const orders = app.calls.filter((q) => q.rpc === 'place_order');
  assert.equal(orders.length, 2);
  assert.ok(orders.every((q) => q.requestId === pending.requestId));
  assert.equal(app.evaluate('step'), 4);
  assert.deepEqual(savedItems(app.storage), []);
});

test('retry after a pending-key removal failure never subtracts the order twice', async () => {
  const app = boot(),
    form = checkoutAtPayment(app),
    remove = app.context.localStorage.removeItem;
  app.context.localStorage.removeItem = (key) => {
    if (key !== 'x_order_pending') remove(key);
  };
  await app.elements.get('#checkout').emit('submit', form);
  await addProduct(app, product);
  const reloaded = boot({ sharedStorage: app.storage });
  reloaded.evaluate(`LOADED=true;ITEMS=${JSON.stringify([product, nextProduct])}`);
  const retry = new reloaded.Element('f3');
  retry.entries = [];
  await reloaded.elements.get('#checkout').emit('submit', retry);
  assert.deepEqual(savedItems(app.storage), [{ id: 'live', z: 'M', q: 1 }]);
  assert.equal(reloaded.evaluate('step'), 4);
});

for (const separateClients of [false, true])
  test(`parallel appearance uploads preserve both slots (separate clients: ${separateClients})`, async () => {
    let config = {},
      writes = 0;
    const gate = deferred();
    const request = (q) => {
      if (q.rpc === 'admin_set_site') {
        const previous = config[q.key] ?? null;
        config[q.key] = q.value;
        const result = { data: { previous, data: structuredClone(config) }, error: null };
        return ++writes === 1 ? gate.promise.then(() => result) : result;
      }
      return {
        data:
          q.table === 'site'
            ? { data: structuredClone(config) }
            : q.table === 'products'
              ? [product]
              : [],
        error: null,
      };
    };
    const a = boot({ request }),
      b = separateClients ? boot({ request }) : a;
    a.evaluate("CAN=true;AT='tampilan'");
    b.evaluate("CAN=true;AT='tampilan'");
    const input = (app, key) =>
      Object.assign(new app.Element(), {
        dataset: { cfg: key },
        files: [{ name: key + '.webp', type: 'image/webp', size: 1 }],
      });
    const first = a.elements.get('#admin').emit('change', input(a, 'heroM'));
    await waitFor(() => writes === 1);
    const second = b.elements.get('#admin').emit('change', input(b, 'heroW'));
    gate.resolve();
    await Promise.all([first, second]);
    assert.deepEqual(Object.keys(config).sort(), ['heroM', 'heroW']);
    assert.deepEqual(Object.keys(JSON.parse(b.evaluate('JSON.stringify(CFG)'))).sort(), [
      'heroM',
      'heroW',
    ]);
    assert.equal(
      [...a.calls, ...(b === a ? [] : b.calls)].some(
        (q) => q.table === 'site' && q.action === 'upsert',
      ),
      false,
    );
  });

test('replacing an appearance upload claims and removes its previous media after saving', async () => {
  let config = { heroM: media };
  const app = boot({
    request: (q) => {
      if (q.rpc === 'admin_set_site') {
        const previous = config[q.key] ?? null;
        config[q.key] = q.value;
        return { data: { previous, data: structuredClone(config) }, error: null };
      }
      if (q.rpc === 'admin_claim_media_cleanup')
        return { data: { claimed: q.paths, retained: [] }, error: null };
      return {
        data:
          q.table === 'site'
            ? q.exact
              ? [{ data: structuredClone(config) }]
              : { data: structuredClone(config) }
            : [],
        error: null,
      };
    },
  });
  app.evaluate("CAN=true;AT='tampilan'");
  const input = Object.assign(new app.Element(), {
    dataset: { cfg: 'heroM' },
    files: [{ name: 'replacement.webp', type: 'image/webp', size: 1 }],
  });
  await app.elements.get('#admin').emit('change', input);
  assert.notEqual(config.heroM, media);
  const saved = app.calls.findIndex((q) => q.rpc === 'admin_set_site'),
    claimed = app.calls.findIndex((q) => q.rpc === 'admin_claim_media_cleanup'),
    removed = app.calls.findIndex((q) => q.action === 'removeMedia');
  assert.ok(saved >= 0 && claimed > saved && removed > claimed);
  assert.deepEqual(app.calls[claimed].paths, ['photo.webp']);
  assert.deepEqual(app.calls[removed].paths, ['photo.webp']);
  assert.match(app.elements.get('#admin').innerHTML, /<p class="flash">Tersimpan<\/p>/);
});

test('replacing an appearance upload preserves old media still shared by another slot', async () => {
  let config = { heroM: media, heroW: media };
  const app = boot({
    request: (q) => {
      if (q.rpc === 'admin_set_site') {
        const previous = config[q.key] ?? null;
        config[q.key] = q.value;
        return { data: { previous, data: structuredClone(config) }, error: null };
      }
      if (q.rpc === 'admin_claim_media_cleanup')
        return { data: { claimed: q.paths, retained: [] }, error: null };
      return {
        data:
          q.table === 'site'
            ? q.exact
              ? [{ data: structuredClone(config) }]
              : { data: structuredClone(config) }
            : [],
        error: null,
      };
    },
  });
  app.evaluate("CAN=true;AT='tampilan'");
  const input = Object.assign(new app.Element(), {
    dataset: { cfg: 'heroM' },
    files: [{ name: 'replacement.webp', type: 'image/webp', size: 1 }],
  });
  await app.elements.get('#admin').emit('change', input);
  assert.notEqual(config.heroM, media);
  assert.equal(config.heroW, media);
  assert.ok(app.calls.some((q) => q.rpc === 'admin_set_site'));
  assert.equal(
    app.calls.some((q) => q.rpc === 'admin_claim_media_cleanup' || q.action === 'removeMedia'),
    false,
  );
  assert.match(app.elements.get('#admin').innerHTML, /<p class="flash">Tersimpan<\/p>/);
});

test('resetting one appearance slot preserves a newer slot from another tab', async () => {
  let config = { heroM: media, heroW: media.replace('photo', 'new') };
  const app = boot({
    request: (q) => {
      if (q.rpc === 'admin_set_site') {
        const previous = config[q.key];
        delete config[q.key];
        return { data: { previous, data: structuredClone(config) }, error: null };
      }
      return {
        data:
          q.table === 'site'
            ? q.exact
              ? [{ data: config }]
              : { data: structuredClone(config) }
            : [],
        error: null,
      };
    },
  });
  app.evaluate(`CAN=true;CFG={heroM:${JSON.stringify(media)}}`);
  const button = new app.Element();
  button.dataset = { a: 'rcfg', k: 'heroM' };
  await app.elements.get('#admin').emit('click', button);
  assert.deepEqual(config, { heroW: media.replace('photo', 'new') });
});

for (const applied of [false, true])
  test(`a failed appearance RPC does not prevent a later slot save (applied: ${applied})`, async () => {
    let config = {},
      failed = false;
    const app = boot({
      request: (q) => {
        if (q.rpc === 'admin_set_site') {
          const previous = config[q.key] ?? null;
          if (!failed) {
            failed = true;
            if (applied) config[q.key] = q.value;
            return { data: null, error: new Error('offline') };
          }
          config[q.key] = q.value;
          return { data: { previous, data: structuredClone(config) }, error: null };
        }
        return { data: q.table === 'site' ? { data: structuredClone(config) } : [], error: null };
      },
    });
    app.evaluate('CAN=true');
    await assert.rejects(app.evaluate(`setCfg('heroM',${JSON.stringify(media)})`), /offline/);
    await app.evaluate(`setCfg('heroW',${JSON.stringify(media)})`);
    assert.deepEqual(config, applied ? { heroM: media, heroW: media } : { heroW: media });
  });

test('appearance uses the atomic RPC even without browser locks', async () => {
  const app = boot({
    locks: null,
    request: (q) => ({
      data: q.rpc === 'admin_set_site' ? { previous: null, data: { heroM: media } } : [],
      error: null,
    }),
  });
  await app.evaluate(`setCfg('heroM',${JSON.stringify(media)})`);
  const patch = app.calls.find((q) => q.rpc === 'admin_set_site');
  assert.equal(patch.key, 'heroM');
  assert.equal(patch.value, media);
  assert.equal(
    app.calls.some((q) => q.action === 'upsert'),
    false,
  );
});

test('an appearance response after switching identities cannot refresh or clean up media', async () => {
  const gate = deferred();
  let saving = false;
  const app = boot({
    request: (q) => {
      if (q.rpc === 'admin_set_site') {
        saving = true;
        return gate.promise;
      }
      return { data: [], error: null };
    },
  });
  app.evaluate("CAN=true;sessionUid='admin-A';adminOwner='admin-A'");
  const pending = app.evaluate(`setCfg('heroM',${JSON.stringify(media)})`);
  await waitFor(() => saving);
  app.evaluate("setSession({user:{id:'admin-B'}})");
  await new Promise((r) => setImmediate(r));
  const reads = app.calls.length;
  gate.resolve({ data: { previous: media, data: { heroM: media } }, error: null });
  assert.equal(await pending, null);
  assert.equal(app.calls.length, reads);
  assert.equal(
    app.calls.some((q) => q.action === 'removeMedia'),
    false,
  );
});

test('missing appearance RPC requests SQL update without falling back to a full overwrite', async () => {
  const app = boot({
    request: () => ({ data: null, error: { code: 'PGRST202', message: 'Missing RPC' } }),
  });
  await assert.rejects(
    app.evaluate(`setCfg('heroM',${JSON.stringify(media)})`),
    /Terapkan migrasi SQL Tampilan terbaru/,
  );
  assert.equal(app.calls.length, 1);
  assert.equal(app.calls[0].rpc, 'admin_set_site');
});

for (const reply of [null, {}, { previous: null, data: [] }])
  test(`incomplete appearance confirmation fails closed (${JSON.stringify(reply)})`, async () => {
    const app = boot({ request: () => ({ data: reply, error: null }) });
    await assert.rejects(
      app.evaluate(`setCfg('heroM',${JSON.stringify(media)})`),
      /Konfirmasi penyimpanan Tampilan tidak valid/,
    );
    assert.equal(app.calls.length, 1);
  });

for (const different of ['address', 'shipping', 'price'])
  test(`a receipt cannot confirm a concurrent checkout with different ${different}`, async () => {
    const locks = lockManager(),
      sharedStorage = new Map(),
      gate = deferred(),
      requests = [];
    const request = (q) => {
      if (q.rpc === 'place_order') {
        requests.push(q);
        return gate.promise;
      }
      return { data: q.table === 'products' ? [product] : [], error: null };
    };
    const a = boot({ locks, sharedStorage, request }),
      b = boot({ locks, sharedStorage, request });
    const fa = checkoutAtPayment(a),
      fb = checkoutAtPayment(b);
    sharedStorage.set('x_cart', JSON.stringify([{ id: 'live', z: 'M', q: 1 }]));
    if (different === 'address') b.evaluate("info.address='Different fixture address'");
    if (different === 'shipping') b.evaluate('ship=60000');
    if (different === 'price') b.evaluate('ITEMS[0].p=120000');
    const first = a.elements.get('#checkout').emit('submit', fa);
    await waitFor(() => requests.length === 1);
    const second = b.elements.get('#checkout').emit('submit', fb);
    gate.resolve({ error: null });
    await Promise.all([first, second]);
    assert.equal(requests.length, 1);
    assert.notEqual(b.evaluate('step'), 4);
    assert.doesNotMatch(b.elements.get('#checkout').innerHTML, /Pesanan diterima/);
    const receipt = JSON.parse(sharedStorage.get('x_order_result'));
    assert.match(receipt.fingerprint, /^[0-9a-f]{64}$/);
    assert.equal(Object.hasOwn(receipt, 'info'), false);
  });

test('a different pending order is shown for review before a retry is sent', async () => {
  const locks = lockManager(),
    sharedStorage = new Map(),
    gate = deferred(),
    requests = [];
  const request = (q) => {
    if (q.rpc === 'place_order') {
      requests.push(q);
      return gate.promise;
    }
    return { data: q.table === 'products' ? [product, nextProduct] : [], error: null };
  };
  const a = boot({ locks, sharedStorage, request }),
    b = boot({ locks, sharedStorage, request });
  const first = a.elements.get('#checkout').emit('submit', checkoutAtPayment(a));
  await waitFor(() => requests.length === 1);
  const form = checkoutAtPayment(b);
  await addProduct(b, nextProduct);
  const second = b.elements.get('#checkout').emit('submit', form);
  gate.resolve({ error: { message: 'lost response' } });
  await Promise.all([first, second]);
  assert.equal(requests.length, 1);
  assert.notEqual(b.evaluate('step'), 4);
  assert.match(b.elements.get('#checkout').innerHTML, /pesanan tertunda dari tab lain/);
  assert.equal(b.evaluate('pendingOrder.requestId'), requests[0].requestId);
  assert.equal(
    savedItems(sharedStorage).some((c) => c.id === 'next'),
    true,
  );
});

test('V2 stock follows sizes and rejects ambiguous counts', () => {
  const app = boot();
  assert.equal(app.evaluate("parseStock('M=3, L=0',['M','L']).M"), 3);
  assert.throws(() => app.evaluate("parseStock('M=2, M=4',['M'])"));
  assert.throws(() => app.evaluate("parseStock('M=-1',['M'])"));
  assert.equal(app.evaluate("sold({z:['S','M'],stock:{M:1}},0)"), true);
  assert.equal(app.evaluate("sold({z:['S','M'],stock:{M:1}},1)"), false);
});
test('V2 uses province overrides and blocks destinations without a rate', () => {
  const app = boot();
  app.evaluate(
    "rates=[{country:'Indonesia',province:'*',regular:25000},{country:'Indonesia',province:'Bali',regular:32000}];info={country:'Indonesia',prov:'Bali'}",
  );
  assert.equal(app.evaluate('shippingOptions()[0][1]'), 32000);
  app.evaluate("info.country='Malaysia'");
  assert.equal(app.evaluate('shippingOptions().length'), 0);
});

test('checkout accepts a one-word full name while retaining the legacy order schema', () => {
  const app = boot();
  const form = new app.Element('f1');
  form.entries = [['fullName', '  Sari  ']];
  app.context.testForm = form;
  app.evaluate("info={fn:'Nama',ln:'Lama'}");
  const result = JSON.parse(app.evaluate('JSON.stringify(readCheckoutInfo(testForm))'));
  assert.equal(result.ln, 'Sari');
  assert.equal(result.fn, '');
  assert.equal(result.fullName, undefined);
});

test('expired or pre-TTL checkout drafts are discarded without deleting a pending purchase', () => {
  const pending = {
    requestId: 'recovery',
    order: { items: [{ id: 'live' }], info: { email: 'pending@example.invalid' }, ship: 25000 },
  };
  for (const data of [{}, { expiresAt: Date.now() - 10 }]) {
    const app = boot({
      stored: {
        x_co: JSON.stringify({ step: 3, info: { email: 'old@example.invalid' }, ...data }),
        x_order_pending: JSON.stringify(pending),
      },
    });
    assert.equal(app.storage.has('x_co'), false);
    assert.equal(app.evaluate('info.email'), 'pending@example.invalid');
    assert.equal(app.evaluate('pendingOrder.requestId'), 'recovery');
  }
});

test('rendering an unchanged draft does not extend its retention', () => {
  const app = boot({ stored: { x_cart: JSON.stringify([{ id: 'live', z: 'M', q: 1 }]) } });
  app.evaluate("LOADED=true;info=normalizeLocality({email:'draft@example.invalid'});saveCo()");
  const stored = app.storage.get('x_co');
  app.evaluate('renderCo();saveCo()');
  assert.equal(app.storage.get('x_co'), stored);
  const remaining = JSON.parse(stored).expiresAt - Date.now();
  assert.ok(remaining > 86390000 && remaining <= 86400000);
});

test('clear draft resets checkout fields but does not remove the cart or opt-in saved address', async () => {
  const raw = JSON.stringify([{ id: 'live', z: 'M', q: 1 }]);
  const saved = JSON.stringify([{ ln: 'Opt in' }]);
  const app = boot({ stored: { x_cart: raw, hdv_address: saved } });
  app.evaluate("LOADED=true;step=1;info={email:'draft@example.invalid'};saveCo()");
  const button = new app.Element('clearCheckoutDraft');
  button.closest = (selector) => (selector === '#clearCheckoutDraft' ? button : null);
  await app.elements.get('#checkout').emit('click', button);
  assert.equal(app.storage.has('x_co'), false);
  assert.equal(app.evaluate('info.email'), undefined);
  assert.equal(app.storage.get('x_cart'), raw);
  assert.equal(app.storage.get('hdv_address'), saved);
});
