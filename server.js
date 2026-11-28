// آفاق - سيرفر Node بدون أي مكتبات خارجية
const http=require('http'),fs=require('fs'),path=require('path'),crypto=require('crypto');
const PORT=process.env.PORT||3000,ADMIN=process.env.ADMIN_PASSWORD;
if(!ADMIN||ADMIN.length<8){console.error('Set ADMIN_PASSWORD (8+ chars)');process.exit(1)}

// التخزين: كل شي تحت DATA_DIR/data (على Render لازم يكون DATA_DIR على Persistent Disk)
const DATA=path.join(process.env.DATA_DIR||__dirname,'data');
const DBF=path.join(DATA,'db.json'),UP=path.join(DATA,'uploads');
fs.mkdirSync(UP,{recursive:true});
let db={};
try{db=JSON.parse(fs.readFileSync(DBF))}catch{}
const save=()=>{fs.writeFileSync(DBF+'.tmp',JSON.stringify(db));fs.renameSync(DBF+'.tmp',DBF)};

const hash=(p,s)=>crypto.scryptSync(p,s,32).toString('hex');
const sha=x=>crypto.createHash('sha256').update(x).digest();
const same=(a,b)=>crypto.timingSafeEqual(sha(a),sha(b));
const tok=()=>crypto.randomBytes(24).toString('hex');
const r2=n=>Math.round(n*100)/100;

const CATS={games:'ألعاب',apps:'تطبيقات',cards:'بطاقات',mobile:'رصيد موبايل'};
const ST={pend:'قيد التنفيذ',done:'مكتمل',cancel:'ملغي'};
const DST={pend:'بانتظار التأكيد',ok:'مؤكدة',no:'مرفوضة'};
const MAXDEP=10000000;                 // أكبر إيداع بالليرة الجديدة
const SESSION_DAYS=60;

// ---------- البيانات الأساسية ----------
db.users=db.users||{};db.sessions=db.sessions||{};db.deps=db.deps||[];db.ords=db.ords||[];
db.seq=db.seq||{p:0,k:0};
db.settings=Object.assign({
 rate:153,                                // سعر الدولار بالليرة السورية الجديدة (بتغيّره الإدارة)
 notice:'',                               // شريط إعلان فوق المتجر
 whatsapp:'',                             // رقم واتساب الدعم
 pay:[
  {id:'sham',n:'شام كاش',acc:'',qr:'',on:true},
  {id:'syriatel',n:'سيريتل كاش',acc:'',qr:'',on:true},
  {id:'mtn',n:'MTN كاش',acc:'',qr:'',on:true}]
},db.settings);
for(const u of Object.values(db.users)){if(typeof u.sy!=='number')u.sy=0}
// تنظيف الجلسات المنتهية
const now=Date.now();for(const [k,s] of Object.entries(db.sessions))if(!s.t||now-s.t>SESSION_DAYS*864e5)delete db.sessions[k];
const pid=()=>'p'+(++db.seq.p),kid=()=>'k'+(++db.seq.k);
if(!Array.isArray(db.products)){
 // أول تشغيل: نعبّي الكتالوج من games.json
 const FL={games:'رقم اللاعب (ID)',apps:'رقم الحساب أو اسم المستخدم',cards:'رقم الواتساب لنبعتلك الكود',mobile:'رقم الموبايل (09xxxxxxxx)'};
 let src=[];try{src=JSON.parse(fs.readFileSync(path.join(__dirname,'games.json'),'utf8'))}catch{}
 db.products=src.map(x=>{const cat=CATS[x.cat]?x.cat:'games';
  return{id:pid(),n:x.n,ic:x.ic||'🎮',img:x.img||'',cat,on:x.on!==false,fl:x.fl||FL[cat],packs:(x.packs||[]).map(k=>({id:kid(),q:k.q,pr:k.pr,cur:k.cur==='SYP'?'SYP':'USD',on:k.on!==false}))}});
}
save();
const nextId=a=>a.reduce((m,x)=>Math.max(m,x.i),-1)+1;
// سعر الحزمة بالليرة: إذا مسعّرة بالدولار منضربها بسعر الصرف ومندوّرها لفوق
const sypOf=k=>k.cur==='SYP'?Math.ceil(k.pr):Math.ceil(k.pr*db.settings.rate);
const pubSettings=()=>{const s=db.settings;return{rate:s.rate,notice:s.notice,whatsapp:s.whatsapp,pay:s.pay.filter(p=>p.on&&(p.acc||p.qr)).map(p=>({id:p.id,n:p.n,acc:p.acc,qr:p.qr}))}};
const pubProducts=()=>db.products.map(x=>({...x,packs:x.packs.map(k=>({...k,syp:sypOf(k)}))}));

