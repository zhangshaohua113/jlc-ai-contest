var http=require('http'),fs=require('fs'),path=require('path');
var root=__dirname,port=process.env.PORT||8780;
var mime={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.md':'text/plain; charset=utf-8','.json':'application/json','.png':'image/png','.jpg':'image/jpeg','.svg':'image/svg+xml','.ico':'image/x-icon'};
http.createServer(function(req,res){
  var p;
  try{p=decodeURIComponent(req.url.split('?')[0])}catch(e){p='/'}
  if(p==='/')p='/index.html';
  var f=path.join(root,path.normalize(p));
  if(f.indexOf(root)!==0){res.writeHead(403);res.end();return}
  fs.readFile(f,function(err,data){
    if(err){res.writeHead(404,{'Content-Type':'text/plain; charset=utf-8'});res.end('404 Not Found');return}
    res.writeHead(200,{'Content-Type':mime[path.extname(f).toLowerCase()]||'application/octet-stream'});
    res.end(data);
  });
}).listen(port,'0.0.0.0',function(){
  console.log('硬件流水线驾驶舱 serving: http://0.0.0.0:'+port);
});
