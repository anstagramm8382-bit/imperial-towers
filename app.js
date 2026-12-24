const $=id=>document.getElementById(id), v=$('v'), cv=$('cv'), x=cv.getContext('2d');
const say=m=>$('st').textContent=m;
let pcm=null, ac, voice, busy=false;
for(const id of ['key','gkey','model','prompt']){try{$(id).value=localStorage.getItem('ar_'+id)||$(id).value}catch{}
 $(id).onchange=()=>{try{localStorage.setItem('ar_'+id,$(id).value)}catch{}}}

const sec=s=>String(s).trim().replace(',','.').split(':').reduce((a,b)=>a*60+ +b,0);
const fmt=s=>{s=Math.round(s*100)/100;const m=Math.floor(s/60);return m+':'+(s-m*60).toFixed(2).padStart(5,'0')};
const parse=t=>t.split('\n').map(l=>{const m=l.match(/([\d:.,]+)\s*-\s*([\d:.,]+)\s*\|?\s*(.*)/);return m&&{s:sec(m[1]),e:sec(m[2]),t:m[3]}}).filter(c=>c&&c.e>c.s);
const lines=a=>a.map(c=>`${fmt(c.s)} - ${fmt(c.e)} | ${c.t}`).join('\n');
const need=()=>{if(!v.duration)throw Error('اختر فيديو أولاً')};

$('file').onchange=e=>{const f=e.target.files[0];if(!f)return;pcm=null;$('clips').value=$('cues').value='';off.clear();render();v.src=URL.createObjectURL(f);
 v.onloadedmetadata=()=>{$('seek').max=v.duration;v.currentTime=.1}};
$('seek').oninput=e=>{if(!busy)v.currentTime=+e.target.value};

async function audio(){need();if(pcm)return pcm;say('جاري استخراج الصوت...');
 const b=await $('file').files[0].arrayBuffer();
 const d=await new OfflineAudioContext(1,1,16000).decodeAudioData(b);return pcm=d.getChannelData(0)}

function wavBuf(a){const b=new DataView(new ArrayBuffer(44+a.length*2)),w=(o,s)=>[...s].forEach((c,i)=>b.setUint8(o+i,c.charCodeAt(0)));
 w(0,'RIFF');b.setUint32(4,36+a.length*2,true);w(8,'WAVEfmt ');b.setUint32(16,16,true);b.setUint16(20,1,true);b.setUint16(22,1,true);
 b.setUint32(24,16000,true);b.setUint32(28,32000,true);b.setUint16(32,2,true);b.setUint16(34,16,true);w(36,'data');b.setUint32(40,a.length*2,true);
 a.forEach((s,i)=>b.setInt16(44+i*2,Math.max(-1,Math.min(1,s))*32767,true));
 return b.buffer}
function wav(a){return new Promise(r=>{const f=new FileReader();f.onload=()=>r(f.result.split(',')[1]);f.readAsDataURL(new Blob([wavBuf(a)]))})}

// يرسل الصوت على أجزاء (400 ثانية) ويعيد التوقيتات بالنسبة للفيديو كله
async function gemini(task,from,to){
 const key=$('key').value.trim();if(!key)throw Error('أضف مفتاح Gemini من الإعدادات');
 const a=await audio(),res=[];
 for(let s=from;s<to;s+=400){const e=Math.min(to,s+400);say(`Gemini يحلل الصوت ${fmt(s)} - ${fmt(e)}`);
  const r=await retry(`https://generativelanguage.googleapis.com/v1beta/models/${$('model').value.trim()}:generateContent`,{method:'POST',
   headers:{'Content-Type':'application/json','x-goog-api-key':key},
   body:JSON.stringify({contents:[{parts:[{inline_data:{mime_type:'audio/wav',data:await wav(a.subarray(s*16000,e*16000))}},
    {text:task+'\nأعد JSON فقط: مصفوفة عناصرها {"s":ثانية البداية,"e":ثانية النهاية,"t":"النص"} والتوقيت بالثواني من بداية هذا الملف.'}]}],
    generationConfig:{responseMimeType:'application/json'}})});
  const j=await r.json();if(!r.ok)throw Error(j.error?.message||r.status);
  const t=j.candidates?.[0]?.content?.parts?.map(p=>p.text||'').join('');if(!t)throw Error('لم يصل رد من النموذج');
  for(const c of JSON.parse(t))res.push({s:s+ +c.s,e:Math.min(e,s+ +c.e),t:String(c.t).replace(/\n/g,' ')})}
 return res}

