const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createServer } = require('node:http');
const { main } = require('./live-readiness.cjs');

const chrome =
  process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const tables = ['products', 'archive', 'site'];
const writeMethods = ['POST', 'PUT', 'PATCH', 'DELETE'];

function publicHTML(methods) {
  return `<!doctype html><html><body><script>
window.X_CONFIG={SUPABASE_URL:location.origin,SUPABASE_ANON_KEY:'local-fixture'};
window.supabase={createClient(baseURL){
  return {from(table){
    return {select(column,options){
      return {async limit(limit){
        const response=await fetch(baseURL+'/rest/v1/'+table+'?select='+column+'&limit='+limit,{method:options.head?'HEAD':'GET'});
        return {status:response.status,error:response.ok?null:{message:'column revision does not exist'}};
      }};
    }};
  }};
}};
(async()=>{
  await Promise.all([
    fetch('/fixture-options',{method:'OPTIONS'}),
    ...${JSON.stringify(methods)}.map(method=>fetch('/fixture-write/'+method,{method}).catch(()=>{}))
  ]);
  await Promise.all(${JSON.stringify(tables)}.map(table=>fetch('/rest/v1/'+table)));
})();
</script></body></html>`;
}

async function withFixture(options, verify) {
  const requests = [];
  const server = createServer((request, response) => {
    requests.push({ method: request.method, url: request.url });
    const url = new URL(request.url, 'http://127.0.0.1');
    if (url.pathname === '/') {
      response.writeHead(200, { 'Content-Type': 'text/html' });
      response.end(publicHTML(options.writeMethods || []));
    } else if (url.pathname === '/admin') {
      response.writeHead(200, { 'Content-Type': 'text/html' });
      response.end(
        '<form id="lg"><input name="email" type="email"><input name="password" type="password"></form>',
      );
    } else if (/^\/rest\/v1\/(products|archive|site)$/.test(url.pathname)) {
      const status =
        request.method === 'HEAD'
          ? options.revisionStatus?.[url.pathname.split('/').at(-1)] || 200
          : 200;
      response.writeHead(status, { 'Content-Type': 'application/json' });
      response.end(
        status === 200
          ? '[]'
          : JSON.stringify({ code: '42703', message: 'column revision does not exist' }),
      );
    } else {
      response.writeHead(404);
      response.end();
    }
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  try {
    await verify({ siteURL: 'http://127.0.0.1:' + server.address().port + '/', chrome }, requests);
  } finally {
    await new Promise((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  }
}

function assertRevisionRequests(requests) {
  const revisions = requests
    .filter((request) => request.method === 'HEAD')
    .map((request) => request.url)
    .sort();
  assert.deepEqual(revisions, [
    '/rest/v1/archive?select=revision&limit=0',
    '/rest/v1/products?select=revision&limit=0',
  ]);
}

test('live readiness verifies revision HEAD responses and handles OPTIONS locally', async () => {
  await withFixture({}, async (options, requests) => {
    const result = await main(options);
    assert.equal(result.publicSchemaCompatible, true);
    assert.deepEqual(result.publicRevisionColumns, {
      products: { status: 200, available: true },
      archive: { status: 200, available: true },
    });
    assert.deepEqual(result.publicGETStatus, { archive: 200, products: 200, site: 200 });
    assert.equal(result.preflightsHandledLocally, 1);
    assert.equal(result.blockedNonReadRequests, 0);
    assert.equal(result.runtimeExceptionCount, 0);
    assertRevisionRequests(requests);
    assert.equal(
      requests.some((request) => request.method === 'OPTIONS'),
      false,
    );
  });
});

test('live readiness rejects a missing revision column despite successful public GETs', async () => {
  await withFixture({ revisionStatus: { archive: 400 } }, async (options, requests) => {
    await assert.rejects(main(options), (error) => {
      assert.match(error.message, /revision columns must be available/);
      return true;
    });
    assertRevisionRequests(requests);
    for (const table of tables)
      assert.ok(
        requests.some((request) => request.method === 'GET' && request.url === '/rest/v1/' + table),
      );
  });
});

test('live readiness rejects attempted writes and blocks every write before the server', async () => {
  await withFixture({ writeMethods }, async (options, requests) => {
    await assert.rejects(main(options), (error) => {
      assert.match(error.message, /must not attempt write requests/);
      assert.equal(error.actual, writeMethods.length);
      return true;
    });
    assert.equal(
      requests.some((request) => writeMethods.includes(request.method)),
      false,
    );
    assertRevisionRequests(requests);
  });
});
