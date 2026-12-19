const { readFileSync } = require('node:fs');
const { join } = require('node:path');

module.exports = function servePublic(filename, contentType) {
  const body = readFileSync(join(__dirname, '..', filename));
  return function handler(request, response) {
    response.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    response.setHeader('CDN-Cache-Control', 'no-store');
    response.setHeader('Vercel-CDN-Cache-Control', 'no-store');
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      response.setHeader('Allow', 'GET, HEAD');
      response.statusCode = 405;
      response.end();
      return;
    }
    response.setHeader('Content-Type', contentType);
    response.setHeader('Content-Length', body.length);
    response.statusCode = 200;
    response.end(request.method === 'HEAD' ? undefined : body);
  };
};