const run=fn=>async()=>{if(busy)return;busy=true;document.querySelectorAll('button').forEach(b=>b.disabled=true);
 try{await fn();say('تم ✓')}catch(e){say('خطأ: '+e.message)}
 busy=false;document.querySelectorAll('button').forEach(b=>b.disabled=false)};

$('ai').onclick=run(async()=>{need();$('clips').value=lines(await gemini($('prompt').value,0,v.duration));render()});
$('all').onclick=run(async()=>{need();$('clips').value=lines([{s:0,e:v.duration,t:'الفيديو الكامل'}]);render()});
const getClips=()=>{need();const c=parse($('clips').value).map(c=>({...c,e:Math.min(c.e,v.duration)})).filter((c,i)=>c.e>c.s&&!off.has(c.s+'-'+c.e));if(!c.length)throw Error('حدد المقاطع أولاً');return c};
$('sub').onclick=run(async()=>{const out=[];
 for(const c of getClips())out.push(...await gemini('فرّغ الكلام حرفياً كما يُنطق إلى كابشن ريلز، من 1 إلى '+$('words').value+' كلمات في كل سطر، بدون ترجمة.',c.s,c.e));
 $('cues').value=lines(out.sort((a,b)=>a.s-b.s))});

$('srtIn').onchange=async e=>{const f=e.target.files[0];if(!f)return;
 $('cues').value=lines((await f.text()).replace(/\r/g,'').split(/\n\n+/).map(b=>{const l=b.split('\n'),i=l.findIndex(q=>q.includes('-->'));if(i<0)return;
  const [s,e]=l[i].split('-->');return{s:sec(s),e:sec(e),t:l.slice(i+1).join(' ')}}).filter(Boolean))};
function save(blob,name){const a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download=name;a.textContent='⬇ '+name;a.style.display='block';$('out').append(a);if(blob.type.startsWith('video')){const p=document.createElement('video');p.src=a.href;p.controls=true;p.playsInline=true;p.style.cssText='display:block;width:180px;margin:6px auto;border-radius:10px';$('out').append(p)}a.click();if(blob.type.startsWith('video')){lastFile=new File([blob],name,{type:blob.type.split(';')[0]});$('shareVid').hidden=!navigator.canShare?.({files:[lastFile]})}}
$('srtOut').onclick=()=>{const t=s=>new Date(s*1000).toISOString().slice(11,23).replace('.',',');
 save(new Blob([parse($('cues').value).map((c,i)=>`${i+1}\n${t(c.s)} --> ${t(c.e)}\n${c.t}\n`).join('\n')]),'captions.srt')};

function draw(){
 const [a,b]=$('ar').value.split(',').map(Number),S=+$('res').value,w=a<b?S:Math.round(S*a/b),h=a<b?Math.round(S*b/a):S;
 if(cv.width!==w||cv.height!==h){cv.width=w;cv.height=h}
 const mode=$('fill').value;x.fillStyle=mode==='color'?$('bg').value:'#000';x.fillRect(0,0,w,h);
 const vw=v.videoWidth,vh=v.videoHeight;if(!vw)return;
 if(mode==='blur'){const s=draw.s||(draw.s=document.createElement('canvas'));s.width=110-$('blur').value*10+8;s.height=Math.round(s.width*h/w);
  const k=Math.max(s.width/vw,s.height/vh);s.getContext('2d').drawImage(v,(s.width-vw*k)/2,(s.height-vh*k)/2,vw*k,vh*k);
  x.imageSmoothingQuality='high';x.drawImage(s,0,0,w,h);x.fillStyle=`rgba(0,0,0,${$('dim').value/100})`;x.fillRect(0,0,w,h)}
 const k=(mode==='crop'?Math.max:Math.min)(w/vw,h/vh)*$('zoom').value,W=vw*k,H=vh*k;
 x.drawImage(v,(w-W)*(W>w?$('cx').value/100:.5),(h-H)/2,W,H);caption(w,h)}
