const CACHE='tieguan-v20260816-r12';
const ASSETS=['./','./index.html','./manifest.webmanifest',
  './icon-180.png','./icon-192.png','./icon-512.png','./icon-maskable-512.png'];

self.addEventListener('install',e=>{
  self.skipWaiting();
  e.waitUntil(caches.open(CACHE).then(c=>c.addAll(ASSETS)).catch(()=>{}));
});

self.addEventListener('activate',e=>{
  e.waitUntil(caches.keys().then(ks=>Promise.all(
    ks.filter(k=>k!==CACHE).map(k=>caches.delete(k))
  )).then(()=>self.clients.claim()));
});

function notifyClients(){
  return self.clients.matchAll({includeUncontrolled:true})
    .then(cs=>cs.forEach(c=>c.postMessage({type:'update-ready'})))
    .catch(()=>{});
}

/* 「缓存里已经有比页面更新的版本」这个状态得存在 Cache 里，不能只靠 postMessage：
   后台那次 fetch 往往在新页面还没挂上 message 监听器时就完成了，消息会丢；
   而且 SW 随时可能被系统回收，内存里的标志活不下来。
   页面启动后会主动问一次（check-update），拿的就是这个标志。 */
const FLAG='./__update-pending';
function setFlag(c){ return c.put(FLAG,new Response('1')).catch(()=>{}); }
function clearFlag(c){ return c.delete(FLAG).catch(()=>{}); }

/* 页面走 stale-while-revalidate：
   有缓存就立刻返回（健身房信号差时也秒开，不用干等 fetch 超时才回退），
   同时后台拉一份新的写回缓存；内容确实变了才立标志 + 通知页面提示「有新版本」。
   返回缓存的那一刻先把标志清掉 —— 因为此刻页面拿到的就是缓存里的版本。
   没缓存（第一次装）时才只能等网络。 */
function handleDoc(req){
  let done;
  const bg=new Promise(r=>{done=r;});
  const res=caches.open(CACHE).then(c=>c.match('./index.html').then(cached=>{
    // 必须在把 cached 交出去之前就 clone：一旦浏览器开始读它的 body，
    // 后面再 clone() 会抛 "body already used"，那次后台比对就整个静默失败了。
    const oldText=cached?cached.clone().text().catch(()=>null):Promise.resolve(null);
    const net=fetch(req).then(r=>{
      if(!r||!r.ok)return r;
      return r.clone().text().then(txt=>
        oldText.then(old=>{
          if(old!==null&&old===txt)return r;            // 没变，什么都不用做
          return c.put('./index.html',new Response(txt,{headers:{'Content-Type':'text/html; charset=utf-8'}}))
            .then(()=>{ if(old!==null)return setFlag(c).then(notifyClients); })
            .then(()=>r);
        }));
    });
    if(cached){
      return clearFlag(c).then(()=>{ net.catch(()=>{}).then(()=>done()); return cached; });
    }
    return net.catch(()=>cached).then(x=>{done();return x;});
  })).catch(()=>{done();return caches.match('./index.html');});
  return {res:res,bg:bg};
}

/* 页面启动时会问一次：缓存里是不是已经有更新的版本了 */
self.addEventListener('message',e=>{
  if(!e.data||e.data.type!=='check-update')return;
  e.waitUntil(caches.open(CACHE).then(c=>c.match(FLAG)).then(r=>{
    if(r&&e.source)e.source.postMessage({type:'update-ready'});
  }).catch(()=>{}));
});

self.addEventListener('fetch',e=>{
  const req=e.request;
  if(req.method!=='GET')return;
  /* 在地址栏里直接打开 sw.js / 某个 png 时，浏览器发的也是 mode=navigate + accept: text/html。
     不排掉的话：这类请求会被当成文档 → 返回缓存里的 index.html，
     而后台那次比对又会把「这个 URL 的内容」写回 ./index.html，直接污染缓存 ——
     一旦此时断网，PWA 打开就是一坨 JS 源码。所以按扩展名先排除掉静态资源。 */
  const path = (()=>{ try{ return new URL(req.url).pathname; }catch(e){ return ''; } })();
  const isAsset = /\.(js|json|webmanifest|png|jpg|jpeg|svg|ico|css|txt|map)$/i.test(path);
  const isDoc = !isAsset &&
    (req.mode==='navigate' || (req.headers.get('accept')||'').indexOf('text/html')>=0);
  if(isDoc){
    const h=handleDoc(req);
    e.respondWith(h.res);
    e.waitUntil(h.bg);          // 同步调用，保证后台那次更新不会被提前掐断
    return;
  }
  // 其余静态资源：缓存优先，miss 才走网络并回填
  e.respondWith(caches.match(req).then(r=>r||fetch(req).then(res=>{
    const cp=res.clone();
    caches.open(CACHE).then(c=>c.put(req,cp)).catch(()=>{});
    return res;
  })));
});
