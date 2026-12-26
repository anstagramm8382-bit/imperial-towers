'use strict';
const { createClient } = require('@supabase/supabase-js');
const AppInfoParser = require('app-info-parser');
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { pipeline } = require('node:stream/promises');
const { Readable } = require('node:stream');
const fsNative = require('node:fs');

let db;
const STORAGE_BUCKET='iraq-store-files';

function githubEncryptionKey(){
 const secret=process.env.SUPABASE_SERVICE_ROLE_KEY;
 if(!secret)throw Object.assign(Error('إعداد الخادم غير مكتمل'),{status:503});
 return crypto.createHash('sha256').update('IRAQ_STORE_GITHUB_TOKEN_V1:'+secret).digest();
}
function encryptGithubToken(token){
 const iv=crypto.randomBytes(12),cipher=crypto.createCipheriv('aes-256-gcm',githubEncryptionKey(),iv);
 const encrypted=Buffer.concat([cipher.update(token,'utf8'),cipher.final()]);
 return {v:1,iv:iv.toString('base64url'),tag:cipher.getAuthTag().toString('base64url'),data:encrypted.toString('base64url')};
}
function decryptGithubToken(payload){
 if(!payload||payload.v!==1) return '';
 try{
  const decipher=crypto.createDecipheriv('aes-256-gcm',githubEncryptionKey(),Buffer.from(payload.iv,'base64url'));
  decipher.setAuthTag(Buffer.from(payload.tag,'base64url'));
  return Buffer.concat([decipher.update(Buffer.from(payload.data,'base64url')),decipher.final()]).toString('utf8');
 }catch{return '';}
}
async function githubTokenFor(profile,client){
 const {data:user,error}=await client.auth.admin.getUserById(profile.id);
 if(error)throw error;
 const encrypted=user?.app_metadata?.github_token_encrypted;
 const token=decryptGithubToken(encrypted);
 if(!token){
  const message=encrypted
   ? 'بيانات توكن GitHub محفوظة، لكن تعذر فك تشفيرها. أعد ربط التوكن مرة واحدة بعد تحديث النظام.'
   : 'ماكو توكن محفوظ لهذا الحساب. اربط GitHub بإدخال التوكن من داخل التطبيق.';
  throw Object.assign(Error(message),{status:409});
 }
 return token;
}
async function githubRequest(pathname,token,options={}){
 const headers={accept:'application/vnd.github+json',authorization:'Bearer '+token,'x-github-api-version':'2022-11-28','user-agent':'IRAQ-STORE'};
 const request={method:options.method||'GET',headers};
 if(options.body){headers['content-type']='application/json';request.body=JSON.stringify(options.body);}
 const response=await fetch('https://api.github.com'+pathname,request);
 const raw=await response.text();
 let data={};try{data=raw?JSON.parse(raw):{};}catch{data={message:raw.slice(0,500)};}
 if(!response.ok)throw Object.assign(Error('GitHub API: '+(data.message||response.statusText)),{status:response.status>=400&&response.status<500?response.status:502});
 return data;
}
async function githubRepositoriesFor(profile,client){
 const token=await githubTokenFor(profile,client);
 const account=await githubRequest('/user',token);
 const repositories=[];
 for(let page=1;page<=10;page++){
  const result=await githubRequest('/user/repos?per_page=100&sort=updated&affiliation=owner%2Ccollaborator%2Corganization_member&page='+page,token);
  const batch=Array.isArray(result)?result:[];
  repositories.push(...batch.map(r=>({id:Number(r.id),full_name:r.full_name,private:!!r.private,default_branch:r.default_branch||'main',permissions:r.permissions||{}})));
  if(batch.length<100)break;
 }
 const {data:user,error}=await client.auth.admin.getUserById(profile.id);
 if(error)throw error;
 return {repositories,account:account.login||'',selected:user?.app_metadata?.github_selected_repository||null};
}

