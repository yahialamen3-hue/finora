const C='finora-v3';// r2
const F=['./','index.html','manifest.webmanifest','icon-180.png','icon-192.png','icon-512.png'];
self.addEventListener('install',e=>{e.waitUntil(caches.open(C).then(c=>c.addAll(F)));self.skipWaiting()});
self.addEventListener('activate',e=>{e.waitUntil(caches.keys().then(k=>Promise.all(k.filter(x=>x!==C).map(x=>caches.delete(x)))).then(()=>self.clients.claim()))});
self.addEventListener('fetch',e=>{if(e.request.method!=='GET'||new URL(e.request.url).searchParams.has('v'))return;
 const net=fetch(e.request,{cache:'no-store'}).then(r=>{if(r.ok){const c=r.clone();caches.open(C).then(x=>x.put(e.request,c))}return r});
 const cached=()=>caches.match(e.request,{ignoreSearch:true}).then(m=>m||(e.request.mode==='navigate'?caches.match('index.html'):undefined));
 e.respondWith(new Promise(res=>{let done=false;const go=v=>{if(!done&&v){done=true;res(v)}};
  net.then(go,()=>cached().then(m=>m?go(m):res(Response.error())));
  setTimeout(()=>cached().then(go),1200)}));
 e.waitUntil(net.catch(()=>{}))});