function caption(w,h){const t=v.currentTime,c=parse($('cues').value).find(c=>t>=c.s&&t<c.e);if(!c||!c.t)return;
 let words=c.t.split(/\s+/);const st=$('box').value,an=$('anim').value,intro=$('intro').value;
 // توقيت الكلمة تقديري حسب طول الحروف
 let p=(t-c.s)/(c.e-c.s)*words.join('').length,act=0;while(act<words.length-1&&p>words[act].length)p-=words[act++].length;
 if(an==='single'){words=[words[act]];act=0}
 const size=$('size').value*Math.min(w,h)/720,sp=size*.3,rows=[[]];let rw=0;
 x.save();x.font=`${$('weight').value} ${size}px "${$('font').value}"`;x.direction='rtl';x.textAlign='center';x.textBaseline='middle';x.lineJoin='round';
 words.forEach((q,i)=>{const n=x.measureText(q).width;if(rw+n>w*.85&&rows.at(-1).length){rows.push([]);rw=0}rows.at(-1).push({q,n,i});rw+=n+sp});
 const k=Math.min(1,(t-c.s)/($('speed').value/1000)),out=Math.min(1,(c.e-t)/($('speed').value/1000));x.translate(w*$('posx').value/100,h*$('pos').value/100);x.rotate($('rot').value*Math.PI/180);
 if(intro==='fade')x.globalAlpha=Math.max(0,Math.min(k,out));if(intro==='slide')x.translate(0,(1-k)*size);if(intro==='zoom')x.scale(.6+.4*k,.6+.4*k);
 const al=Math.round($('alpha').value*2.55).toString(16).padStart(2,'0');
 const rect=(X,Y,W,H,r,col)=>{x.fillStyle=col;x.beginPath();x.roundRect?x.roundRect(X,Y,W,H,r):x.rect(X,Y,W,H);x.fill()};
 rows.forEach((r,n)=>{const tw=r.reduce((s,o)=>s+o.n+sp,-sp),y=(n-(rows.length-1)/2)*size*1.6;let X=tw/2;
  if(st==='box'||st==='pill')rect(-tw/2-sp,y-size*.75,tw+sp*2,size*1.5,st==='pill'?size:+$('radius').value,$('bc').value+al);
  if(st==='band')rect(-w,y-size*.8,w*2,size*1.6,0,$('bc').value+al);
  for(const o of r){const cx=X-o.n/2,on=o.i===act&&an!=='static';X-=o.n+sp;if(an==='reveal'&&o.i>act)continue;
   x.save();x.translate(cx,y-(on&&an==='jump'?size*.2:0));if(on&&an==='pop')x.scale(1.18,1.18);
   if(st==='word'&&on)rect(-o.n/2-sp/2,-size*.7,o.n+sp,size*1.4,size*.2,$('bc').value);
   if(st==='outline'&&+$('stroke').value){x.lineWidth=size*$('stroke').value/100;x.strokeStyle=$('bc').value;x.strokeText(o.q,0,0)}
   x.fillStyle=(on||(an==='fill'&&o.i<act))?$('hi').value:$('fg').value;
   if(st==='neon'){x.shadowColor=$('hi').value;x.shadowBlur=size*.45}
   if(st==='shadow'){const f=x.fillStyle;x.fillStyle='#000';x.fillText(o.q,size*.08,size*.08);x.fillStyle=f}
   x.fillText(o.q,0,0);x.restore()}});x.restore()}
const T={hormozi:{font:'Cairo',size:76,fg:'#ffffff',hi:'#ffd400',box:'outline',bc:'#000000',anim:'pop'},neon:{font:'Changa',size:64,fg:'#ffffff',hi:'#00e5ff',box:'neon',anim:'active'},
 calm:{font:'Amiri',size:54,fg:'#ffffff',hi:'#e8c766',box:'box',bc:'#0b3d2e',anim:'fill'},pill:{font:'Tajawal',size:56,fg:'#ffffff',hi:'#19c37d',box:'pill',bc:'#111111',anim:'active'}};
