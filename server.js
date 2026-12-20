var http = require('http'), fs = require('fs'), path = require('path');
var root = __dirname, port = process.env.PORT || 8780;
var mime = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.md': 'text/plain; charset=utf-8', '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.zip': 'application/zip', '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' };

var pipelinePromise = null;
function pipeline() {
  if (!pipelinePromise) pipelinePromise = import(require('url').pathToFileURL(path.join(root, 'schemas', 'wish_pipeline.mjs')).href);
  return pipelinePromise;
}

function sendJson(res, code, obj) {
  var s = JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(s);
}

function readBody(req) {
  return new Promise(function (resolve, reject) {
    var chunks = [];
    var size = 0;
    req.on('data', function (c) { size += c.length; if (size > 1024 * 1024) { reject(new Error('请求体过大')); req.destroy(); return; } chunks.push(c); });
    req.on('end', function () { try { var t = Buffer.concat(chunks).toString('utf8'); resolve(t ? JSON.parse(t) : {}); } catch (e) { reject(new Error('JSON 解析失败')); } });
    req.on('error', reject);
  });
}

async function handleApi(req, res, pathname) {
  try {
    var mod = await pipeline();
    if (req.method === 'GET' && pathname === '/api/wish/templates') return sendJson(res, 200, { ok: true, templates: mod.listTemplates() });
    if (req.method === 'GET' && pathname === '/api/wish/runs') return sendJson(res, 200, { ok: true, runs: mod.listRuns() });
    if (req.method === 'POST' && pathname === '/api/wish/start') {
      var b1 = await readBody(req);
      var st = mod.createRun({ wishText: b1.wishText, templateId: b1.templateId || undefined, mode: b1.mode || 'auto' });
      return sendJson(res, 200, { ok: true, run: st });
    }
    var m = pathname.match(/^\/api\/wish\/runs\/([^/]+)(?:\/(approve|reject|retry))?$/);
    if (m) {
      var id = decodeURIComponent(m[1]), action = m[2];
      if (req.method === 'GET' && !action) {
        var run = mod.getRun(id);
        if (!run) return sendJson(res, 404, { ok: false, error: '运行记录不存在' });
        return sendJson(res, 200, { ok: true, run: run });
      }
      if (req.method === 'POST' && action === 'approve') {
        var b2 = await readBody(req);
        var r2 = mod.approveStage(id, b2.stage, b2.note || '');
        return sendJson(res, 200, { ok: true, run: r2 });
      }
      if (req.method === 'POST' && action === 'reject') {
        var b3 = await readBody(req);
        var r3 = mod.rejectStage(id, b3.stage, b3.reason || '');
        return sendJson(res, 200, { ok: true, run: r3 });
      }
      if (req.method === 'POST' && action === 'retry') {
        var r4 = mod.retryStage(id);
        return sendJson(res, 200, { ok: true, run: r4 });
      }
    }
    return sendJson(res, 404, { ok: false, error: '未知接口' });
  } catch (e) {
    return sendJson(res, 500, { ok: false, error: String(e && e.message ? e.message : e) });
  }
}

http.createServer(function (req, res) {
  var p;
  try { p = decodeURIComponent(req.url.split('?')[0]); } catch (e) { p = '/'; }
  if (p.indexOf('/api/') === 0) { handleApi(req, res, p); return; }
  if (p === '/') p = '/index.html';
  var f = path.join(root, path.normalize(p));
  if (f.indexOf(root) !== 0) { res.writeHead(403); res.end(); return; }
  fs.readFile(f, function (err, data) {
    if (err) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('404 Not Found'); return; }
    res.writeHead(200, { 'Content-Type': mime[path.extname(f).toLowerCase()] || 'application/octet-stream' });
    res.end(data);
  });
}).listen(port, '0.0.0.0', function () {
  console.log('硬件流水线驾驶舱 serving: http://0.0.0.0:' + port);
});