function setup(){
  const names=['SUPABASE_URL','SUPABASE_SERVICE_ROLE_KEY'];
  const missing=names.filter(k=>!process.env[k]);
  if(missing.length) throw Object.assign(Error('إعدادات الخادم غير مكتملة: '+missing.join(', ')),{status:503});
  db ||= createClient(process.env.SUPABASE_URL,process.env.SUPABASE_SERVICE_ROLE_KEY,{auth:{persistSession:false,autoRefreshToken:false}});
  return db;
}
const send=(res,status,obj)=>{res.statusCode=status;res.setHeader('content-type','application/json; charset=utf-8');res.setHeader('cache-control','no-store');res.end(JSON.stringify(obj));};
async function readBody(req){if(req.body&&typeof req.body==='object')return req.body;let s='';for await(const c of req){s+=c;if(s.length>1000000)throw Error('Request too large');}return s?JSON.parse(s):{};}
const clean=v=>String(v??'').trim();
const makeKey=(folder,ext,owner='')=>folder+'/'+(owner?owner+'/':'')+crypto.randomUUID()+'.'+ext;
const r2Ready=()=>['R2_ACCOUNT_ID','R2_ACCESS_KEY_ID','R2_SECRET_ACCESS_KEY','R2_BUCKET'].every(n=>process.env[n]);
function presign({method,host,path,accessKey,secret,region='auto',expires=3600,headers={},query={},now=new Date()}){
 const enc=v=>encodeURIComponent(String(v)).replace(/[!'()*]/g,c=>'%'+c.charCodeAt(0).toString(16).toUpperCase());
 const date=now.toISOString().replace(/[-:]|\.\d{3}/g,''),scope=date.slice(0,8)+'/'+region+'/s3/aws4_request';
 const all={host,...headers},names=Object.keys(all).sort();
 const q={...query,'X-Amz-Algorithm':'AWS4-HMAC-SHA256','X-Amz-Credential':accessKey+'/'+scope,'X-Amz-Date':date,'X-Amz-Expires':String(expires),'X-Amz-SignedHeaders':names.join(';')};
 const qs=Object.keys(q).sort().map(k=>enc(k)+'='+enc(q[k])).join('&'),uri=path.split('/').map(enc).join('/');
 const canonical=[method,uri,qs,names.map(n=>n+':'+all[n]+'\n').join(''),names.join(';'),'UNSIGNED-PAYLOAD'].join('\n');
 const hmac=(k,v)=>crypto.createHmac('sha256',k).update(v).digest();
 const signingKey=hmac(hmac(hmac(hmac('AWS4'+secret,date.slice(0,8)),region),'s3'),'aws4_request');
 const signature=hmac(signingKey,['AWS4-HMAC-SHA256',date,scope,crypto.createHash('sha256').update(canonical).digest('hex')].join('\n')).toString('hex');
 return 'https://'+host+uri+'?'+qs+'&X-Amz-Signature='+signature;
}
const r2Url=(method,key,extra={})=>presign({method,host:process.env.R2_ACCOUNT_ID+'.r2.cloudflarestorage.com',path:'/'+process.env.R2_BUCKET+'/'+key.slice(3),accessKey:process.env.R2_ACCESS_KEY_ID,secret:process.env.R2_SECRET_ACCESS_KEY,region:'auto',expires:3600,...extra});
const R2_SHARED_LIMIT_BYTES=10*1024*1024*1024;
const xmlValue=(xml,tag)=>{const m=xml.match(new RegExp('<'+tag+'>([\\s\\S]*?)</'+tag+'>'));return m?m[1].replace(/&amp;/g,'&').replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/&quot;/g,'"').replace(/&apos;/g,"'"):'';};
async function r2StorageStats(){
 if(!r2Ready())throw Object.assign(Error('تخزين R2 غير مهيأ؛ لا يمكن التحقق من الحصة المشتركة'),{status:503});
 let bytes=0,count=0,token='',pages=0;
 do{
  const query={'list-type':'2',...(token?{'continuation-token':token}:{})};
  const url=presign({method:'GET',host:process.env.R2_ACCOUNT_ID+'.r2.cloudflarestorage.com',path:'/'+process.env.R2_BUCKET,accessKey:process.env.R2_ACCESS_KEY_ID,secret:process.env.R2_SECRET_ACCESS_KEY,region:'auto',expires:60,query});
  const response=await fetch(url);
  if(!response.ok)throw Object.assign(Error('تعذر قراءة إحصائيات تخزين R2 ('+response.status+')'),{status:503});
  const xml=await response.text();
  for(const match of xml.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)){const size=Number(xmlValue(match[1],'Size'));if(Number.isFinite(size)&&size>=0){bytes+=size;count++;}}
  if(!/<IsTruncated>true<\/IsTruncated>/.test(xml)){token='';break;}
  token=xmlValue(xml,'NextContinuationToken');if(!token)throw Object.assign(Error('تعذر إكمال قراءة ملفات R2'),{status:503});
  pages++;if(pages>10000)throw Object.assign(Error('تجاوز فحص التخزين الحد الآمن للصفحات'),{status:503});
 }while(token);
 return {bytes,count};
}
async function legacySupabaseStorageStats(){
 const storage=setup().storage.from(STORAGE_BUCKET);let bytes=0,count=0,visited=0;
 async function walk(prefix=''){
  let offset=0;
  while(true){
   const {data,error}=await storage.list(prefix,{limit:1000,offset});if(error)throw error;
   const entries=data||[];
   for(const item of entries){
    if(++visited>1000000)throw Object.assign(Error('تجاوز فحص ملفات Supabase الحد الآمن'),{status:503});
    if(item.id||item.metadata){const size=Number(item.metadata?.size||0);if(Number.isFinite(size)&&size>=0){bytes+=size;count++;}}
    else await walk(prefix+item.name+'/');
   }
   if(entries.length<1000)break;offset+=entries.length;
  }
 }
 await walk('');return {bytes,count};
}
async function legacyVercelBlobStats(){
 if(!process.env.BLOB_READ_WRITE_TOKEN)return {bytes:0,count:0,tracked:false};
 const {list}=await import('@vercel/blob');let bytes=0,count=0,cursor='',pages=0,hasMore=true;
 while(hasMore){
  const page=await list({limit:1000,...(cursor?{cursor}:{})});
  for(const blob of page.blobs||[]){bytes+=Number(blob.size||0);count++;}
  hasMore=!!page.hasMore;cursor=page.cursor||'';pages++;
  if(hasMore&&!cursor)throw Object.assign(Error('تعذر إكمال قراءة ملفات Vercel Blob القديمة'),{status:503});
  if(pages>10000)throw Object.assign(Error('تجاوز فحص Vercel Blob الحد الآمن'),{status:503});
 }
 return {bytes,count,tracked:true};
}
async function sharedStorageStats(){
 const [r2,supabase,vercelBlob]=await Promise.all([r2StorageStats(),legacySupabaseStorageStats(),legacyVercelBlobStats()]);
 const bytes=r2.bytes+supabase.bytes+vercelBlob.bytes,count=r2.count+supabase.count+vercelBlob.count;
 return {bytes,count,limitBytes:R2_SHARED_LIMIT_BYTES,remainingBytes:Math.max(0,R2_SHARED_LIMIT_BYTES-bytes),percent:Math.min(100,bytes/R2_SHARED_LIMIT_BYTES*100),full:bytes>=R2_SHARED_LIMIT_BYTES,providers:{r2,supabase,vercelBlob}};
}
const ownedApkKey=(key,userId)=>{
 if(typeof key!=='string'||key.includes('..'))return false;
 if(/^r2:apks\/[0-9a-f-]{36}\/[0-9a-f-]{36}\.apk$/i.test(key))return key.startsWith('r2:apks/'+userId+'/');
 if(/^apps\/[0-9a-f-]{36}\/[0-9a-f-]{36}\.apk$/i.test(key))return key.startsWith('apps/'+userId+'/');
 try{const u=new URL(key);return u.hostname.endsWith('.public.blob.vercel-storage.com')&&u.pathname.startsWith('/apks/'+userId+'/')&&/\.apk$/i.test(u.pathname);}
 catch{return false;}
};
async function r2DeleteObject(key,label){
 const response=await fetch(r2Url('DELETE',key));
 if(response.ok||response.status===404)return;
 const body=(await response.text().catch(()=>'' )).slice(0,12000);
 const code=xmlValue(body,'Code'),message=xmlValue(body,'Message');
 const detail=[code,message].filter(Boolean).join(': ');
 throw Object.assign(Error('فشل حذف '+label+' من R2 ('+response.status+')'+(detail?' — '+detail:'')),{status:response.status===403?403:502});
}
async function deleteStoredApk(key,ownerId){
 if(typeof key!=='string'||!ownedApkKey(key,ownerId))throw Object.assign(Error('مفتاح ملف APK غير آمن أو لا يخص مالك التطبيق'),{status:409});
 if(key.startsWith('r2:')){
  if(!r2Ready())throw Object.assign(Error('إعدادات R2 غير مكتملة؛ لم يتم حذف الملف'),{status:503});
  await r2DeleteObject(key,'ملف APK');
  return 'r2';
 }
 if(/^apps\/[0-9a-f-]{36}\/[0-9a-f-]{36}\.apk$/i.test(key)){
  const {error}=await setup().storage.from(STORAGE_BUCKET).remove([key]);
  if(error)throw error;
  return 'supabase';
 }
 if(/^https:\/\//i.test(key)){
  if(!process.env.BLOB_READ_WRITE_TOKEN)throw Object.assign(Error('ملف APK قديم في Vercel Blob ولا يوجد توكن حذف مهيأ'),{status:503});
  const {del}=await import('@vercel/blob');await del(key,{token:process.env.BLOB_READ_WRITE_TOKEN});return 'vercelBlob';
 }
}
const ownedImageKey=(key,userId)=>{
 if(typeof key!=='string'||key.includes('..'))return false;
 const id=String(userId).toLowerCase();
 const r2=key.match(/^r2:images\/(?:profiles\/)?([0-9a-f-]{36})\/([0-9a-f-]{36})\.(png|jpg|webp)$/i);
 if(r2)return r2[1].toLowerCase()===id;
 const legacy=key.match(/^images\/(?:profiles\/)?([0-9a-f-]{36})\/([0-9a-f-]{36})\.(png|jpg|webp)$/i);
 if(legacy)return legacy[1].toLowerCase()===id;
 return /^images\/[a-zA-Z0-9._-]+$/.test(key);
};
async function deleteStoredImage(key,ownerId){
 if(!ownedImageKey(key,ownerId)||/^images\/[a-zA-Z0-9._-]+$/.test(key))throw Object.assign(Error('مفتاح الصورة غير آمن أو لا يخص مالك التطبيق'),{status:409});
 if(key.startsWith('r2:')){
  if(!r2Ready())throw Object.assign(Error('إعدادات R2 غير مكتملة؛ لم يتم حذف الصورة'),{status:503});
  await r2DeleteObject(key,'الصورة');
  return 'r2';
 }
 const {error}=await setup().storage.from(STORAGE_BUCKET).remove([key]);
 if(error)throw error;
 return 'supabase';
}
async function signed(key,upload=false,download=false,expiresIn=180){
 const storage=setup().storage.from(STORAGE_BUCKET);
 if(upload){
  const {data,error}=await storage.createSignedUploadUrl(key);
  if(error)throw error;
  return data.signedUrl;
 }
 const {data,error}=await storage.createSignedUrl(key,expiresIn,download?{download:true}:undefined);
 if(error)throw error;
 return data.signedUrl;
}
const fileUrl=async(key,download=false)=>typeof key==='string'&&key.startsWith('r2:')?r2Url('GET',key,download?{query:{'response-content-disposition':'attachment; filename="app.apk"'}}:{}):/^https:\/\//i.test(key)?key:signed(key,false,download);
async function actor(req){
 const token=String(req.headers.authorization||'').replace(/^Bearer\s+/i,'');
 if(!token)return null;
 const {data,error}=await db.auth.getUser(token);if(error||!data.user)return null;
 let {data:p,error:pe}=await db.from('nexora_profiles').select('*').eq('id',data.user.id).maybeSingle();
 if(pe)throw pe;
 const email=String(data.user.email||'').toLowerCase();
 const isStoreOwner=email==='mmdeedn@gmail.com'&&!!data.user.email_confirmed_at;
 if(!p){
  const display=(isStoreOwner?'Ali':String(data.user.user_metadata?.display_name||data.user.email?.split('@')[0]||'مستخدم جديد')).slice(0,80);
  const {error:ie}=await db.from('nexora_profiles').insert({id:data.user.id,email,display_name:display,role:'user',status:'active',permissions:[]});
  if(ie && !String(ie.code||'').includes('23505'))throw ie;
  const again=await db.from('nexora_profiles').select('*').eq('id',data.user.id).single();
  if(again.error)throw again.error;p=again.data;
 }
 if(email && p.email !== email){
  const {data:updated,error}=await db.from('nexora_profiles').update({email}).eq('id',data.user.id).select('*').single();
  if(error)throw error;p=updated;
 }
 // Promote only the verified owner email; never trust user-editable metadata for roles.
 if(isStoreOwner && (p.role!=='super_admin'||p.status!=='active')){
  const {data:updated,error}=await db.from('nexora_profiles').update({role:'super_admin',status:'active'}).eq('id',data.user.id).select('*').single();
  if(error)throw error;p=updated;
 }
 return {user:data.user,profile:p};
}
async function developerAppLimit(profile){
 const {data:setting,error:settingError}=await db.from('nexora_settings').select('value').eq('key','max_apps_per_developer').maybeSingle();
 if(settingError)throw settingError;
 const raw=Number(setting?.value ?? 10);
 const limit=Number.isFinite(raw)?Math.max(1,Math.min(1000,Math.floor(raw))):10;
 const {count,error}=await db.from('nexora_apps').select('id',{count:'exact',head:true}).eq('owner_id',profile.id);
 if(error)throw error;
 return {limit,count:count||0};
}
function can(p,permission){return p?.role==='super_admin'||(p?.role==='admin'&&(p.permissions||[]).includes(permission))||(p?.role==='moderator'&&['apps','reports'].includes(permission));}
function requirePermission(p,permission){if(!can(p,permission))throw Object.assign(Error('غير مصرح'),{status:403});}
async function audit(p,action,target,changes={}){await db.from('nexora_audit_log').insert({actor_id:p.id,actor_name:p.display_name||'',action,target:String(target||''),changes});}
function normalizeApkAppName(value){
 if(Array.isArray(value)){
  for(const item of value){const name=normalizeApkAppName(item);if(name)return name;}
  return '';
 }
 if(value&&typeof value==='object'){
  for(const key of ['default','en','en-US','value','text','label']){
   if(Object.prototype.hasOwnProperty.call(value,key)){
    const name=normalizeApkAppName(value[key]);if(name)return name;
   }
  }
  return '';
 }
 if(typeof value!=='string')return '';
 const name=value.replace(/\u0000/g,'').replace(/\s+/g,' ').trim();
 if(!name||/^resourceId:/i.test(name)||/^@[0-9a-fx]+$/i.test(name))return '';
 return name.slice(0,80);
}
async function apkInfo(key){
 const url=await fileUrl(key);
 const response=await fetch(url);if(!response.ok)throw Error('تعذر قراءة ملف APK');
 const tmp=path.join(os.tmpdir(),crypto.randomUUID()+'.apk');
 try{
  if(!response.body)throw Error('ملف APK فارغ');
  await pipeline(Readable.fromWeb(response.body),fsNative.createWriteStream(tmp));
  const stat=await fs.stat(tmp);
  if(stat.size<100||stat.size>500*1024*1024)throw Error('حجم APK غير صالح (الحد الأقصى 500 ميغابايت)');
  const handle=await fs.open(tmp,'r');const head=Buffer.alloc(2);await handle.read(head,0,2,0);await handle.close();
  if(head.toString()!=='PK')throw Error('الملف ليس APK صالحاً');
  const sha=crypto.createHash('sha256');for await(const chunk of fsNative.createReadStream(tmp))sha.update(chunk);
  const parsed=await new AppInfoParser(tmp).parse();const x=parsed.apk||parsed;
  const appName=normalizeApkAppName(x.application?.label)||normalizeApkAppName(x.label)||normalizeApkAppName(parsed.application?.label);
  return {size:stat.size,sha256:sha.digest('hex'),name:appName,package:x.package||x.packageName||'',version:x.versionName||x.version||'1.0',code:Number(x.versionCode||1),minSdk:Number(x.usesSdk?.minSdkVersion||x.minSdkVersion||0),icon:parsed.icon||x.icon||null};
 }finally{await fs.unlink(tmp).catch(()=>{});}
}
function applyCors(req,res){
 const origin=String(req.headers.origin||'');
 let trustedVercelOrigin=false;
 try{
  const parsed=new URL(origin);
  trustedVercelOrigin=parsed.protocol==='https:' &&
   /^imperial-towers(?:-[a-z0-9-]+)*\.vercel\.app$/i.test(parsed.hostname);
 }catch{}
 const allowed=new Set(['https://anstagramm8382-bit.github.io',process.env.STORE_ORIGIN].filter(Boolean));
 if(allowed.has(origin)||trustedVercelOrigin) res.setHeader('access-control-allow-origin',origin);
 res.setHeader('vary','Origin');
 res.setHeader('access-control-allow-methods','GET, POST, OPTIONS');
 res.setHeader('access-control-allow-headers','Content-Type, Authorization');
 res.setHeader('access-control-max-age','86400');
}
module.exports=async function(req,res){
 try{
  applyCors(req,res);
  if(req.method==='OPTIONS'){res.statusCode=204;return res.end();}
  const url=new URL(req.url,'https://iraq-store.local'),a=url.searchParams.get('a');
  if(a==='config'){
   const missing=['SUPABASE_URL','SUPABASE_ANON_KEY'].filter(k=>!process.env[k]);
   if(missing.length)return send(res,500,{error:'Server configuration incomplete: '+missing.join(', ')});
   return send(res,200,{url:process.env.SUPABASE_URL,key:process.env.SUPABASE_ANON_KEY});
  }
  const b=await readBody(req),client=setup();
  if(a==='github_connect'){
   const current=await actor(req),profile=current?.profile;
   if(!profile||profile.status==='banned')return send(res,401,{error:'سجّل الدخول أولاً'});
   if(!['developer','super_admin'].includes(profile.role))return send(res,403,{error:'ميزة GitHub متاحة للمطورين فقط'});
   const token=await githubTokenFor(profile,client);
   const account=await githubRequest('/user',token);
   return send(res,200,{connected:true,account:account.login||''});
  }
  if(a==='github_save_token'){
   const current=await actor(req),profile=current?.profile;
   if(!profile||profile.status==='banned')return send(res,401,{error:'سجّل الدخول أولاً'});
   if(!['developer','super_admin'].includes(profile.role))return send(res,403,{error:'ميزة GitHub متاحة للمطورين فقط'});
   const token=clean(b.token);
   if(!/^github_pat_[A-Za-z0-9_]+$/.test(token)&&!/^ghp_[A-Za-z0-9]+$/.test(token))return send(res,400,{error:'صيغة التوكن غير صحيحة. استخدم Fine-grained أو Classic Personal Access Token.'});
   const account=await githubRequest('/user',token);
   const {data:user,error}=await client.auth.admin.getUserById(profile.id);if(error)throw error;
   const meta={...(user.app_metadata||{}),github_token_encrypted:encryptGithubToken(token),github_account_login:account.login||'',github_token_saved_at:new Date().toISOString()};
   delete meta.github_app_installation_id;delete meta.github_account_type;delete meta.github_connected_at;
   const {error:updateError}=await client.auth.admin.updateUserById(profile.id,{app_metadata:meta});if(updateError)throw updateError;
   // Verify persistence through the same Supabase Admin read path used by later requests.
   const {data:verifiedUser,error:verifyError}=await client.auth.admin.getUserById(profile.id);
   if(verifyError)throw verifyError;
   const verifiedToken=decryptGithubToken(verifiedUser?.app_metadata?.github_token_encrypted);
   if(!verifiedToken||verifiedToken!==token)throw Object.assign(Error('تم فحص التوكن لكن تعذر تأكيد حفظه بالحساب. أعد المحاولة مرة واحدة.'),{status:503});
   return send(res,200,{ok:true,saved:true,account:account.login||''});
  }
  if(a==='github_create_repository'){
   const current=await actor(req),profile=current?.profile;
   if(!profile||profile.status==='banned')return send(res,401,{error:'سجّل الدخول أولاً'});
   if(!['developer','super_admin'].includes(profile.role))return send(res,403,{error:'ميزة GitHub متاحة للمطورين فقط'});
   const name=clean(b.name);
   if(!/^[A-Za-z0-9_.-]{1,100}$/.test(name)||name==='.'||name==='..')return send(res,400,{error:'اسم المستودع غير صالح. استخدم أحرفاً إنجليزية وأرقاماً وشرطة فقط.'});
   const token=await githubTokenFor(profile,client);
   let created;
   try{
    created=await githubRequest('/user/repos',token,{method:'POST',body:{name,description:clean(b.description).slice(0,350)||'Repository managed by IRAQ STORE',private:b.private!==false,auto_init:true}});
   }catch(error){
    if(error.status===403||/Resource not accessible by personal access token|permission/i.test(String(error.message||''))){
     return send(res,403,{error:'التوكن لا يملك صلاحية إنشاء مستودع. أنشئ Fine-grained token واختر All repositories ثم أضف Repository creation: Read and write وContents: Read and write وMetadata: Read-only. أو استخدم Classic token بصلاحية repo.'});
    }
    if(error.status===422)return send(res,409,{error:'اسم المستودع مستخدم مسبقاً في حساب GitHub. غيّر الاسم أو اختر المستودع الموجود من القائمة.'});
    throw error;
   }
   const selected={id:Number(created.id),full_name:created.full_name,private:!!created.private,default_branch:created.default_branch||'main'};
   const {data:user,error}=await client.auth.admin.getUserById(profile.id);if(error)throw error;
   const meta={...(user.app_metadata||{}),github_selected_repository:selected,github_account_login:created.owner?.login||user.app_metadata?.github_account_login||''};
   const {error:updateError}=await client.auth.admin.updateUserById(profile.id,{app_metadata:meta});if(updateError)throw updateError;
   return send(res,201,{ok:true,repository:selected});
  }
  if(a==='github_disconnect'){
   const current=await actor(req),profile=current?.profile;
   if(!profile||profile.status==='banned')return send(res,401,{error:'سجّل الدخول أولاً'});
   if(!['developer','super_admin'].includes(profile.role))return send(res,403,{error:'ميزة GitHub متاحة للمطورين فقط'});
   const {data:user,error}=await client.auth.admin.getUserById(profile.id);if(error)throw error;
   const meta={...(user.app_metadata||{})};delete meta.github_token_encrypted;delete meta.github_account_login;delete meta.github_token_saved_at;delete meta.github_selected_repository;
   const {error:updateError}=await client.auth.admin.updateUserById(profile.id,{app_metadata:meta});if(updateError)throw updateError;
   return send(res,200,{ok:true});
  }
  if(a==='github_status'){
   const current=await actor(req),profile=current?.profile;
   if(!profile||profile.status==='banned')return send(res,401,{error:'سجّل الدخول أولاً'});
   if(!['developer','super_admin'].includes(profile.role))return send(res,403,{error:'ميزة GitHub متاحة للمطورين فقط'});
   const {data:user,error}=await client.auth.admin.getUserById(profile.id);if(error)throw error;
   const token=decryptGithubToken(user?.app_metadata?.github_token_encrypted);
   return send(res,200,{connected:!!token,account:user?.app_metadata?.github_account_login||''});
  }
  if(a==='github_repositories'){
   const current=await actor(req),profile=current?.profile;
   if(!profile||profile.status==='banned')return send(res,401,{error:'سجّل الدخول أولاً'});
   if(!['developer','super_admin'].includes(profile.role))return send(res,403,{error:'ميزة GitHub متاحة للمطورين فقط'});
   const result=await githubRepositoriesFor(profile,client);
   return send(res,200,result);
  }
  if(a==='github_select_repository'){
   const current=await actor(req),profile=current?.profile;
   if(!profile||profile.status==='banned')return send(res,401,{error:'سجّل الدخول أولاً'});
   if(!['developer','super_admin'].includes(profile.role))return send(res,403,{error:'ميزة GitHub متاحة للمطورين فقط'});
   const repoId=Number(b.repository_id),fullName=clean(b.full_name);
   if(!Number.isSafeInteger(repoId)||repoId<=0||!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(fullName))return send(res,400,{error:'بيانات المستودع غير صالحة'});
   const result=await githubRepositoriesFor(profile,client);
   const selected=result.repositories.find(r=>r.id===repoId&&r.full_name.toLowerCase()===fullName.toLowerCase());
   if(!selected)return send(res,403,{error:'هذا المستودع غير متاح للتوكن الحالي. تحقق من صلاحية Contents.'});
   const {data:user,error}=await client.auth.admin.getUserById(profile.id);if(error)throw error;
   const meta={...(user.app_metadata||{}),github_selected_repository:{id:selected.id,full_name:selected.full_name,private:selected.private,default_branch:selected.default_branch}};
   const {error:updateError}=await client.auth.admin.updateUserById(profile.id,{app_metadata:meta});if(updateError)throw updateError;
   return send(res,200,{ok:true,selected:meta.github_selected_repository});
  }
  if(a==='media'){const k=url.searchParams.get('k')||'',legacy=/^(images|brand)\/[a-zA-Z0-9_./-]+$/.test(k),current=/^r2:images\/[a-zA-Z0-9_./-]+$/.test(k);if((!legacy&&!current)||k.includes('..'))return send(res,400,{error:'مفتاح ملف غير صالح'});res.statusCode=302;res.setHeader('cache-control','public, max-age=300, stale-while-revalidate=600');res.setHeader('location',await fileUrl(k));return res.end();}
  if(a==='blob_upload')return send(res,410,{error:'تم إيقاف الرفع إلى Vercel Blob. استخدم مخزن R2 المشترك.'});
  const who=await actor(req),p=who?.profile;if(!p||p.status==='banned')return send(res,401,{error:'سجّل الدخول أولاً'});
  if(a==='web_build'){
   if(!['developer','super_admin'].includes(p.role))return send(res,403,{error:'تحويل المواقع إلى APK متاح للمطورين فقط'});
   const zipKey=clean(b.key);
   if(!/^r2:web\/[0-9a-f-]{36}\/[0-9a-f-]{36}\.zip$/i.test(zipKey)||!zipKey.startsWith('r2:web/'+p.id+'/'))return send(res,400,{error:'ملف ZIP يجب أن يكون مرفوعاً إلى R2 من حسابك'});
   const source=new URL(r2Url('GET',zipKey,{expires:604800}));
   const appName=clean(b.name),packageName=clean(b.package);
   if(appName.length<2||appName.length>80)return send(res,400,{error:'اسم التطبيق يجب أن يكون بين حرفين و80 حرفاً'});
   if(!/^[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z][A-Za-z0-9_]*){1,5}$/.test(packageName))return send(res,400,{error:'اسم الحزمة غير صالح، مثال: com.example.myapp'});
   const token=await githubTokenFor(p,client);
   const linked=await githubRepositoriesFor(p,client);
   const selected=linked.repositories.find(r=>r.id===Number(linked.selected?.id)&&r.full_name===linked.selected?.full_name);
   if(!selected)return send(res,409,{error:'اختر مستودع GitHub من صفحة الربط أولاً'});
   const [owner,repoName]=selected.full_name.split('/');
   const workflows=await githubRequest('/repos/'+encodeURIComponent(owner)+'/'+encodeURIComponent(repoName)+'/actions/workflows?per_page=100',token);
   const candidates=(workflows.workflows||[]).filter(w=>w.state==='active'&&/\.(yml|yaml)$/i.test(w.path||''));
   let chosen=null,inputs=null;
   for(const workflow of candidates){
    const filePath=String(workflow.path||'').split('/').map(encodeURIComponent).join('/');
    let file;
    try{file=await githubRequest('/repos/'+encodeURIComponent(owner)+'/'+encodeURIComponent(repoName)+'/contents/'+filePath+'?ref='+encodeURIComponent(selected.default_branch||'main'),token);}catch{continue;}
    if(!file.content||file.encoding!=='base64')continue;
    const yaml=Buffer.from(file.content.replace(/\s/g,''),'base64').toString('utf8');
    const dispatchAt=yaml.indexOf('workflow_dispatch:');
    if(dispatchAt<0)continue;
    const dispatchBlock=yaml.slice(dispatchAt,dispatchAt+6000);
    const hasInput=key=>new RegExp('^\\s{6}'+key+':\\s*','m').test(dispatchBlock);
    const urlKey=['url','source_url','zip_url'].find(hasInput);
    const nameKey=['name','app_name'].find(hasInput);
    const packageKey=['package','package_name','application_id'].find(hasInput);
    if(urlKey&&nameKey&&packageKey){chosen=workflow;inputs={[urlKey]:source.href,[nameKey]:appName,[packageKey]:packageName};break;}
   }
   if(!chosen)return send(res,409,{error:'المستودع المحدد لا يحتوي سير عمل GitHub Actions يدعم workflow_dispatch ومدخلات رابط ZIP واسم التطبيق واسم الحزمة. أضف سير عمل البناء أولاً أو اختر مستودعاً مجهزاً.'});
   try{
    await githubRequest('/repos/'+encodeURIComponent(owner)+'/'+encodeURIComponent(repoName)+'/actions/workflows/'+chosen.id+'/dispatches',token,{method:'POST',body:{ref:selected.default_branch||'main',inputs}});
   }catch(error){
    if(error.status===403)return send(res,403,{error:'توكن GitHub لا يملك صلاحية Actions: write لتشغيل البناء. أضف صلاحية Actions ثم أعد ربط التوكن.'});
    throw error;
   }
   const workflowUrl='https://github.com/'+selected.full_name+'/actions/workflows/'+String(chosen.path).split('/').map(encodeURIComponent).join('/');
   await audit(p,'start_web_build',selected.full_name,{workflow_id:chosen.id,workflow_path:chosen.path,package:packageName});
   return send(res,200,{ok:true,url:workflowUrl,workflow:chosen.name,repository:selected.full_name});
  }
  const ownApp=async id=>{const {data,error}=await client.from('nexora_apps').select('*').eq('id',id).maybeSingle();if(error)throw error;if(!data||(data.owner_id!==p.id&&!can(p,'apps')))throw Object.assign(Error('التطبيق غير موجود أو غير مصرح'),{status:404});return data;};
  if(a==='bootstrap'){
   const avatarKey=clean(who.user.user_metadata?.avatar_key);let avatarUrl=null;
   if((avatarKey.startsWith('images/profiles/'+p.id+'/')||avatarKey.startsWith('r2:images/profiles/'+p.id+'/'))&&/\.(png|jpg|webp)$/i.test(avatarKey)){try{avatarUrl=await fileUrl(avatarKey);}catch(e){console.error('avatar signed URL:',e.message);}}
   return send(res,200,{ok:true,profile:{...p,avatar_key:avatarKey||null,avatar_url:avatarUrl}});
  }
  if(a==='profile_avatar_upload_url'){
   const types={'image/png':'png','image/jpeg':'jpg','image/webp':'webp'},type=clean(b.type),size=Number(b.size);
   if(!r2Ready())return send(res,503,{error:'تخزين R2 غير مهيأ؛ لا يمكن رفع الصورة ضمن الحصة المشتركة.'});
   if(!types[type])return send(res,400,{error:'اختر صورة PNG أو JPG أو WEBP'});
   if(!Number.isInteger(size)||size<1||size>3*1024*1024)return send(res,400,{error:'حجم الصورة يجب ألا يتجاوز 3 ميغابايت'});
   const stats=await sharedStorageStats();if(stats.bytes+size>R2_SHARED_LIMIT_BYTES)return send(res,507,{error:'امتلأت المساحة المشتركة للعراق ستور (10GB).',usedBytes:stats.bytes,limitBytes:R2_SHARED_LIMIT_BYTES,remainingBytes:stats.remainingBytes});
   const key='r2:images/profiles/'+p.id+'/'+crypto.randomUUID()+'.'+types[type],put=r2Url('PUT',key,{headers:{'content-length':String(size),'content-type':type,'if-none-match':'*'}});
   return send(res,200,{key,put});
  }
  if(a==='profile_avatar_set'){
   const key=clean(b.key),legacy=/^images\/profiles\/[0-9a-f-]{36}\/[0-9a-f-]{36}\.(png|jpg|webp)$/i.test(key)&&key.startsWith('images/profiles/'+p.id+'/'),current=/^r2:images\/profiles\/[0-9a-f-]{36}\/[0-9a-f-]{36}\.(png|jpg|webp)$/i.test(key)&&key.startsWith('r2:images/profiles/'+p.id+'/');
   if(!legacy&&!current)return send(res,400,{error:'مسار صورة الملف الشخصي غير صالح'});
   const {data:user,error:ue}=await client.auth.admin.getUserById(p.id);if(ue)throw ue;
   const previousKey=clean(user.user_metadata?.avatar_key);
   const metadata={...(user.user_metadata||{}),avatar_key:key};const {error:se}=await client.auth.admin.updateUserById(p.id,{user_metadata:metadata});if(se)throw se;
   const avatarUrl=await fileUrl(key);let oldImageRemoved=false;
   if(previousKey&&previousKey!==key&&ownedImageKey(previousKey,p.id)){try{await deleteStoredImage(previousKey,p.id);oldImageRemoved=true;}catch(e){console.error('old avatar cleanup pending',e.message);}}
   await audit(p,'update_profile_avatar',p.id,{avatar_key:key,old_image_removed:oldImageRemoved});
   return send(res,200,{ok:true,avatar_key:key,avatar_url:avatarUrl,old_image_removed:oldImageRemoved});
  }
  if(a==='view'){
   const appId=clean(b.app_id);
   if(!/^[0-9a-f-]{36}$/i.test(appId))return send(res,400,{error:'معرّف التطبيق غير صالح'});
   const {data:app,error:appError}=await client.from('nexora_apps').select('id,owner_id,is_published').eq('id',appId).maybeSingle();
   if(appError)throw appError;
   if(!app||(!app.is_published&&app.owner_id!==p.id&&!can(p,'apps')))return send(res,404,{error:'التطبيق غير موجود'});
   const since=new Date(Date.now()-24*60*60*1000).toISOString();
   const {data:recent,error:recentError}=await client.from('nexora_audit_log').select('id').eq('actor_id',p.id).eq('action','view_app').eq('target',appId).gte('at',since).limit(1);
   if(recentError)throw recentError;
   if(!recent?.length){
    const {error:insertError}=await client.from('nexora_audit_log').insert({actor_id:p.id,actor_name:p.display_name||'',action:'view_app',target:appId,changes:{}});
    if(insertError)throw insertError;
   }
   return send(res,200,{ok:true,recorded:!recent?.length});
  }
  if(a==='report_decide'){
   requirePermission(p,'reports');
   const appId=clean(b.app_id),userId=clean(b.user_id);
   if(!/^[0-9a-f-]{36}$/i.test(appId)||!/^[0-9a-f-]{36}$/i.test(userId))return send(res,400,{error:'بيانات البلاغ غير صالحة'});
   const {data:reviews,error:reviewsError}=await client.from('nexora_reviews').select('id,app_id,user_id').eq('app_id',appId).eq('user_id',userId).limit(1);
   if(reviewsError)throw reviewsError;
   const review=reviews?.[0];
   if(!review)return send(res,404,{error:'التقييم لم يعد موجوداً'});
   const details='review_id:'+review.id;
   const {data:reports,error:reportsError}=await client.from('nexora_reports').select('id').eq('app_id',appId).eq('details',details).eq('status','open');
   if(reportsError)throw reportsError;
   if(!reports?.length)return send(res,404,{error:'البلاغ غير موجود أو تمت معالجته'});
   if(b.remove){
    const {error:deleteError}=await client.from('nexora_reviews').delete().eq('id',review.id);
    if(deleteError)throw deleteError;
   }
   const decision=b.remove?'removed':'dismissed',status=b.remove?'resolved':'dismissed';
   const {error:updateError}=await client.from('nexora_reports').update({decision,status,decided_by:p.id}).in('id',reports.map(report=>report.id));
   if(updateError)throw updateError;
   await audit(p,'decide_review_report',review.id,{decision,report_ids:reports.map(report=>report.id)});
   return send(res,200,{ok:true,decision});
  }
  if(a==='moderation'){
   const canVerify=can(p,'users'),canReview=can(p,'reports');
   if(!canVerify&&!canReview)return send(res,403,{error:'غير مصرح بفتح لوحة الإشراف'});
   const {data:events,error:eventsError}=canVerify?await client.from('nexora_audit_log').select('target,action,changes,at').in('action',['verify_request','verify_decide']).order('at',{ascending:false}).limit(2000):{data:[],error:null};
   if(eventsError)throw eventsError;
   const states=new Map(),requests=new Map();
   for(const event of events||[]){
    if(!states.has(event.target))states.set(event.target,event);
    if(event.action==='verify_request'&&!requests.has(event.target))requests.set(event.target,event);
   }
   const userIds=[...states.keys()].filter(id=>/^[0-9a-f-]{36}$/i.test(id));
   let profiles=[];
   if(userIds.length){
    const {data,error}=await client.from('nexora_profiles').select('id,display_name,email').in('id',userIds);
    if(error)throw error;profiles=data||[];
   }
   const profileMap=new Map(profiles.map(profile=>[profile.id,profile]));
   const verifications=userIds.map(userId=>{
    const state=states.get(userId),request=requests.get(userId);
    return {user_id:userId,status:state?.changes?.status||'pending',note:request?.changes?.note||'',user:profileMap.get(userId)||null};
   }).filter(item=>item.user);
   const {data:reportsData,error:reportsError}=canReview?await client.from('nexora_reports').select('id,app_id,reason,details,reporter_id,created_at').eq('status','open').like('details','review_id:%').order('created_at',{ascending:false}).limit(500):{data:[],error:null};
   if(reportsError)throw reportsError;
   const reviewIds=(reportsData||[]).map(report=>String(report.details||'').match(/^review_id:([0-9a-f-]{36})$/i)?.[1]).filter(Boolean);
   let reviews=[];
   if(reviewIds.length){
    const {data,error}=await client.from('nexora_reviews').select('id,body,user_id,app_id').in('id',reviewIds);
    if(error)throw error;reviews=data||[];
   }
   const reviewMap=new Map(reviews.map(review=>[review.id,review]));
   const reports=(reportsData||[]).map(report=>{
    const reviewId=String(report.details||'').match(/^review_id:([0-9a-f-]{36})$/i)?.[1];
    const review=reviewMap.get(reviewId);
    return {id:report.id,app_id:report.app_id,reason:report.reason,review_user_id:review?.user_id||null,review:review?{body:review.body}:null};
   }).filter(report=>report.review_user_id);
   return send(res,200,{verifications,reports});
  }
  if(a==='verify_decide'){
   requirePermission(p,'users');
   const userId=clean(b.id),status=clean(b.status);
   if(!/^[0-9a-f-]{36}$/i.test(userId)||!['verified','rejected','revoked'].includes(status))return send(res,400,{error:'بيانات قرار التوثيق غير صالحة'});
   const {data:target,error:targetError}=await client.from('nexora_profiles').select('id,role,status').eq('id',userId).maybeSingle();
   if(targetError)throw targetError;
   if(!target||target.role!=='developer')return send(res,404,{error:'حساب المطور غير موجود'});
   const {data:latest,error:latestError}=await client.from('nexora_audit_log').select('action,changes').eq('target',userId).in('action',['verify_request','verify_decide']).order('at',{ascending:false}).limit(1);
   if(latestError)throw latestError;
   if(status!=='revoked'&&latest?.[0]?.action!=='verify_request'&&latest?.[0]?.changes?.status!=='pending')return send(res,409,{error:'لا يوجد طلب توثيق قيد المراجعة'});
   await audit(p,'verify_decide',userId,{status});
   return send(res,200,{ok:true,status});
  }
  if(a==='verify_request'){
   if(p.role!=='developer')return send(res,403,{error:'طلب التوثيق متاح لحسابات المطورين فقط'});
   const note=clean(b.note);
   if(note.length<5||note.length>1500)return send(res,400,{error:'اكتب معلومات التوثيق بين 5 و1500 حرف'});
   const {data:history,error:historyError}=await client.from('nexora_audit_log').select('action,changes,at').eq('target',p.id).in('action',['verify_request','verify_decide']).order('at',{ascending:false}).limit(1);
   if(historyError)throw historyError;
   const latest=history?.[0];
   if(latest?.action==='verify_decide'&&latest.changes?.status==='verified')return send(res,409,{error:'حسابك موثق بالفعل'});
   if(latest?.action==='verify_request'&&latest.changes?.status==='pending')return send(res,409,{error:'لديك طلب توثيق قيد المراجعة'});
   await audit(p,'verify_request',p.id,{note,status:'pending'});
   return send(res,200,{ok:true,status:'pending'});
  }
  if(a==='developer'){
   const developerId=clean(b.id);
   if(!/^[0-9a-f-]{36}$/i.test(developerId))return send(res,400,{error:'معرّف المطور غير صالح'});
   const {data:developer,error:developerError}=await client.from('nexora_profiles').select('id,display_name,role,status').eq('id',developerId).maybeSingle();
   if(developerError)throw developerError;
   if(!developer||developer.status!=='active'||!['developer','super_admin'].includes(developer.role))return send(res,404,{error:'حساب المطور غير متاح'});
   const {data:decisions,error:decisionError}=await client.from('nexora_audit_log').select('changes,at').eq('target',developerId).eq('action','verify_decide').order('at',{ascending:false}).limit(1);
   if(decisionError)throw decisionError;
   const verified=decisions?.[0]?.changes?.status==='verified';
   return send(res,200,{id:developer.id,name:developer.display_name||'مطور',verified});
  }
  if(a==='changelog'){
   const appId=clean(b.app_id);
   if(!/^[0-9a-f-]{36}$/i.test(appId))return send(res,400,{error:'معرّف التطبيق غير صالح'});
   const {data:app,error:appError}=await client.from('nexora_apps').select('id,owner_id,is_published').eq('id',appId).maybeSingle();
   if(appError)throw appError;
   if(!app||(!app.is_published&&app.owner_id!==p.id&&!can(p,'apps')))return send(res,404,{error:'التطبيق غير موجود'});
   const {data:versions,error:versionsError}=await client.from('nexora_app_versions').select('version_name,version_code,created_at').eq('app_id',appId).eq('status','approved').order('created_at',{ascending:false}).limit(100);
   if(versionsError)throw versionsError;
   const {data:logs,error:logsError}=await client.from('nexora_audit_log').select('changes,at').eq('target',appId).eq('action','publish_app_update').order('at',{ascending:false}).limit(100);
   if(logsError)throw logsError;
   const notesByCode=new Map((logs||[]).map(log=>[Number(log.changes?.version_code),clean(log.changes?.release_notes)]));
   const rows=(versions||[]).map(version=>({version:version.version_name,notes:notesByCode.get(Number(version.version_code))||'',created_at:version.created_at}));
   return send(res,200,{rows});
  }
  if(a==='download'){
   const id=b.v||url.searchParams.get('v');const {data:v,error}=await client.from('nexora_app_versions').select('id,app_id,object_key,status').eq('id',id).eq('status','approved').maybeSingle();if(error)throw error;if(!v)return send(res,404,{error:'الإصدار غير متاح'});
   const {data:app,error:ae}=await client.from('nexora_apps').select('id,is_published,download_count,downloads').eq('id',v.app_id).maybeSingle();if(ae)throw ae;if(!app?.is_published)return send(res,404,{error:'التطبيق غير منشور'});
   if(!process.env.IP_SALT)throw Object.assign(Error('إعدادات الخادم غير مكتملة: IP_SALT'),{status:503});
   const ip=clean(req.headers['x-forwarded-for']).split(',')[0]||clean(req.socket?.remoteAddress);const hash=crypto.createHmac('sha256',process.env.IP_SALT).update(ip).digest('hex');
   await client.from('nexora_download_events').insert({app_id:app.id,version_id:v.id,ip_hash:hash});
   await client.from('nexora_apps').update({download_count:Number(app.download_count||0)+1,downloads:Number(app.downloads||0)+1}).eq('id',app.id);
   return send(res,200,{url:/^https:\/\//i.test(v.object_key)?v.object_key:await fileUrl(v.object_key,true)});
  }
  if(a==='profile_update'){
   const display=clean(b.display_name);
   if(display.length<2||display.length>80)return send(res,400,{error:'الاسم يجب أن يكون بين حرفين و80 حرفاً'});
   const {data:updated,error}=await client.from('nexora_profiles').update({display_name:display}).eq('id',p.id).select('*').single();
   if(error)throw error;
   await audit(p,'update_profile',p.id,{display_name:display});
   return send(res,200,{ok:true,profile:updated});
  }
  if(a==='become_developer'){if(p.role!=='user')return send(res,400,{error:'الحساب لا يحتاج تفعيل مطور'});const {error}=await client.from('nexora_profiles').update({role:'developer'}).eq('id',p.id);if(error)throw error;await audit(p,'become_developer',p.id);return send(res,200,{ok:true});}
  if(a==='upload_url'||a==='image_url'||a==='zip_upload_url'){
   if(!['developer','super_admin'].includes(p.role))return send(res,403,{error:'حساب المطور غير مفعّل'});
   if(!r2Ready())return send(res,503,{error:'تخزين R2 غير مهيأ؛ تم إيقاف الرفع حتى لا يتم تجاوز الحصة المشتركة.'});
   const image=a==='image_url',zip=a==='zip_upload_url',types={'image/png':'png','image/jpeg':'jpg','image/webp':'webp'};
   const type=image?b.type:zip?'application/zip':'application/vnd.android.package-archive';
   if(image&&!types[type])return send(res,400,{error:'نوع الصورة غير مدعوم'});
   if(zip&&type!=='application/zip')return send(res,400,{error:'نوع ملف ZIP غير صالح'});
   if(!image&&!zip&&type!=='application/vnd.android.package-archive')return send(res,400,{error:'نوع ملف APK غير صالح'});
   if(!image&&!zip){if(b.app_id)await ownApp(clean(b.app_id));else{const quota=await developerAppLimit(p);if(quota.count>=quota.limit)return send(res,409,{error:'وصلت إلى الحد الأقصى وهو '+quota.limit+' تطبيقات لهذا الحساب. تواصل مع الإدارة لزيادة الحد.',limit:quota.limit,count:quota.count});}}
   const size=Number(b.size),max=image?8*1024*1024:zip?50*1024*1024:500*1024*1024,min=image?1:zip?1:100;
   if(!Number.isInteger(size)||size<min||size>max)return send(res,400,{error:image?'حجم الصورة غير صالح':zip?'حجم ZIP يجب ألا يتجاوز 50 ميغابايت':'حجم APK غير صالح (الحد الأقصى 500 ميغابايت)'});
   const stats=await sharedStorageStats();
   if(stats.bytes+size>R2_SHARED_LIMIT_BYTES)return send(res,507,{error:'امتلأت المساحة المشتركة للعراق ستور (10GB). لا تتوفر مساحة كافية لهذا الملف.',usedBytes:stats.bytes,limitBytes:R2_SHARED_LIMIT_BYTES,remainingBytes:stats.remainingBytes});
   const folder=image?'images':zip?'web':'apks',ext=image?types[type]:zip?'zip':'apk',key='r2:'+folder+'/'+p.id+'/'+crypto.randomUUID()+'.'+ext;
   const put=r2Url('PUT',key,{headers:{'content-length':String(size),'content-type':type,'if-none-match':'*'}});
   return send(res,200,{key,put});
  }
  if(a==='inspect'){if(!['developer','super_admin'].includes(p.role))return send(res,403,{error:'حساب المطور غير مفعّل'});const k=clean(b.key);if(!ownedApkKey(k,p.id))return send(res,400,{error:'ملف غير صالح أو لا يخص حسابك'});const x=await apkInfo(k);if(!x.package)return send(res,400,{error:'تعذر قراءة هوية التطبيق من APK'});return send(res,200,{name:x.name,package:x.package,version:x.version,code:x.code,minSdk:x.minSdk,size:x.size,signed:false,icon:typeof x.icon==='string'&&x.icon.length<=2000000?x.icon:null});}
  if(a==='dev_stats'){
   if(!['developer','super_admin'].includes(p.role))return send(res,403,{error:'حساب المطور غير مفعّل'});
   const quota=await developerAppLimit(p);
   const {data:apps,error:appsError}=await client.from('nexora_apps').select('id,name').eq('owner_id',p.id).order('created_at',{ascending:false}).limit(1000);
   if(appsError)throw appsError;
   const list=apps||[],ids=list.map(x=>x.id);
   const now=Date.now(),weekStart=new Date(now-7*86400000).toISOString(),monthStart=new Date(now-30*86400000).toISOString();
   const totals=new Map(ids.map(id=>[id,{total:0,week:0,month:0,views:0,ratings:0,sum:0}]));
   if(ids.length){
    const {data:events,error:eventError}=await client.from('nexora_download_events').select('app_id,created_at').in('app_id',ids).limit(10000);
    if(eventError)throw eventError;
    for(const event of events||[]){
     const row=totals.get(event.app_id);if(!row)continue;
     row.total++;
     if(event.created_at>=monthStart)row.month++;
     if(event.created_at>=weekStart)row.week++;
    }
    const {data:viewEvents,error:viewError}=await client.from('nexora_audit_log').select('target').eq('action','view_app').in('target',ids).limit(10000);
    if(viewError)throw viewError;
    for(const event of viewEvents||[]){
     const row=totals.get(event.target);if(row)row.views++;
    }
    const {data:reviews,error:reviewError}=await client.from('nexora_reviews').select('app_id,rating').in('app_id',ids).limit(10000);
    if(reviewError)throw reviewError;
    for(const review of reviews||[]){
     const row=totals.get(review.app_id);if(!row)continue;
     row.ratings++;row.sum+=Number(review.rating)||0;
    }
   }
   const rows=list.map(app=>({name:app.name,...totals.get(app.id)}));
   return send(res,200,{rows,limit:quota.limit,count:quota.count});
  }
  if(a==='submit'){
   if(!['developer','super_admin'].includes(p.role))return send(res,403,{error:'حساب المطور غير مفعّل'});
   const quota=await developerAppLimit(p);
   if(quota.count>=quota.limit)return send(res,409,{error:`وصلت إلى الحد الأقصى وهو ${quota.limit} تطبيقات لهذا الحساب. تواصل مع الإدارة لزيادة الحد.`,limit:quota.limit,count:quota.count});
   const k=clean(b.key);if(!ownedApkKey(k,p.id))return send(res,400,{error:'مفتاح APK غير صالح أو لا يخص حسابك'});
   const x=await apkInfo(k);const sha=x.sha256;
   const appName=clean(b.name)||x.name;
   if(!appName)return send(res,422,{error:'تعذر استخراج اسم التطبيق من ملف APK. اكتب اسم التطبيق الحقيقي في خانة الاسم ثم أعد الإرسال.'});
   let iconUrl=null;
   if(ownedImageKey(b.icon,p.id))iconUrl=b.icon;
   const category=clean(b.category_id)||'apps';const publishNow=p.role==='super_admin';const appStatus=publishNow?'published':'pending';const versionStatus=publishNow?'approved':'pending';const {data:app,error}=await client.from('nexora_apps').insert({owner_id:p.id,name:appName.slice(0,80),developer:clean(b.developer)||p.display_name,developer_name:clean(b.developer)||p.display_name,description:clean(b.description).slice(0,3000),summary:clean(b.description).slice(0,180),category,category_id:category,package_name:x.package||null,version:x.version,icon_url:iconUrl,is_published:publishNow,status:appStatus,screenshots:Array.isArray(b.screenshots)?b.screenshots.slice(0,6):[]}).select('*').single();if(error)throw error;
   const {error:ve}=await client.from('nexora_app_versions').insert({app_id:app.id,version_name:x.version,version_code:x.code,size_bytes:x.size,min_sdk:x.minSdk,status:versionStatus,object_key:k,sha256:sha});if(ve){await client.from('nexora_apps').update({is_published:false,status:'pending'}).eq('id',app.id);throw ve;}
   await audit(p,publishNow?'publish_app_directly':'submit_app',app.id,{sha256:sha,status:appStatus});return send(res,200,{name:app.name,version:x.version,published:publishNow,status:appStatus});
  }
  if(a==='submit_version'){
   if(!['developer','super_admin'].includes(p.role))return send(res,403,{error:'حساب المطور غير مفعّل'});
   const app=await ownApp(b.app_id);
   if(app.owner_id!==p.id&&p.role!=='super_admin')return send(res,403,{error:'لا يمكنك تحديث تطبيق لا تملكه'});
   if(!app.is_published||app.status!=='published')return send(res,409,{error:'هذا التطبيق غير منشور حالياً؛ أرسل إصداراً للمراجعة من الإدارة أولاً.'});
   const k=clean(b.key);
   if(!ownedApkKey(k,p.id))return send(res,400,{error:'مفتاح APK غير صالح أو لا يخص حسابك'});
   const x=await apkInfo(k);
   if(!x.package||x.package!==app.package_name)return send(res,409,{error:'اسم الحزمة (package name) مختلف عن التطبيق الأصلي. لا يمكن اعتباره تحديثاً.'});
   const {data:versions,error:ve}=await client.from('nexora_app_versions').select('version_code,version_name').eq('app_id',app.id);
   if(ve)throw ve;
   const maxCode=Math.max(0,...(versions||[]).map(v=>Number(v.version_code)||0));
   if(!Number.isSafeInteger(x.code)||x.code<=maxCode)return send(res,409,{error:'رقم البناء versionCode يجب أن يكون أكبر من آخر إصدار ('+maxCode+').'});
   const {data:existing,error:ee}=await client.from('nexora_app_versions').select('id').eq('app_id',app.id).eq('sha256',x.sha256).maybeSingle();
   if(ee)throw ee;
   if(existing)return send(res,409,{error:'هذا الملف مرفوع مسبقاً ولا يمثل ملف تحديث جديداً.'});
   const {data:v,error}=await client.from('nexora_app_versions').insert({app_id:app.id,version_name:x.version,version_code:x.code,size_bytes:x.size,min_sdk:x.minSdk,status:'approved',object_key:k,sha256:x.sha256}).select('id,version_name,version_code,status').single();
   if(error)throw error;
   const {error:ae}=await client.from('nexora_apps').update({version:x.version,updated_at:new Date().toISOString(),is_published:true,status:'published'}).eq('id',app.id);
   if(ae){await client.from('nexora_app_versions').update({status:'rejected'}).eq('id',v.id);throw ae;}
   await audit(p,'publish_app_update',app.id,{version_name:x.version,version_code:x.code,sha256:x.sha256,release_notes:clean(b.release_notes).slice(0,1500)});
   return send(res,200,{ok:true,published:true,version:v.version_name,version_code:v.version_code});
  }
  if(a==='edit'){const app=await ownApp(b.id);const patch={};if(typeof b.name==='string')patch.name=clean(b.name).slice(0,80);if(typeof b.description==='string'){patch.description=clean(b.description).slice(0,3000);patch.summary=patch.description.slice(0,180);}patch.updated_at=new Date().toISOString();const {error}=await client.from('nexora_apps').update(patch).eq('id',app.id);if(error)throw error;await audit(p,'edit_app',app.id,patch);return send(res,200,{ok:true});}
  if(a==='admin_app_action'){
   requirePermission(p,'apps');
   const id=clean(b.id),action=clean(b.action);
   if(!/^[0-9a-f-]{36}$/i.test(id))return send(res,400,{error:'معرّف التطبيق غير صالح'});
   const {data:app,error:appError}=await client.from('nexora_apps').select('id,name,owner_id,status,icon_url,screenshots').eq('id',id).maybeSingle();
   if(appError)throw appError;
   if(!app)return send(res,404,{error:'التطبيق غير موجود'});
   if(action==='suspend'){
    if(app.status==='deleted')return send(res,409,{error:'لا يمكن تعطيل تطبيق محذوف من المتجر'});
    const {error}=await client.from('nexora_apps').update({is_published:false,status:'suspended',updated_at:new Date().toISOString()}).eq('id',id);
    if(error)throw error;
    await audit(p,'admin_suspend_app',id,{name:app.name});
    return send(res,200,{ok:true,status:'suspended'});
   }
   if(action==='delete'){
    const {data:versions,error:versionsError}=await client.from('nexora_app_versions').select('id,object_key').eq('app_id',id);
    if(versionsError)throw versionsError;
    const {error:hideError}=await client.from('nexora_apps').update({is_published:false,status:'deleting',updated_at:new Date().toISOString()}).eq('id',id);
    if(hideError)throw hideError;
    const removed={r2:0,supabase:0,vercelBlob:0,images:0},imageKeys=[...new Set([app.icon_url,...(Array.isArray(app.screenshots)?app.screenshots:[])].filter(Boolean))];
    for(const version of versions||[]){
     try{const provider=await deleteStoredApk(version.object_key,app.owner_id);removed[provider]++;}
     catch(error){return send(res,error.status||502,{error:'التطبيق أُخفي من المتجر، لكن تعذر إكمال حذف ملف APK. أعد المحاولة بعد حل سبب الرفض: '+error.message,removed,total:(versions||[]).length,status:'deleting'});}
    }
    for(const key of imageKeys){
     if(!ownedImageKey(key,app.owner_id)||/^images\/[a-zA-Z0-9._-]+$/.test(key))continue;
     try{await deleteStoredImage(key,app.owner_id);removed.images++;}
     catch(error){return send(res,error.status||502,{error:'تم حذف ملفات APK لكن بقيت صورة لم تُحذف: '+error.message,removed,total:(versions||[]).length,status:'deleting'});}
    }
    const {error}=await client.from('nexora_apps').update({is_published:false,status:'deleted',updated_at:new Date().toISOString()}).eq('id',id);
    if(error)throw error;
    await audit(p,'admin_delete_app',id,{name:app.name,removed,total:(versions||[]).length});
    return send(res,200,{ok:true,status:'deleted',removed,total:(versions||[]).length});
   }
   if(action==='message'){
    const message=clean(b.message);
    if(message.length<2||message.length>2000)return send(res,400,{error:'اكتب رسالة بين حرفين و2000 حرف'});
    const {error}=await client.from('nexora_notifications').insert({user_id:app.owner_id,message,at:new Date().toISOString()});
    if(error)throw error;
    await audit(p,'message_app_developer',id,{name:app.name,message:message.slice(0,300)});
    return send(res,200,{ok:true});
   }
   return send(res,400,{error:'إجراء غير صالح'});
  }
  if(a==='delete_app'){const app=await ownApp(b.id);const {error}=await client.from('nexora_apps').update({is_published:false,status:'suspended',updated_at:new Date().toISOString()}).eq('id',app.id);if(error)throw error;await audit(p,'suspend_app',app.id);return send(res,200,{ok:true,soft_deleted:true});}
  if(a==='review_file'){requirePermission(p,'apps');const {data:v,error}=await client.from('nexora_app_versions').select('object_key').eq('id',b.id).single();if(error)throw error;return send(res,200,{url:/^https:\/\//i.test(v.object_key)?v.object_key:await fileUrl(v.object_key)});}
  if(a==='review'){requirePermission(p,'apps');const status=b.approve?'approved':'rejected';const {data:v,error}=await client.from('nexora_app_versions').update({status,review_note:clean(b.note),reviewed_by:p.id,reviewed_at:new Date().toISOString()}).eq('id',b.id).select('app_id').single();if(error)throw error;const {error:ae}=await client.from('nexora_apps').update({is_published:!!b.approve,status:b.approve?'published':'rejected'}).eq('id',v.app_id);if(ae)throw ae;await audit(p,'review_version',b.id,{status});return send(res,200,{ok:true});}
  if(a==='flags'){
   requirePermission(p,'apps');
   const id=clean(b.id);
   if(!/^[0-9a-f-]{36}$/i.test(id))return send(res,400,{error:'معرّف التطبيق غير صالح'});
   const {data:existing,error:lookupError}=await client.from('nexora_apps').select('id,status').eq('id',id).maybeSingle();
   if(lookupError)throw lookupError;
   if(!existing)return send(res,404,{error:'التطبيق غير موجود'});
   if(existing.status==='deleted')return send(res,409,{error:'هذا التطبيق محذوف ولا يمكن إعادة نشره أو تمييزه'});
   const patch={};
   if(typeof b.is_published==='boolean'){patch.is_published=b.is_published;patch.status=b.is_published?'published':'suspended';}
   if(typeof b.is_featured==='boolean')patch.is_featured=b.is_featured;
   const {error}=await client.from('nexora_apps').update(patch).eq('id',id);
   if(error)throw error;
   await audit(p,'admin_app_flags',id,patch);
   return send(res,200,{ok:true});
  }
  if(a==='user_status'){requirePermission(p,'users');if(b.id===p.id)return send(res,400,{error:'لا يمكن إيقاف حسابك'});const {error}=await client.from('nexora_profiles').update({status:b.status==='banned'?'banned':'active'}).eq('id',b.id);if(error)throw error;return send(res,200,{ok:true});}
  if(a==='save_setting'){requirePermission(p,'settings');const {error}=await client.from('nexora_settings').upsert({key:clean(b.key),value:b.value,updated_at:new Date().toISOString()},{onConflict:'key'});if(error)throw error;await audit(p,'save_setting',b.key);return send(res,200,{ok:true});}
  if(a==='category'){requirePermission(p,'categories');if(b.remove){const {error}=await client.from('nexora_categories').update({active:false}).eq('id',b.id);if(error)throw error;}else{const name=clean(b.name),id=clean(b.id)||name.toLowerCase().replace(/[^a-z0-9\u0600-\u06ff]+/g,'-').slice(0,40);const {error}=await client.from('nexora_categories').upsert({id,name,icon:clean(b.icon)||'✦',sort_order:Number(b.sort_order)||0,active:true},{onConflict:'id'});if(error)throw error;}return send(res,200,{ok:true});}
  if(a==='screenshots'){
   const app=await ownApp(b.id),keys=[...new Set((Array.isArray(b.keys)?b.keys:[]).slice(0,6))];
   if(keys.some(k=>!ownedImageKey(k,p.id)))return send(res,400,{error:'مفتاح صورة غير صالح أو لا يخص حسابك'});
   const old=Array.isArray(app.screenshots)?app.screenshots:[];
   const {error}=await client.from('nexora_apps').update({screenshots:keys}).eq('id',app.id);if(error)throw error;
   let cleaned=0;
   for(const key of old){if(keys.includes(key)||!ownedImageKey(key,p.id)||/^images\/[a-zA-Z0-9._-]+$/.test(key))continue;try{await deleteStoredImage(key,p.id);cleaned++;}catch(e){console.error('old screenshot cleanup pending',e.message);}}
   return send(res,200,{ok:true,old_images_removed:cleaned});
  }
  if(a==='logo'){requirePermission(p,'settings');const {error}=await client.from('nexora_settings').upsert({key:'logo_key',value:b.key},{onConflict:'key'});if(error)throw error;return send(res,200,{ok:true});}
  if(a==='set_role'){if(p.role!=='super_admin')return send(res,403,{error:'للمالك فقط'});const roles=['user','developer','moderator','admin'];if(!roles.includes(b.role)||b.id===p.id)return send(res,400,{error:'دور غير صالح'});const allowed=['apps','users','reports','categories','settings','storage','audit'];const permissions=(Array.isArray(b.permissions)?b.permissions:String(b.permissions||'').split(',')).map(clean).filter(x=>allowed.includes(x));const {error}=await client.from('nexora_profiles').update({role:b.role,permissions}).eq('id',b.id);if(error)throw error;await audit(p,'set_role',b.id,{role:b.role,permissions});return send(res,200,{ok:true});}
  if(a==='decide'){requirePermission(p,'reports');const {data:r,error}=await client.from('nexora_reports').select('app_id').eq('id',b.id).single();if(error)throw error;if(b.unpublish)await client.from('nexora_apps').update({is_published:false,status:'suspended'}).eq('id',r.app_id);const {error:ue}=await client.from('nexora_reports').update({decision:b.unpublish?'removed':'rejected',status:b.unpublish?'resolved':'dismissed',decided_by:p.id}).eq('id',b.id);if(ue)throw ue;return send(res,200,{ok:true});}
  if(a==='stats'){requirePermission(p,'apps');const since=new Date(Date.now()-365*86400000).toISOString();const {data,error}=await client.from('nexora_download_events').select('created_at,app_id,nexora_apps(name)').gte('created_at',since).limit(10000);if(error)throw error;return send(res,200,{rows:(data||[]).map(x=>({day:x.created_at.slice(0,10),app:x.nexora_apps?.name||'',total:1}))});}
   if(a==='review_list'){
    const appId=clean(b.app_id);
    let query=client.from('nexora_reviews').select('app_id,rating,body,created_at').order('created_at',{ascending:false}).limit(1000);
    if(appId){
     const {data:app,error}=await client.from('nexora_apps').select('id,is_published,owner_id').eq('id',appId).maybeSingle();
     if(error)throw error;
     if(!app||(!app.is_published&&app.owner_id!==p.id&&!can(p,'apps')))return send(res,404,{error:'التطبيق غير موجود'});
     query=query.eq('app_id',appId);
    }
    const {data,error}=await query;if(error)throw error;
    return send(res,200,{rows:data||[]});
   }
   if(a==='review_count'){
    requirePermission(p,'apps');
    const {count,error}=await client.from('nexora_reviews').select('id',{count:'exact',head:true});
    if(error)throw error;
    return send(res,200,{count:count||0});
   }
  if(a==='storage'){
   requirePermission(p,'storage');const stats=await sharedStorageStats(),v=stats.providers;
   return send(res,200,{shared:{provider:'حصة مشتركة لكل المستخدمين',usedBytes:stats.bytes,files:stats.count,limitBytes:stats.limitBytes,remainingBytes:stats.remainingBytes,percent:stats.percent,full:stats.full},breakdown:{r2:{provider:'Cloudflare R2',bucket:process.env.R2_BUCKET,files:v.r2.count,bytes:v.r2.bytes},supabase:{provider:'Supabase Storage (ملفات قديمة)',files:v.supabase.count,bytes:v.supabase.bytes},vercelBlob:{provider:'Vercel Blob (ملفات قديمة)',files:v.vercelBlob.count,bytes:v.vercelBlob.bytes,tracked:v.vercelBlob.tracked}},note:'الملفات الجديدة (APK والصور وZIP) تُرفع إلى Cloudflare R2. الملفات القديمة في Supabase وVercel Blob محسوبة ضمن الحصة المشتركة.'});
  }
  if(a==='review_report'){
   const reviewId=clean(b.id),reason=clean(b.reason);
   if(!/^[0-9a-f-]{36}$/i.test(reviewId))return send(res,400,{error:'معرّف التقييم غير صالح'});
   if(reason.length<3||reason.length>1000)return send(res,400,{error:'اكتب سبب البلاغ بين 3 و1000 حرف'});
   const {data:review,error:reviewError}=await client.from('nexora_reviews').select('id,app_id,user_id').eq('id',reviewId).maybeSingle();
   if(reviewError)throw reviewError;
   if(!review)return send(res,404,{error:'التقييم غير موجود'});
   if(review.user_id===p.id)return send(res,400,{error:'لا يمكنك الإبلاغ عن تقييمك الشخصي'});
   const {data:existing,error:existingError}=await client.from('nexora_reports').select('id').eq('reporter_id',p.id).eq('details','review_id:'+reviewId).eq('status','open').limit(1);
   if(existingError)throw existingError;
   if(existing?.length)return send(res,409,{error:'سبق أن أرسلت بلاغاً مفتوحاً عن هذا التقييم'});
   const {data:report,error:insertError}=await client.from('nexora_reports').insert({app_id:review.app_id,reporter_id:p.id,reason:'بلاغ عن تقييم: '+reason,details:'review_id:'+reviewId,reporter_email:p.email||''}).select('id').single();
   if(insertError)throw insertError;
   await audit(p,'report_review',report.id,{review_id:reviewId,app_id:review.app_id});
   return send(res,200,{ok:true,report_id:report.id});
  }
  if(a==='review_delete'){
   const appId=clean(b.app_id);
   if(!/^[0-9a-f-]{36}$/i.test(appId))return send(res,400,{error:'معرّف التطبيق غير صالح'});
   const {data:deleted,error}=await client.from('nexora_reviews').delete().eq('app_id',appId).eq('user_id',p.id).select('id');
   if(error)throw error;
   if(!deleted?.length)return send(res,404,{error:'ما عندك تقييم لهذا التطبيق حتى تحذفه'});
   await audit(p,'delete_review',appId,{review_id:deleted[0].id});
   return send(res,200,{ok:true,deleted:true});
  }
  if(a==='rate'){const stars=Number(b.stars);if(!Number.isInteger(stars)||stars<1||stars>5)return send(res,400,{error:'التقييم من 1 إلى 5'});const {error}=await client.from('nexora_reviews').upsert({app_id:b.app_id,user_id:p.id,rating:stars,body:clean(b.comment).slice(0,1000)},{onConflict:'app_id,user_id'});if(error)throw error;return send(res,200,{ok:true});}
  if(a==='report'){const {error}=await client.from('nexora_reports').insert({app_id:b.app_id,reporter_id:p.id,reporter_email:clean(b.email).slice(0,200),reason:clean(b.reason).slice(0,1000),details:clean(b.details).slice(0,5000)});if(error)throw error;return send(res,200,{ok:true});}
  if(a==='delete_user')return send(res,501,{error:'حذف الحسابات متوقف مؤقتاً حتى تكتمل حماية ملكية ملفات التخزين.'});
  return send(res,404,{error:'عملية غير معروفة'});
 }catch(e){console.error('IRAQ STORE API',e);send(res,e.status||500,{error:e.status?e.message:'حدث خطأ داخلي في الخادم'});}
};