const apply=o=>Object.entries(o).forEach(([k,q])=>{const e=$(k);if(e)e.type==='checkbox'?e.checked=q:e.value=q});
$('tpl').onchange=e=>apply(T[e.target.value]||{});
$('plat').onchange=e=>{const [ar,res,fps,rate]=e.target.value.split('|');if(rate)apply({ar,res,fps,rate})};
const drag=e=>{if(!e.buttons)return;const r=cv.getBoundingClientRect();apply({posx:(e.clientX-r.left)/r.width*100,pos:(e.clientY-r.top)/r.height*100})};
cv.style.touchAction='none';cv.onpointerdown=cv.onpointermove=drag;
const KEYS='clips cues font size fg hi box bc anim intro pos posx rot ar fill bg cx zoom blur dim res fps rate vol sil m1 m2 vvol words weight stroke alpha radius speed'.split(' ');
const load=()=>{try{return JSON.parse(localStorage.projects||'{}')}catch{return{}}};
const list=()=>$('plist').replaceChildren(...Object.keys(load()).map(n=>new Option(n)));
const store=o=>{try{localStorage.projects=JSON.stringify(o);list();say('تم ✓')}catch{say('تعذر الحفظ في المتصفح')}};
$('psave').onclick=()=>{const n=$('pname').value.trim()||'مشروع';store({...load(),[n]:Object.fromEntries(KEYS.map(k=>[k,k==='sil'?$(k).checked:$(k).value]))})};
$('pload').onclick=()=>{const o=load()[$('plist').value];if(o){apply(o);render();say('تم فتح المشروع — اختر نفس الفيديو قبل الفتح')}};
$('pdel').onclick=()=>{const o=load();delete o[$('plist').value];store(o)};list();
$('groq').onclick=run(async()=>{const key=$('gkey').value.trim();if(!key)throw Error('أضف مفتاح Groq');const out=[];
 for(const c of getClips()){const a=await audio();for(let s=c.s;s<c.e;s+=400){say('Groq Whisper يفرّغ '+fmt(s));
  const f=new FormData();f.append('file',new Blob([wavBuf(a.subarray(s*16000,Math.min(c.e,s+400)*16000))]),'a.wav');
  f.append('model','whisper-large-v3');f.append('language','ar');f.append('response_format','verbose_json');f.append('timestamp_granularities[]','word');
  const r=await fetch('https://api.groq.com/openai/v1/audio/transcriptions',{method:'POST',headers:{Authorization:'Bearer '+key},body:f}),q=await r.json();
  if(!r.ok)throw Error(q.error?.message||r.status);const W=q.words||[];
  for(let i=0;i<W.length;i+=+$('words').value){const g=W.slice(i,i+ +$('words').value);out.push({s:s+g[0].start,e:s+g.at(-1).end,t:g.map(o=>o.word.trim()).join(' ')})}}}
 $('cues').value=lines(out)});
(function loop(){draw();requestAnimationFrame(loop)})();

// فترات صمت أطول من 0.7 ثانية
function silences(a){const out=[];let st=null;for(let i=0;i<a.length;i+=800){let q=0;for(let j=i;j<i+800&&j<a.length;j++)q+=a[j]*a[j];
  const quiet=Math.sqrt(q/800)<.012,t=i/16000;if(quiet&&st===null)st=t;if(!quiet&&st!==null){if(t-st>.7)out.push([st+.15,t-.15]);st=null}}return out}
const seekTo=t=>new Promise(r=>{v.onseeked=()=>{v.onseeked=null;r()};v.currentTime=t});

