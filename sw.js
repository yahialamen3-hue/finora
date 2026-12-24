const C='finora-v3';// r7
const F=['./','index.html','manifest.webmanifest','icon-180.png','icon-192.png','icon-512.png'];
self.addEventListener('install',e=>{e.waitUntil(caches.open(C).then(c=>c.addAll(F)));self.skipWaiting()});
self.addEventListener('activate',e=>{e.waitUntil(caches.keys().then(k=>Promise.all(k.filter(x=>x!==C).map(x=>caches.delete(x)))).then(()=>self.clients.claim()))});
self.addEventListener('fetch',e=>{if(e.request.method!=='GET'||new URL(e.request.url).searchParams.has('v'))return;
 // wait for the whole file, not just the first bytes, so a slow connection falls back to the cache
 const net=fetch(e.request,{cache:'no-store'}).then(r=>r.ok?r.blob().then(b=>{const h={status:r.status,statusText:r.statusText,headers:r.headers};caches.open(C).then(x=>x.put(e.request,new Response(b,h)));return new Response(b,h)}):r);
 const cached=()=>caches.match(e.request,{ignoreSearch:true}).then(m=>m||(e.request.mode==='navigate'?caches.match('index.html'):undefined));
 e.respondWith(new Promise(res=>{let done=false;const go=v=>{if(!done&&v){done=true;res(v)}};
  net.then(go,()=>cached().then(m=>m?go(m):res(Response.error())));
  setTimeout(()=>cached().then(go),350)}));
 e.waitUntil(net.catch(()=>{}))});
self.addEventListener('notificationclick',e=>{e.notification.close();e.waitUntil(self.clients.matchAll({type:'window'}).then(l=>l.length?l[0].focus():self.clients.openWindow('./')))});
self.addEventListener('push',e=>{let d={};try{d=e.data?e.data.json():{}}catch(x){d={b:e.data?e.data.text():''}}e.waitUntil(self.registration.showNotification(d.t||'Finora',{body:d.b||'دواء أمي قرب يكمل',icon:'icon-192.png',tag:d.g||'fmd'}))});
