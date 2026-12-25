# العراق ستور | IRAQ STORE

واجهة المتجر موجودة في `index.html` وتُنشر على GitHub Pages. واجهة API موجودة في `api/index.js` وتُنشر على Vercel.

## متطلبات التشغيل

- Node.js 22.x
- مشروع Supabase
- Cloudflare R2 لتخزين ملفات APK والصور
- مشروع Vercel مرتبط بهذا المستودع

## متغيرات Vercel

أضف القيم من لوحة Vercel > Project Settings > Environment Variables:

- `SUPABASE_URL`
- `SUPABASE_ANON_KEY`
- `SUPABASE_SERVICE_ROLE_KEY` (سري، للخادم فقط)
- `R2_ENDPOINT`
- `R2_ACCESS_KEY_ID` (سري)
- `R2_SECRET_ACCESS_KEY` (سري)
- `R2_BUCKET` (الافتراضي: `nexora`)
- `IP_SALT` (قيمة عشوائية طويلة وسرية)
- `VIRUSTOTAL_API_KEY` (اختياري)

لا تضع مفاتيح الخدمة أو R2 أو IP_SALT في `index.html` أو أي ملف يرسل للمتصفح.

## النشر

كل تحديث على فرع `main` ينشئ نشر Vercel تلقائياً إذا كان ربط Git مفعلاً. انشر `index.html` على GitHub Pages من جذر المستودع.

## قاعدة البيانات

استخدم ترحيلات SQL الخاصة ببادئة `nexora_` فقط. لا تحذف أو تعدل جداول أو سياسات مشاريع أخرى في قاعدة Supabase المشتركة.

## المسارات

- `/api?a=config` إعدادات الاتصال العامة.
- بقية عمليات API تُدار عبر `api/index.js`.