$('exp').onclick=async()=>{ if(busy)return;
 // يجب تفعيل الصوت داخل ضغطة المستخدم (iOS)
 ac||=new AudioContext();ac.resume();voice||=ac.createMediaElementSource(v);
 await run(async()=>{const clips=getClips();if(!window.MediaRecorder||!cv.captureStream)throw Error('متصفحك لا يدعم التصدير، جرّب Chrome');
  const quiet=$('sil').checked?silences(await audio()):[];
  const mf=await musicBlob(),music=mf&&await ac.decodeAudioData(await mf.arrayBuffer());
  const type=['video/mp4;codecs=avc1,mp4a.40.2','video/webm;codecs=vp9,opus','video/webm'].find(t=>MediaRecorder.isTypeSupported(t));
  $('out').textContent='';cancel=false;const id='done:'+$('file').files[0].name+$('file').files[0].size;
  let done_=[];try{if($('resume').checked)done_=JSON.parse(localStorage[id]||'[]')}catch{}
  let lock;try{lock=await navigator.wakeLock?.request('screen')}catch{}
  for(const [n,c] of clips.entries()){
   const tag=c.s+'-'+c.e;if(cancel)break;if(done_.includes(tag))continue;
   say(`تصدير ${n+1} من ${clips.length} — أبقِ الصفحة مفتوحة أمامك`);v.pause();await seekTo(c.s);draw();
   const dest=ac.createMediaStreamDestination();voice.disconnect();const vg=ac.createGain();vg.gain.value=$('vvol').value/100;voice.connect(vg);vg.connect(dest);vg.connect(ac.destination);
   let bg;if(music){bg=ac.createBufferSource();bg.buffer=music;bg.loop=true;const m1=+$('m1').value,m2=+$('m2').value||music.duration;bg.loopStart=m1;bg.loopEnd=m2;const g=ac.createGain();g.gain.value=$('vol').value/100;bg.connect(g).connect(dest);bg.start(0,m1)}
   const rec=new MediaRecorder(new MediaStream([...cv.captureStream(+$('fps').value).getTracks(),...dest.stream.getTracks()]),{mimeType:type,videoBitsPerSecond:$('rate').value*1e6}),parts=[];
   rec.ondataavailable=e=>parts.push(e.data);const done=new Promise(r=>rec.onstop=r);rec.start(1000);await v.play();
   active=rec;while(v.currentTime<c.e&&!v.ended&&!cancel){await new Promise(requestAnimationFrame);$('seek').value=v.currentTime;
    const q=quiet.find(([s,e])=>v.currentTime>=s&&v.currentTime<e-.1);
    if(q){rec.pause();v.pause();await seekTo(Math.min(q[1],c.e));if(v.currentTime>=c.e)break;await v.play();rec.resume()}}
   active=null;v.pause();rec.stop();bg?.stop();await done;if(cancel)break;
   const name=(c.t||'clip').replace(/[\\/:*?"<>|]/g,'').slice(0,50);
   save(new Blob(parts,{type}),`${n+1}-${name}.${type.includes('mp4')?'mp4':'webm'}`);
   done_.push(tag);try{localStorage[id]=JSON.stringify(done_)}catch{}}
  lock?.release()
 })()};

$('share').onclick=()=>{const d={title:'AutoReels',url:location.href};if(navigator.share)navigator.share(d).catch(()=>{});else navigator.clipboard.writeText(d.url).then(()=>say('تم نسخ الرابط'))};

let cancel=false,active=null;
$('stop').onclick=e=>{e.preventDefault();cancel=true};
document.addEventListener('visibilitychange',()=>{if(!active)return;
 if(document.hidden){active.pause();v.pause()}else v.play().then(()=>active?.resume())});
async function retry(url,opt){for(let i=1;;i++){let r;try{r=await fetch(url,opt)}catch(e){if(i>2)throw Error('انقطاع الاتصال')}
  if(r&&(i>2||![429,500,503].includes(r.status))){count();return r}say(`إعادة المحاولة ${i+1} من 3`);await new Promise(q=>setTimeout(q,i*4000))}}
function count(add=1){try{const d=new Date().toLocaleDateString('en-CA');let u=JSON.parse(localStorage.usage||'{}');if(u.d!==d)u={d,n:0};u.n+=add;localStorage.usage=JSON.stringify(u);$('usage').textContent='طلبات Gemini اليوم من هذا المتصفح: '+u.n}catch{}}
count(0);
const db=new Promise((ok,no)=>{const q=indexedDB.open('autoreels',1);q.onupgradeneeded=()=>q.result.createObjectStore('audio');q.onsuccess=()=>ok(q.result);q.onerror=()=>no(q.error)});
const tx=async(mode,fn)=>{const d=await db;return new Promise((ok,no)=>{const t=d.transaction('audio',mode),q=fn(t.objectStore('audio'));t.oncomplete=()=>ok(q.result);t.onerror=()=>no(t.error)})};
const libList=async()=>$('lib').replaceChildren(new Option('بدون / الملف المختار',''),...(await tx('readonly',s=>s.getAllKeys())).map(n=>new Option(n)));
const musicBlob=async()=>$('lib').value?tx('readonly',s=>s.get($('lib').value)):$('music').files[0];
$('madd').onclick=run(async()=>{const f=$('music').files[0];if(!f)throw Error('اختر ملفاً صوتياً أولاً');await tx('readwrite',s=>s.put(f,f.name));await libList();$('lib').value=f.name});
$('mdel').onclick=run(async()=>{if(!$('lib').value)throw Error('اختر صوتاً من المكتبة');await tx('readwrite',s=>s.delete($('lib').value));await libList()});
libList().catch(()=>{});
let song=null,timer;
const stopMix=()=>{clearTimeout(timer);song?.pause();song=null;v.pause();v.volume=1};
$('mix').onclick=async()=>{if(busy)return;if(song)return stopMix();if(!v.duration)return say('اختر فيديو أولاً');
 const a=new Audio();song=a;v.volume=$('vvol').value/100;v.play();
 const f=await musicBlob();if(song!==a)return;
 if(f){a.src=URL.createObjectURL(f);a.volume=$('vol').value/100;a.loop=true;a.onloadedmetadata=()=>{a.currentTime=+$('m1').value;a.play()}}
 timer=setTimeout(stopMix,15000)};
// محاذاة بداية ونهاية كل سطر مع حدود الكلام
$('align').onclick=run(async()=>{const q=silences(await audio()),cues=parse($('cues').value);
 for(const c of cues){const a=q.find(([s,e])=>c.s>s-.2&&c.s<e);if(a&&a[1]<c.e)c.s=a[1];const b=q.find(([s,e])=>c.e>s&&c.e<e+.2);if(b&&b[0]>c.s)c.e=b[0]}
 $('cues').value=lines(cues)});

const off=new Set();let lastFile;
function render(){$('list').replaceChildren(...parse($('clips').value).map((c,i)=>{
 const d=document.createElement('div'),b=document.createElement('input'),p=document.createElement('a'),id=c.s+'-'+c.e;
 d.style.cssText='display:flex;gap:8px;margin-top:6px';b.type='checkbox';b.style.width='auto';b.checked=!off.has(id);
 b.onchange=()=>b.checked?off.delete(id):off.add(id);
 p.href='#';p.textContent=`▶ ${i+1}. ${c.t||'مقطع'} (${Math.round(c.e-c.s)}ث)`;
 p.onclick=e=>{e.preventDefault();if(busy||!v.duration)return;v.currentTime=c.s;v.play();
  v.ontimeupdate=()=>{if(busy||v.currentTime>=c.e){v.ontimeupdate=null;if(!busy)v.pause()}}};
 d.append(b,p);return d}))}
$('clips').oninput=render;
const copy=id=>()=>navigator.clipboard.writeText($(id).value).then(()=>say('تم النسخ'),()=>say('تعذر النسخ'));
$('copyClips').onclick=copy('clips');$('copySrt').onclick=copy('cues');
$('shareVid').onclick=()=>navigator.share({files:[lastFile]}).catch(()=>{});
$('check').onclick=run(async()=>{const r=await fetch('https://generativelanguage.googleapis.com/v1beta/models',{headers:{'x-goog-api-key':$('key').value.trim()}});if(!r.ok)throw Error('المفتاح غير صالح ('+r.status+')')});
const STYLE='font size weight fg hi box bc anim intro pos posx rot words stroke alpha radius speed'.split(' ');
const mine=()=>{if(!$('tpl').querySelector('[value=mine]'))$('tpl').add(new Option('قالبي','mine'))};
try{if(localStorage.mine){T.mine=JSON.parse(localStorage.mine);mine()}}catch{}
$('tsave').onclick=()=>{T.mine=Object.fromEntries(STYLE.map(k=>[k,$(k).value]));mine();try{localStorage.mine=JSON.stringify(T.mine);say('تم حفظ القالب')}catch{say('تعذر الحفظ')}};
try{if(!localStorage.hello){$('hello').showModal();localStorage.hello=1}}catch{}
