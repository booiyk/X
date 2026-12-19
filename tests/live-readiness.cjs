const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { createHash } = require('node:crypto');
const { existsSync, mkdtempSync, readFileSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');
const { CDP, until } = require('./browser-concurrency.cjs');

// Hanya pembacaan publik; profil terpisah tidak memakai sesi atau kredensial admin.
const defaultSite = 'https://x-official.vercel.app/';
const defaultChrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const digest = (value) => createHash('sha256').update(value).digest('hex');
const inlineScript = (html) => html.match(/<script>([\s\S]*?)<\/script>/)?.[1] || '';
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function main({ siteURL = defaultSite, chrome = defaultChrome } = {}) {
  const site = new URL(siteURL);
  assert.equal(typeof WebSocket, 'function', 'Use Node.js 24 with native WebSocket');
  assert.ok(existsSync(chrome), 'Pass the path of an already installed Chrome');
  const localHTML = readFileSync(join(resolve(__dirname, '..'), 'index.html'), 'utf8');
  const temporary = mkdtempSync(join(tmpdir(), 'x-live-readiness-'));
  let browser,
    child,
    childExited = false,
    rootRequest = null,
    rootStatus = null;
  let blockedNonReadRequests = 0,
    localPreflights = 0,
    runtimeExceptionCount = 0;
  const finished = new Set(),
    publicResponses = new Map(),
    requestMethods = new Map();
  try {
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
    }, 'Chrome startup');
    const [port, endpoint] = readFileSync(portFile, 'utf8').trim().split('\n');
    browser = await CDP.connect('ws://127.0.0.1:' + port + endpoint);
    const { browserContextId } = await browser.send('Target.createBrowserContext');
    const { targetId } = await browser.send('Target.createTarget', {
      url: 'about:blank',
      browserContextId,
    });
    const { sessionId } = await browser.send('Target.attachToTarget', { targetId, flatten: true });
    const send = (method, params) => browser.send(method, params, sessionId);
    const evaluate = async (expression) => {
      const result = await send('Runtime.evaluate', {
        expression,
        returnByValue: true,
        awaitPromise: true,
      });
      if (result.exceptionDetails) throw new Error('Public page evaluation failed');
      return result.result.value;
    };
    browser.listeners.push((message) => {
      if (message.sessionId !== sessionId) return;
      if (message.method === 'Fetch.requestPaused') {
        const { requestId, request } = message.params;
        if (request.method === 'OPTIONS') {
          // Preflight dijawab di browser sendiri; tidak ada OPTIONS yang dikirim ke server.
          ++localPreflights;
          void send('Fetch.fulfillRequest', {
            requestId,
            responseCode: 204,
            responseHeaders: [
              { name: 'Access-Control-Allow-Origin', value: site.origin },
              { name: 'Access-Control-Allow-Methods', value: 'GET, HEAD' },
              {
                name: 'Access-Control-Allow-Headers',
                value:
                  'apikey, authorization, x-client-info, accept-profile, content-type, prefer, x-supabase-api-version',
              },
              { name: 'Access-Control-Allow-Credentials', value: 'true' },
            ],
          }).catch(() => {});
        } else if (request.method === 'GET' || request.method === 'HEAD') {
          void send('Fetch.continueRequest', { requestId }).catch(() => {});
        } else {
          ++blockedNonReadRequests;
          void send('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' }).catch(
            () => {},
          );
        }
      }
      if (message.method === 'Network.requestWillBeSent')
        requestMethods.set(message.params.requestId, message.params.request.method);
      if (message.method === 'Network.responseReceived') {
        const { requestId, response, type } = message.params;
        let parsed;
        try {
          parsed = new URL(response.url);
        } catch {
          return;
        }
        if (
          type === 'Document' &&
          parsed.origin === site.origin &&
          parsed.pathname === '/' &&
          rootRequest === null
        ) {
          rootRequest = requestId;
          rootStatus = response.status;
        }
        const resource = parsed.pathname.match(/^\/rest\/v1\/(products|archive|site)$/)?.[1];
        if (resource && requestMethods.get(requestId) === 'GET')
          publicResponses.set(resource, response.status);
      }
      if (message.method === 'Network.loadingFinished') finished.add(message.params.requestId);
      if (message.method === 'Runtime.exceptionThrown') ++runtimeExceptionCount;
    });
    await send('Runtime.enable');
    await send('Page.enable');
    await send('Network.enable');
    await send('Fetch.enable', { patterns: [{ urlPattern: '*', requestStage: 'Request' }] });
    await send('Page.navigate', { url: site.href });
    await until(() => rootRequest !== null && finished.has(rootRequest), 'public HTML response');
    const body = await send('Network.getResponseBody', { requestId: rootRequest });
    const deployedHTML = body.base64Encoded
      ? Buffer.from(body.body, 'base64').toString('utf8')
      : body.body;
    await until(
      () => publicResponses.size === 3,
      'public products, archive, and site GET responses',
    );
    const revisionColumns = await evaluate(`(async()=>{
      if(!window.supabase||!window.X_CONFIG)return null;
      const client=window.supabase.createClient(window.X_CONFIG.SUPABASE_URL,window.X_CONFIG.SUPABASE_ANON_KEY,
        {auth:{persistSession:false,autoRefreshToken:false,detectSessionInUrl:false}});
      return Object.fromEntries(await Promise.all(['products','archive'].map(async table=>{
        const result=await client.from(table).select('revision',{head:true}).limit(0);
        return [table,{status:result.status,available:!result.error&&result.status===200}];
      })));
    })()`);
    await send('Page.navigate', { url: new URL('admin', site).href });
    await until(
      () =>
        evaluate(
          '!!document.querySelector("#lg input[name=email][type=email]")&&!!document.querySelector("#lg input[name=password][type=password]")',
        ),
      'public admin login form',
    );
    const result = {
      site: site.origin,
      documentStatus: rootStatus,
      deployedHTMLSha256: digest(deployedHTML),
      localHTMLSha256: digest(localHTML),
      htmlMatches: deployedHTML === localHTML,
      deployedInlineSha256: digest(inlineScript(deployedHTML)),
      localInlineSha256: digest(inlineScript(localHTML)),
      inlineMatches: inlineScript(deployedHTML) === inlineScript(localHTML),
      publicGETStatus: Object.fromEntries(
        [...publicResponses].sort(([a], [b]) => a.localeCompare(b)),
      ),
      publicRevisionColumns: revisionColumns,
      publicSchemaCompatible:
        !!revisionColumns && Object.values(revisionColumns).every((column) => column.available),
      adminLoginFieldsPresent: true,
      blockedNonReadRequests,
      preflightsHandledLocally: localPreflights,
      runtimeExceptionCount,
      authenticatedOperationsVerified: false,
      installedMigrationsVerified: false,
    };
    console.log(JSON.stringify(result, null, 2));
    assert.equal(rootStatus, 200, 'Public document must respond 200');
    for (const status of publicResponses.values())
      assert.equal(status, 200, 'Public backend GET must respond 200');
    assert.ok(
      result.publicSchemaCompatible,
      'Product/archive revision columns must be available; apply or check the record revision migration',
    );
    assert.equal(blockedNonReadRequests, 0, 'Public verification must not attempt write requests');
    assert.equal(runtimeExceptionCount, 0, 'Public pages must have no uncaught browser exceptions');
    return result;
  } finally {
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
    rmSync(temporary, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    console.log(
      'Own temporary Chrome profile and process cleaned up; no production writes executed.',
    );
  }
}

module.exports = { main };
if (require.main === module)
  main({ chrome: process.argv[2] || defaultChrome }).catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