// ---------- التحقق من بيانات المنتج اللي جاية من لوحة الإدارة ----------
const IMG=/^(https:\/\/|\/u\/[a-f0-9]+\.(jpg|png|webp)$)/;
function cleanProduct(x,old){
 const s=(v,max)=>String(v==null?'':v).trim().slice(0,max);
 const n=s(x.n,60);if(!n)return'اكتب اسم المنتج';
 const cat=CATS[x.cat]?x.cat:null;if(!cat)return'اختار القسم';
 const img=s(x.img,400);if(img&&!IMG.test(img))return'رابط الصورة لازم يبلّش بـ https://';
 if(!Array.isArray(x.packs)||x.packs.length>50)return'الحزم مو مزبوطة';
 const oldK=new Set((old&&old.packs||[]).map(k=>k.id)),packs=[];
 for(const k of x.packs){
  const q=s(k.q,50),pr=+k.pr;
  if(!q)return'في حزمة بدون كمية';
  if(!(pr>0&&pr<=1e9))return'سعر الحزمة "'+q+'" مو مزبوط';
  if(k.cur!=='USD'&&k.cur!=='SYP')return'اختار عملة الحزمة "'+q+'"';
  packs.push({id:oldK.has(k.id)?k.id:kid(),q,pr:r2(pr),cur:k.cur,on:k.on!==false});
 }
 return{id:old?old.id:pid(),n,ic:s(x.ic,8)||'🎮',img,cat,on:x.on!==false,fl:s(x.fl,80),packs};
}

const MIME={'.html':'text/html; charset=utf-8','.jpg':'image/jpeg','.png':'image/png','.webp':'image/webp','.txt':'text/plain','.json':'application/json','.ico':'image/x-icon','.apk':'application/vnd.android.package-archive'};
const fails={};
const PUB=path.join(__dirname,'public');
function serveFile(r,root,f){
 const fp=path.join(root,path.normalize(f));
 if(!fp.startsWith(root)||!fs.existsSync(fp)||fs.statSync(fp).isDirectory()){r.writeHead(404);return r.end('404')}
 r.writeHead(200,{'content-type':MIME[path.extname(fp)]||'application/octet-stream','x-content-type-options':'nosniff'});
 fs.createReadStream(fp).pipe(r)}

