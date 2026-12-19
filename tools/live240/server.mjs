import {spawn} from 'node:child_process';
import {createServer} from 'node:http';
import {createInterface} from 'node:readline';
import {appendFileSync,readFileSync,mkdirSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {monitor} from './compare.mjs';
const folder=new URL('../../.build/live240/',import.meta.url);
mkdirSync(folder,{recursive:true,mode:0o700});
const write=(name,p)=>appendFileSync(new URL(name+'-'+new Date(p.at).toISOString().slice(0,10)+'.jsonl',folder),
  JSON.stringify(p)+'\n',{mode:0o600});
const test=monitor(p=>write('events',p));
const server=createServer((req,res)=>{
  res.setHeader('Cache-Control','no-store');
  res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; frame-ancestors 'none'");
  if(req.headers.host!=='127.0.0.1:8240'||req.method!=='GET'){res.writeHead(403);return res.end()}
  if(req.url==='/state'){res.setHeader('Content-Type','application/json');return res.end(JSON.stringify(test.view(Date.now())))}
  if(req.url!=='/'){res.writeHead(404);return res.end()}
  res.setHeader('Content-Type','text/html; charset=utf-8');
  res.end(readFileSync(new URL('./index.html',import.meta.url)));
});
server.listen(8240,'127.0.0.1',()=>{
  const child=spawn(process.env.PYTHON|| (process.platform==='win32'?'python':'python3'),
    ['-B',fileURLToPath(new URL('./source.py',import.meta.url))],{stdio:['ignore','pipe','inherit']});
  createInterface({input:child.stdout}).on('line',line=>{
    const packet=JSON.parse(line);
    write('samples',packet);
    test.ingest(packet);
    const {rows,recent,...status}=test.view(Date.now());
    console.log(packet.kind,status.gps,status.vm,rows.length,status.changes,status.errors);
  });
  child.on('exit',code=>{server.close();process.exitCode=code||0});
  process.on('exit',()=>child.kill());
  for(const s of ['SIGINT','SIGTERM']) process.on(s,()=>{child.kill();server.close()});
  console.log('InTransit V2.40 http://127.0.0.1:8240/ · Ctrl+C for stopp');
});
