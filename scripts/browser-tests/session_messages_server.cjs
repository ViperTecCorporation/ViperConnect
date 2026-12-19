// Isolated browser fixture. No credentials, real APIs, sockets or WhatsApp sends.
const http = require('node:http')
const fs = require('node:fs')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const root = path.resolve(__dirname, '../..')
const staged = process.argv.includes('--staged')
const html = `<!doctype html><html lang="pt-BR"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>ViperConnect synthetic typing test</title><link rel="stylesheet" href="/app/styles.css"><div id="root"></div><script type="module">
import { ViperConnectApp } from '/app/app.js';
let phone='5511000000000'; const id='100000000000001@lid'; let handlers={}; let history=[];
const conversations=[{id,name:'Contato sintético',kind:'direct',preview:'Mensagem sintética',timestamp_ms:1797200000000,last_message_id:'synthetic-1',type:'text'}];
window.io=()=>({on:(event,cb)=>handlers[event]=cb,emit:()=>{},disconnect:()=>{}});
const calls=[]; let acceptSend;
const api={getToken:()=> 'synthetic-no-credentials',
 request:async(url,options={})=>{calls.push({url,method:options.method||'GET'});
  if(options.method==='POST' && url.endsWith('/messages'))return new Promise(resolve=>{acceptSend=()=>resolve({messages:[{id:'synthetic-send'}]});});
  if(options.method && options.method!=='GET')throw new Error('Unsupported synthetic write');
  return {data:url.includes('/messages?')?history:conversations,next_cursor:null,has_more:false};},
 contacts:async()=>{calls.push({method:'GET',url:'synthetic-contacts'});return {contacts:[{user_id:id,display_name:'Contato sintético'}]};},
 profilePicture:async()=>null};
const app=new ViperConnectApp(document.querySelector('#root'),location.origin,api,{clear:()=>{},subscribe:()=>{}});
const configure=()=>{app.sessions=[{phone,label:'Sessão sintética',status:'online',provider:'zapo',server:'synthetic'}];app.selectedPhone=phone;app.view='dashboard';app.tab='messages';app.render();};
app.identity={role:'admin',username:'synthetic',name:'Teste sintético'};configure();await app.messages.open(phone);
window.synthetic={app,calls,change:()=>handlers['messages:changed']?.({phone,outgoing:{id:'unrelated',status:'sent'}}),
 outerRender:()=>app.render(),accept:()=>acceptSend?.(),
 incoming:()=>{history=[{id:'synthetic-in',conversation_id:id,from_me:false,timestamp_ms:1797200000000,type:'text',text:'Atualização sintética'}];handlers['messages:changed']?.({phone,conversation_id:id,id:'synthetic-in'});},
 forbid:()=>handlers['messages:error']?.({error:'session_messages_forbidden'}),
 switchSession:async()=>{app.messages.close();phone='5511000000001';configure();await app.messages.open(phone);}};
window.ready=true;
</script></html>`
const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost')
  if (req.method !== 'GET') { res.writeHead(405); res.end(); return }
  if (url.pathname === '/') { res.setHeader('Content-Type', 'text/html; charset=utf-8'); res.end(html); return }
  const base = url.pathname.startsWith('/app/') ? path.join(root, 'public') : root
  const target = path.resolve(base, '.' + decodeURIComponent(url.pathname))
  if (!/^\/(app|logos)\//.test(url.pathname) || !target.startsWith(base + path.sep)) { res.writeHead(404); res.end(); return }
  if (staged && url.pathname.startsWith('/app/')) {
    try {
      const bytes = execFileSync('git', ['show', ':public' + url.pathname], { cwd: root, maxBuffer: 10 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] })
      res.setHeader('Content-Type', target.endsWith('.js') ? 'text/javascript' : 'text/css')
      res.end(bytes)
    } catch { res.writeHead(404); res.end() }
    return
  }
  fs.readFile(target, (error, bytes) => {
    if (error) { res.writeHead(404); res.end(); return }
    res.setHeader('Content-Type', target.endsWith('.js') ? 'text/javascript' : target.endsWith('.css') ? 'text/css' : 'image/svg+xml')
    res.end(bytes)
  })
})
server.listen(0, '127.0.0.1', () => process.stdout.write(`URL=http://127.0.0.1:${server.address().port}\n`))
const stop = () => server.close(() => process.exit(0))
process.stdin.on('data', data => { if (String(data).trim() === 'stop') stop() })
process.on('SIGINT', stop)
