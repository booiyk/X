const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync, existsSync, mkdtempSync, rmSync } = require('node:fs');
const { createHash } = require('node:crypto');
const { createServer } = require('node:http');
const { spawn } = require('node:child_process');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { CDP, until } = require('./browser-concurrency.cjs');
const root = join(__dirname, '..');
const html = readFileSync(join(root, 'index.html'), 'utf8');
const rules = JSON.parse(readFileSync(join(root, 'vercel.json'), 'utf8')).headers;
const headers = Object.fromEntries(
  rules.find((rule) => rule.source === '/(.*)').headers.map(({ key, value }) => [key, value]),
);
const csp = headers['Content-Security-Policy'];
const handlers = {
  '/api/storefront': require('../api/storefront.js'),
  '/api/config': require('../api/config.js'),
  '/api/admin': require('../api/admin.js'),
};
const rewrites = JSON.parse(readFileSync(join(root, 'vercel.json'), 'utf8')).rewrites;

test('public routes serve exact source bytes through non-cacheable Functions', async () => {
  const config = JSON.parse(readFileSync(join(root, 'vercel.json'), 'utf8'));
  assert.equal(
    config.outputDirectory,
    'public',
    'Root source files must not shadow Function rewrites',
  );
  for (const file of ['index.html', 'admin.html', 'config.js'])
    assert.equal(existsSync(join(root, config.outputDirectory, file)), false);
  const files = {
    '/': 'index.html',
    '/index': 'index.html',
    '/admin': 'admin.html',
    '/config.js': 'config.js',
  };
  const server = createServer((req, res) => {
    const rule = rewrites.find(
      (rule) => rule.source === new URL(req.url, 'http://localhost').pathname,
    );
    if (!rule || !handlers[rule.destination]) {
      res.writeHead(404);
      res.end();
      return;
    }
    handlers[rule.destination](req, res);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const origin = 'http://127.0.0.1:' + server.address().port;
    for (const [path, file] of Object.entries(files)) {
      const expected = readFileSync(join(root, file));
      for (let attempt = 0; attempt < 2; attempt++) {
        const response = await fetch(origin + path + '?asset=../../supabase.sql&email=fixture');
        assert.equal(response.status, 200);
        assert.deepEqual(Buffer.from(await response.arrayBuffer()), expected);
        assert.equal(response.headers.get('cache-control'), 'no-store, no-cache, must-revalidate');
        for (const key of ['cdn-cache-control', 'vercel-cdn-cache-control'])
          assert.equal(response.headers.get(key), 'no-store');
        assert.equal(response.headers.get('content-length'), String(expected.length));
        assert.equal(
          response.headers.get('content-type'),
          file.endsWith('.js')
            ? 'application/javascript; charset=utf-8'
            : 'text/html; charset=utf-8',
        );
      }
      const head = await fetch(origin + path, { method: 'HEAD' });
      assert.equal(head.status, 200);
      assert.equal(await head.text(), '');
      assert.equal(head.headers.get('content-length'), String(expected.length));
      const rejected = await fetch(origin + path, { method: 'POST', body: 'fixture' });
      assert.equal(rejected.status, 405);
      assert.equal(rejected.headers.get('allow'), 'GET, HEAD');
      assert.equal(rejected.headers.get('cache-control'), 'no-store, no-cache, must-revalidate');
      assert.equal(await rejected.text(), '');
    }
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});

test('security headers cover every path, including query requests and config.js', () => {
  assert.equal(headers['X-Frame-Options'], 'DENY');
  assert.equal(headers['X-Content-Type-Options'], 'nosniff');
  assert.equal(headers['Referrer-Policy'], 'no-referrer');
  assert.match(headers['Strict-Transport-Security'], /^max-age=31536000$/);
  assert.equal(headers['Access-Control-Allow-Origin'], 'https://x-official.vercel.app');
  assert.equal(headers['Cache-Control'], 'no-store, no-cache, must-revalidate');
  for (const key of ['CDN-Cache-Control', 'Vercel-CDN-Cache-Control'])
    assert.equal(headers[key], 'no-store');
  for (const directive of [
    'default-src',
    'frame-ancestors',
    'object-src',
    'base-uri',
    'form-action',
    'script-src-attr',
  ])
    assert.ok(csp.includes(directive + " 'none'"));
  assert.doesNotMatch(
    csp.split('; ').find((value) => value.startsWith('script-src ')),
    /unsafe-inline|unsafe-eval/,
  );
});

test('CSP hashes match the exact inline script and stylesheet bytes', () => {
  for (const tag of ['script', 'style']) {
    const content = html.split('<' + tag + '>')[1].split('</' + tag + '>')[0];
    const hash = createHash('sha256').update(content).digest('base64');
    assert.ok(csp.includes("'sha256-" + hash + "'"), 'Update CSP after editing inline ' + tag);
  }
  assert.doesNotMatch(html, /\son(?:load|error|click)=/i);
});

test('forms use POST and every third-party executable resource has SRI', () => {
  const forms = [...html.matchAll(/<form\b[^>]*>/g)];
  assert.equal(forms.length, 16);
  for (const [tag] of forms) assert.match(tag, /method="post"/);
  assert.match(html, /detectSessionInUrl\s*:\s*false/);
  const resources = [...html.matchAll(/<(?:script|link)\b[^>]*>/g)]
    .map(([tag]) => tag)
    .filter(
      (tag) => tag.includes('https://') && (/<script/.test(tag) || /rel="stylesheet"/.test(tag)),
    );
  assert.equal(resources.length, 1);
  for (const tag of resources) {
    assert.match(tag, /integrity="sha384-[A-Za-z0-9+/=]+"/);
    assert.match(tag, /crossorigin="anonymous"/);
  }
});

test('application section comments do not contain ZAP default suspicious words', () => {
  const script = html.split('<script>')[1].split('</script>')[0];
  const comments = script
    .split(String.fromCharCode(10))
    .filter((line) => line.trim().startsWith('/*') || line.trim().startsWith('//'));
  const suspicious =
    /\b(?:TODO|FIXME|BUG|BUGS|XXX|QUERY|DB|ADMIN|ADMINISTRATOR|USER|USERNAME|SELECT|WHERE|FROM|LATER|DEBUG)\b/i;
  for (const comment of comments) assert.doesNotMatch(comment, suspicious);
});

test('Chrome runs the application under CSP and blocks injected scripts and native form submissions', async () => {
  const chrome =
    process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  assert.ok(existsSync(chrome), 'Set CHROME_PATH to an installed Chrome');
  const profile = mkdtempSync(join(tmpdir(), 'x-security-'));
  const requests = [],
    errors = [];
  let child,
    browser,
    exited = false;
  const server = createServer((req, res) => {
    requests.push({ method: req.method, url: req.url });
    res.writeHead(200, {
      ...headers,
      'Content-Type': req.url === '/config.js' ? 'text/javascript' : 'text/html; charset=utf-8',
    });
    res.end(
      req.url === '/config.js'
        ? "window.X_CONFIG={SUPABASE_URL:location.origin,SUPABASE_ANON_KEY:'fixture'};"
        : req.url.startsWith('/admin')
          ? readFileSync(join(root, 'admin.html'))
          : html,
    );
  });
  try {
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const origin = 'http://127.0.0.1:' + server.address().port;
    child = spawn(
      chrome,
      [
        '--headless=new',
        '--disable-gpu',
        '--disable-background-networking',
        '--no-first-run',
        '--remote-debugging-address=127.0.0.1',
        '--remote-debugging-port=0',
        '--user-data-dir=' + profile,
        'about:blank',
      ],
      { stdio: 'ignore' },
    );
    child.once('exit', () => {
      exited = true;
    });
    child.once('error', () => {
      exited = true;
    });
    const portFile = join(profile, 'DevToolsActivePort');
    await until(() => {
      assert.equal(exited, false, 'Chrome must start');
      return existsSync(portFile);
    }, 'Chrome startup');
    const [port, path] = readFileSync(portFile, 'utf8').trim().split('\n');
    browser = await CDP.connect('ws://127.0.0.1:' + port + path);
    const { targetId } = await browser.send('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await browser.send('Target.attachToTarget', { targetId, flatten: true });
    browser.listeners.push((message) => {
      if (message.method === 'Runtime.exceptionThrown')
        errors.push(message.params.exceptionDetails.text);
      if (message.method === 'Fetch.requestPaused') {
        const local = message.params.request.url.startsWith(origin + '/');
        void browser
          .send(
            local ? 'Fetch.continueRequest' : 'Fetch.failRequest',
            {
              requestId: message.params.requestId,
              ...(local ? {} : { errorReason: 'BlockedByClient' }),
            },
            sessionId,
          )
          .catch(() => {});
      }
    });
    await browser.send('Runtime.enable', {}, sessionId);
    await browser.send('Page.enable', {}, sessionId);
    await browser.send('Fetch.enable', { patterns: [{ urlPattern: 'http*' }] }, sessionId);
    await browser.send(
      'Page.addScriptToEvaluateOnNewDocument',
      {
        source: `
      window.__violations=[];document.addEventListener("securitypolicyviolation",e=>window.__violations.push(e.effectiveDirective));
      window.supabase={createClient(){return {
        from(){const query={select(){return query},order(){return query},eq(){return query},range(){return Promise.resolve({data:[],count:0,error:null})},maybeSingle(){return Promise.resolve({data:null,error:null})}};return query},
        auth:{getSession:async()=>({data:{session:null}}),onAuthStateChange(){}}
      }}};
    `,
      },
      sessionId,
    );
    const evaluate = async (expression) =>
      (await browser.send('Runtime.evaluate', { expression, returnByValue: true }, sessionId))
        .result.value;
    await browser.send('Page.navigate', { url: origin + '/' }, sessionId);
    await until(
      () =>
        evaluate("document.readyState==='complete' && document.querySelector('#hM')?.src.length>0"),
      'Storefront initializes',
    );
    assert.deepEqual(
      await evaluate('window.__violations'),
      [],
      'Normal startup must not violate CSP',
    );
    assert.equal(
      await evaluate('getComputedStyle(document.body).backgroundColor'),
      'rgb(7, 9, 13)',
    );
    await evaluate(
      "const s=document.createElement('script');s.textContent='window.__injected=true';document.body.append(s)",
    );
    await until(
      async () => (await evaluate('window.__violations')).includes('script-src-elem'),
      'Injected script blocked',
    );
    assert.notEqual(await evaluate('window.__injected'), true);
    await evaluate(
      "const f=document.createElement('form');f.method='post';f.action='/leak';document.body.append(f);f.submit()",
    );
    await until(
      async () => (await evaluate('window.__violations')).includes('form-action'),
      'Native submit blocked',
    );
    assert.equal(
      requests.some((req) => req.method !== 'GET' || req.url.startsWith('/leak')),
      false,
    );
    await browser.send('Page.navigate', { url: origin + '/admin' }, sessionId);
    await until(
      () => evaluate("!!document.querySelector('#lg')"),
      'Admin redirect and login render',
    );
    assert.equal(await evaluate("document.querySelector('#lg').method"), 'post');
    assert.deepEqual(await evaluate('window.__violations'), []);
    assert.deepEqual(errors, []);
  } finally {
    if (browser) {
      await browser.send('Browser.close').catch(() => {});
      browser.socket.close();
    }
    if (child && !exited) {
      child.kill('SIGTERM');
      await new Promise((resolve) => child.once('exit', resolve));
    }
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
