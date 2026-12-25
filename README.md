# العراق ستور | IRAQ STORE

متجر عربي لتصفح التطبيقات والألعاب ورفع ملفات APK ومراجعتها وإدارتها.

## بنية المشروع

- `index.html`: واجهة المتجر العربية.
- `api/index.js`: واجهة API على Vercel (تسجيل الدخول، رفع APK والصور إلى R2، مراجعة الإصدارات، التنزيل، التقييمات والبلاغات والإدارة).
- `supabase/migrations/20261225160000_nexora_store_runtime.sql`: توسعة إضافية متوافقة مع جداول NEXORA الموجودة.
- `.env.example`: أسماء متغيرات البيئة المطلوبة.

## تنبيه مهم حول Supabase المشترك

هذا المشروع يستخدم مشروع Supabase يحتوي تطبيقات أخرى، ومنها WASL. ملفات SQL هنا تستخدم بادئة `nexora_` ومخطط `nexora_private` فقط. لا تشغّل أي ملف يحذف جداول أو يغيّر إعدادات Auth أو Storage أو Realtime العامة.

ملف التوسعة لم يُشغّل تلقائياً. راجعه أولاً ثم شغّله مرة واحدة في SQL Editor للمشروع الصحيح. لا تشغّل ملف `nexora_core` القديم مرة ثانية.

## النشر على Vercel

1. استورد المستودع `anstagramm8382-bit/imperial-towers` إلى Vercel.
2. اختر Framework: **Other**، وNode.js **22.x**.
3. أضف متغيرات البيئة التالية في Vercel لكل البيئات المطلوبة:

| المتغير | القيمة |
|---|---|
| `SUPABASE_URL` | رابط مشروع Supabase |
| `SUPABASE_ANON_KEY` | المفتاح العام (anon / publishable) |
| `SUPABASE_SERVICE_ROLE_KEY` | مفتاح الخدمة السري — في الخادم فقط |
| `R2_ENDPOINT` | `https://ACCOUNT_ID.r2.cloudflarestorage.com` |
| `R2_ACCESS_KEY_ID` | مفتاح R2 |
| `R2_SECRET_ACCESS_KEY` | سر R2 |
| `R2_BUCKET` | اسم bucket الخاص، مثلاً `nexora` |
| `IP_SALT` | سلسلة عشوائية طويلة وسرية |

لا تضع `SUPABASE_SERVICE_ROLE_KEY` أو مفاتيح R2 داخل `index.html` أو GitHub.

## إعداد Cloudflare R2

1. أنشئ bucket خاصاً باسم `nexora` أو استخدم اسماً آخر واضبط `R2_BUCKET` عليه.
2. أنشئ مفاتيح API بصلاحيات هذا الـ bucket فقط.
3. أضف CORS إلى bucket، واستبدل رابط الموقع بعنوان Vercel الحقيقي:

```json
[
  {
    "AllowedOrigins": ["https://YOUR-PROJECT.vercel.app"],
    "AllowedMethods": ["PUT"],
    "AllowedHeaders": ["content-type"],
    "ExposeHeaders": ["etag"],
    "MaxAgeSeconds": 3600
  }
]
```

## إعداد تسجيل الدخول بالبريد

- تسجيل الدخول لا ينشئ حساباً تلقائياً؛ خيار «إنشاء حساب جديد» منفصل، بينما تسجيل الدخول يرسل رمزاً للحسابات الموجودة فقط.
- في Supabase Authentication اضبط Site URL وروابط إعادة التوجيه على رابط Vercel.
- فعّل SMTP موثوقاً لإرسال رموز البريد.
- اجعل قالب البريد يعرض `{{ .Token }}` حتى يستطيع المستخدم إدخال الرمز داخل المتجر.
- بعد أول تسجيل دخول، ينشئ API ملف NEXORA الخاص بالحساب عند الحاجة. لا يوجد trigger عام على `auth.users` لأن قاعدة البيانات مشتركة مع تطبيقات أخرى.

## فتح لوحة الإدارة

بعد إنشاء حسابك وتسجيل الدخول به مرة واحدة، عيّن حسابك مالكاً من SQL Editor عبر الأمر التالي، مع استبدال البريد ببريد الحساب نفسه:

```sql
update public.nexora_profiles
set role = 'super_admin', permissions = '[]'::jsonb
where id = (select id from auth.users where lower(email) = lower('YOUR_EMAIL'));
```

بعدها سجّل الخروج ثم ادخل مجدداً. سيظهر زر «الإدارة» في الشريط السفلي، كما يظهر زر «فتح لوحة الإدارة» في صفحة حسابك. ويمكن فتحها مباشرة من الرابط بإضافة `#admin` بعد عنوان الموقع.

## ملاحظة إعداد المالك

بعد تشغيل ملف التوسعة وتسجيل الدخول مرة واحدة بحسابك، نفّذ في SQL Editor مع استبدال البريد ببريد حسابك:

```sql
update public.nexora_profiles
set role = 'super_admin', permissions = '[]'::jsonb
where id = (
  select id from auth.users where email = 'YOUR_EMAIL'
);
```

## ما هو جاهز وما يحتاج استكمالاً

- الواجهة مربوطة بمكتبة Supabase الحقيقية، وأزيلت محاكاة تسجيل الدخول ونجاح الطلبات.
- API يوفّر أساسيات الحسابات، المطور، رفع APK والصور إلى R2، فحص معلومات APK، الإرسال للمراجعة، تنزيل الإصدارات المعتمدة، التقييمات، البلاغات، إعدادات المتجر وإدارة التصنيفات.
- حذف حسابات المستخدمين وتنظيف ملفات R2 غير المرتبطة متوقفان حالياً لتجنب حذف ملفات يملكها مستخدمون أو تطبيقات أخرى.
- التحقق التشفيري من توقيع APK، وفحص VirusTotal، واختبار الرفع والتنزيل على R2 الحقيقي ما زالت تحتاج تنفيذ/اختبار مستقل.
- يجب تشغيل التوسعة وإعداد Vercel وR2 وSMTP قبل أن يعمل المتجر فعلياً. رفع ملفات GitHub وحده لا ينشر API على GitHub Pages؛ استخدم Vercel.

## الاعتمادات

- `@supabase/supabase-js`
- `@aws-sdk/client-s3`
- `@aws-sdk/s3-request-presigner`
- `app-info-parser` (MIT)
