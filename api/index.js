'use strict';
const { createClient } = require('@supabase/supabase-js');
const { S3Client, PutObjectCommand, GetObjectCommand } = require('@aws-sdk/client-s3');
const { getSignedUrl } = require('@aws-sdk/s3-request-presigner');
const crypto = require('node:crypto');

let db, s3;
function setup(){
  const names=['SUPABASE_URL','SUPABASE_ANON_KEY','SUPABASE_SERVICE_ROLE_KEY','R2_ENDPOINT','R2_ACCESS_KEY_ID','R2_SECRET_ACCESS_KEY','R2_BUCKET'];
  const missing=names.filter(k=>!process.env[k]);
  if(missing.length) throw new Error('Server configuration incomplete: '+missing.join(', '));
  db ||= createClient(process.env.SUPABASE_URL,process.env.SUPABASE_SERVICE_ROLE_KEY,{auth:{persistSession:false,autoRefreshToken:false}});
  s3 ||= new S3Client({region:'auto',endpoint:process.env.R2_ENDPOINT,credentials:{accessKeyId:process.env.R2_ACCESS_KEY_ID,secretAccessKey:process.env.R2_SECRET_ACCESS_KEY}});
  return db;
}
const send=(res,status,obj)=>{res.statusCode=status;res.setHeader('content-type','application/json; charset=utf-8');res.setHeader('cache-control','no-store');res.end(JSON.stringify(obj));};
async function readBody(req){if(req.body&&typeof req.body==='object')return req.body;let s='';for await(const c of req){s+=c;if(s.length>1000000)throw Error('Request too large');}return s?JSON.parse(s):{};}
async function signed(key,upload=false,type='application/octet-stream'){
 const command=upload?new PutObjectCommand({Bucket:process.env.R2_BUCKET,Key:key,ContentType:type}):new GetObjectCommand({Bucket:process.env.R2_BUCKET,Key:key});
 return getSignedUrl(s3,command,{expiresIn:180});
}
async function getActor(req){
 const token=String(req.headers.authorization||'').replace(/^Bearer\s+/i,'');
 if(!token)return null;
 const {data,error}=await db.auth.getUser(token);if(error||!data.user)return null;
 const {data:p,error:pe}=await db.from('nexora_profiles').select('*').eq('id',data.user.id).maybeSingle();
 if(pe)throw pe;return {user:data.user,profile:p};
}
module.exports=async function(req,res){
 try{
  if(req.method==='OPTIONS'){res.statusCode=204;return res.end();}
  const url=new URL(req.url,'https://nexora.local');const a=url.searchParams.get('a');const b=await readBody(req);const client=setup();
  if(a==='config')return send(res,200,{url:process.env.SUPABASE_URL,key:process.env.SUPABASE_ANON_KEY});
  if(a==='media'){const k=url.searchParams.get('k')||'';if(!/^(apps|images|brand)\/[a-zA-Z0-9_./-]+$/.test(k)||k.includes('..'))return send(res,400,{error:'Invalid media key'});res.statusCode=302;res.setHeader('location',await signed(k));return res.end();}
  const actor=await getActor(req);if(!actor?.profile||actor.profile.status==='banned')return send(res,401,{error:'Sign in required'});
  const p=actor.profile;const isAdmin=['super_admin','admin','moderator'].includes(p.role);
  const can=perm=>p.role==='super_admin'||(p.role==='admin'&&(p.permissions||[]).includes(perm))||(p.role==='moderator'&&['apps','reports'].includes(perm));
  const admin=perm=>{if(!can(perm))throw Object.assign(Error('غير مصرح'),{status:403});};
  if(a==='upload_url'||a==='image_url'){
    if(!['developer','super_admin'].includes(p.role))return send(res,403,{error:'Developer account required'});
    const image=a==='image_url';const types={'image/png':'png','image/jpeg':'jpg','image/webp':'webp'};
    const type=image?b.type:'application/vnd.android.package-archive';
    if(image&&!types[type])return send(res,400,{error:'Unsupported image type'});
    const size=Number(b.size);if(!Number.isFinite(size)||size<1||size>(image?8:300)*1024*1024)return send(res,400,{error:'Invalid file size'});
    const ext=image?types[type]:'apk';const key=(image?'images/':'apps/')+crypto.randomUUID()+'.'+ext;
    return send(res,200,{key,url:await signed(key,true,type)});
  }
  if(a==='download'){
    const {data:v,error}=await client.from('nexora_app_versions').select('id,app_id,object_key,status').eq('id',b.v||url.searchParams.get('v')).eq('status','approved').maybeSingle();
    if(error)throw error;if(!v)return send(res,404,{error:'Version unavailable'});
    const {data:app,error:ae}=await client.from('nexora_apps').select('id,is_published').eq('id',v.app_id).maybeSingle();
    if(ae)throw ae;if(!app?.is_published)return send(res,404,{error:'App unavailable'});
    await client.rpc('nexora_increment_downloads',{app_id_input:app.id});
    return send(res,200,{url:await signed(v.object_key)});
  }
  if(a==='review_file'){admin('apps');const {data,error}=await client.from('nexora_app_versions').select('object_key').eq('id',b.id).single();if(error)throw error;return send(res,200,{url:await signed(data.object_key)});}
  return send(res,501,{error:'This operation is not enabled yet; database/API setup is required.'});
 }catch(e){console.error('NEXORA API',e);send(res,e.status||500,{error:e.status?e.message:'Server error'});}
};