http.createServer((q,r)=>{
 const send=(c,o)=>{r.writeHead(c,{'content-type':'application/json; charset=utf-8','cache-control':'no-store'});r.end(JSON.stringify(o))};
 const url=q.url.split('?')[0];
 if(!url.startsWith('/api/')){
  if(url.startsWith('/u/'))return serveFile(r,UP,url.slice(3));   // الصور المرفوعة
  return serveFile(r,PUB,url==='/'?'/index.html':url)}
 const e=url.slice(5),LIM=e==='admin/upload'?4e6:1e5;
 let b='',over=false;q.on('data',d=>{if(over)return;b+=d;if(b.length>LIM){over=true;send(413,{err:'الملف كبير كتير'});q.destroy()}});
 q.on('end',()=>{if(over)return;
  let j={};try{j=JSON.parse(b||'{}')}catch{}
  // آخر عنوان بـ x-forwarded-for هو اللي حطّه Render، ما بينزوّر
  const xf=String(q.headers['x-forwarded-for']||'').split(',').map(s=>s.trim()).filter(Boolean);
  const ip=xf.length?xf[xf.length-1]:q.socket.remoteAddress;
  const s=db.sessions[q.headers['x-token']];
  const me=s&&!s.admin&&db.users[s.u]?s.u:null,adm=!!(s&&s.admin);
  const bad=m=>send(400,{err:m}),need=()=>send(401,{err:'سجّل دخولك أول'});
  const login=u=>{const t=tok();db.sessions[t]={u,t:Date.now()};save();send(200,{t})};
  const fail=()=>{fails[ip]=(fails[ip]||0)+1;setTimeout(()=>{if(fails[ip])fails[ip]--},6e5)};
  try{
  if((e==='login'||e==='admin/login')&&(fails[ip]||0)>=10)return send(429,{err:'محاولات كتيرة، جرّب بعد شوي'});

  // ---------- عام ----------
  if(e==='catalog')return send(200,{cats:CATS,products:pubProducts(),settings:pubSettings()});
  if(e==='register'){const u=String(j.u||'').trim().toLowerCase(),p=String(j.p||''),ph=String(j.ph||'').replace(/[^\d+]/g,'');
   if(u.length<3||u.length>40||p.length<6)return bad('اسم المستخدم 3 أحرف عالأقل وكلمة السر 6 عالأقل');
   if(ph&&(ph.length<9||ph.length>15))return bad('رقم الموبايل مو مزبوط');
   if(db.users[u])return bad('اسم المستخدم محجوز، جرّب غيره');
   const salt=tok();db.users[u]={salt,h:hash(p,salt),sy:0,ph,t:Date.now()};return login(u)}
  if(e==='login'){const u=String(j.u||'').trim().toLowerCase(),x=db.users[u];
   if(!x||!same(x.h,hash(String(j.p||''),x.salt))){fail();return bad('اسم المستخدم أو كلمة السر غلط')}
   return login(u)}
  if(e==='logout'){delete db.sessions[q.headers['x-token']];save();return send(200,{})}

  // ---------- الزبون ----------
  if(e==='me'){if(!me)return need();const u=db.users[me];
   return send(200,{u:me,sy:u.sy,deps:db.deps.filter(d=>d.u===me),ords:db.ords.filter(o=>o.u===me)})}
  if(e==='deposit'){if(!me)return need();
   const m=db.settings.pay.find(p=>p.id===j.m&&p.on&&(p.acc||p.qr)),a=+j.a,tx=String(j.tx||'').trim();
   if(!m)return bad('اختار طريقة الدفع');
   if(!(a>0&&a<=MAXDEP)||tx.length<4||tx.length>60)return bad('تأكد من المبلغ ورقم العملية');
   if(db.deps.some(d=>d.tx===tx&&d.m===m.id))return bad('رقم العملية هاد مستخدم قبل');
   if(db.deps.filter(d=>d.u===me&&d.s===DST.pend).length>=5)return bad('عندك 5 طلبات شحن ناطرة، استنى لتتأكد');
   db.deps.unshift({i:nextId(db.deps),u:me,a:Math.round(a),m:m.id,mn:m.n,tx,s:DST.pend,t:Date.now()});save();return send(200,{})}
  if(e==='buy'){if(!me)return need();
   const x=db.products.find(p=>p.id===j.pid),k=x&&x.packs.find(p=>p.id===j.kid),id=String(j.id||'').trim();
   if(!x||!k)return bad('اختار الحزمة');
   if(!x.on||!k.on)return bad('هالحزمة مو متوفرة هلق');
   if(!id||id.length>80)return bad('اكتب '+(x.fl||'رقم اللاعب'));
   const c=sypOf(k);
   if(j.c!=null&&+j.c!==c)return bad('تغيّر السعر، شوفه مرة تانية');
   const u=db.users[me];if(u.sy<c)return bad('رصيدك ما بيكفي، اشحن محفظتك أول');
   u.sy=u.sy-c;
   db.ords.unshift({i:nextId(db.ords),u:me,pid:x.id,g:x.n,p:k.q,c,id,s:ST.pend,t:Date.now()});save();return send(200,{})}

  // ---------- الإدارة ----------
  if(e==='admin/login'){if(!same(String(j.p||''),ADMIN)){fail();return bad('الرمز غلط')}
   const t=tok();db.sessions[t]={admin:1,t:Date.now()};save();return send(200,{t})}
  if(e.startsWith('admin/')){if(!adm)return need();
   if(e==='admin/list')return send(200,{deps:db.deps,ords:db.ords,products:pubProducts(),settings:db.settings,
    users:Object.entries(db.users).map(([u,x])=>({u,sy:x.sy,ph:x.ph||'',t:x.t})).sort((a,b)=>b.t-a.t)});
   if(e==='admin/confirm'){const d=db.deps.find(x=>x.i===j.i);if(!d||d.s!==DST.pend)return bad('مو موجود أو انعالج قبل');
    const a=j.a!=null?Math.round(+j.a):d.a;if(!(a>0&&a<=MAXDEP))return bad('المبلغ مو مزبوط');
    if(a!==d.a){d.oa=d.a;d.a=a}                 // إذا وصل مبلغ غير اللي كتبه الزبون
    d.s=DST.ok;d.at=Date.now();db.users[d.u].sy+=a;save();return send(200,{})}
   if(e==='admin/reject'){const d=db.deps.find(x=>x.i===j.i);if(!d||d.s!==DST.pend)return bad('مو موجود أو انعالج قبل');
    d.s=DST.no;d.note=String(j.note||'').slice(0,120);d.at=Date.now();save();return send(200,{})}
   if(e==='admin/done'){const o=db.ords.find(x=>x.i===j.i);if(!o||o.s!==ST.pend)return bad('مو موجود أو انعالج قبل');
    o.s=ST.done;o.note=String(j.note||'').slice(0,300);o.at=Date.now();save();return send(200,{})}
   if(e==='admin/cancel'){const o=db.ords.find(x=>x.i===j.i);if(!o||o.s!==ST.pend)return bad('مو موجود أو انعالج قبل');
    o.s=ST.cancel;o.note=String(j.note||'').slice(0,120);o.at=Date.now();const u=db.users[o.u];if(u)u.sy+=o.c;save();return send(200,{})}
   if(e==='admin/adjust'){const u=db.users[String(j.u||'')],a=Math.round(+j.a);
    if(!u)return bad('الزبون مو موجود');if(!a||Math.abs(a)>MAXDEP)return bad('المبلغ مو مزبوط');
    if(u.sy+a<0)return bad('الرصيد ما بيصير بالسالب');
    u.sy+=a;db.adj=db.adj||[];db.adj.unshift({u:j.u,a,note:String(j.note||'').slice(0,120),t:Date.now()});save();return send(200,{sy:u.sy})}
   if(e==='admin/product/save'){const old=j.id?db.products.find(p=>p.id===j.id):null;
    if(j.id&&!old)return bad('المنتج مو موجود');
    const x=cleanProduct(j,old);if(typeof x==='string')return bad(x);
    if(old)db.products[db.products.indexOf(old)]=x;else db.products.push(x);save();return send(200,{id:x.id})}
   if(e==='admin/product/toggle'){const x=db.products.find(p=>p.id===j.id);if(!x)return bad('المنتج مو موجود');x.on=!x.on;save();return send(200,{})}
   if(e==='admin/product/move'){const i=db.products.findIndex(p=>p.id===j.id),k=i+(j.d>0?1:-1);
    if(i<0||k<0||k>=db.products.length)return send(200,{});[db.products[i],db.products[k]]=[db.products[k],db.products[i]];save();return send(200,{})}
   if(e==='admin/product/del'){const i=db.products.findIndex(p=>p.id===j.id);if(i<0)return bad('المنتج مو موجود');db.products.splice(i,1);save();return send(200,{})}
   if(e==='admin/upload'){const m=/^data:image\/(jpeg|png|webp);base64,(.+)$/.exec(String(j.data||''));if(!m)return bad('لازم تكون صورة JPG أو PNG أو WEBP');
    const buf=Buffer.from(m[2],'base64'),h=buf.subarray(0,12).toString('hex');
    const ext=h.startsWith('ffd8ff')?'jpg':h.startsWith('89504e47')?'png':(h.startsWith('52494646')&&buf.subarray(8,12).toString()==='WEBP')?'webp':null;
    if(!ext||buf.length>3e6)return bad('الصورة مو مقبولة');
    const f=crypto.randomBytes(12).toString('hex')+'.'+ext;fs.writeFileSync(path.join(UP,f),buf);return send(200,{url:'/u/'+f})}
   if(e==='admin/settings'){const S=db.settings,str=(v,n)=>String(v==null?'':v).trim().slice(0,n);
    if(j.rate!=null){const r=+j.rate;if(!(r>0&&r<1e6))return bad('سعر الصرف مو مزبوط');S.rate=r2(r)}
    if(j.notice!=null)S.notice=str(j.notice,200);
    if(j.whatsapp!=null){const w=str(j.whatsapp,20).replace(/[^\d]/g,'');S.whatsapp=w}
    if(Array.isArray(j.pay)){for(const p of j.pay){const o=S.pay.find(x=>x.id===p.id);if(!o)continue;
      if(p.n!=null)o.n=str(p.n,30)||o.n;if(p.acc!=null)o.acc=str(p.acc,80);
      if(p.qr!=null){const v=str(p.qr,200);if(v&&!/^\/u\/[a-f0-9]+\.(jpg|png|webp)$/.test(v))return bad('صورة الباركود مو مزبوطة');o.qr=v}
      if(p.on!=null)o.on=!!p.on}}
    save();return send(200,{})}
  }
  send(404,{err:'مو موجود'})
  }catch(x){console.error(x);send(500,{err:'صار خطأ بالسيرفر'})}
 })}).listen(PORT,()=>console.log('Afaq on '+PORT));
