# NEXORA STORE — المرحلة 1: قاعدة البيانات
© 2026 NEXORA STORE – All Rights Reserved. المالك: Ali Khalid Al-Mamouri

## التشغيل
1. أنشئ مشروعاً في Supabase.
2. الصق ملف `supabase/migrations/0001_core.sql` في SQL Editor وشغّله مرة واحدة.
3. أنشئ حسابك من Authentication > Users.
4. عيّن نفسك المالك (مرة واحدة، من SQL Editor فقط):

```sql
update public.profiles set role = 'super_admin'
where id = (select id from auth.users where email = 'YOUR_EMAIL');
```

## المراحل التالية
2. واجهة المتجر والحسابات (Next.js، عربي RTL).
3. رفع APK وتحليله على الخادم ولوحة المطور.
4. لوحة SUPER ADMIN وسجل العمليات.
5. التقييمات والبلاغات والصفحات القانونية وتوثيق التراخيص.
6. الاختبارات العشرة والنشر.

## تشغيل التطبيق (يحل محل «المراحل التالية»)
1. في Cloudflare R2 أنشئ bucket خاصاً ومفتاح API، وأضف CORS:
```json
[{"AllowedOrigins":["https://YOUR-SITE.vercel.app"],"AllowedMethods":["PUT"],"AllowedHeaders":["content-type"]}]
```
2. ارفع المجلد إلى GitHub واستورده في Vercel (Framework: Other).
3. أضف متغيرات `.env.example` في إعدادات Vercel ثم أعد النشر.
4. في Supabase > Authentication اضبط Site URL على رابط موقعك. إيقاف التسجيل العام يتم من هناك أيضاً.
5. اسم المتجر واللون يتغيران من صفحة «الإدارة».

## غير منجز بعد
حذف الحسابات من اللوحة، مطابقة توقيع APK بين الإصدارات، أيقونات التصنيفات، رسوم أسبوعية وشهرية، تعديل الصفحة الرئيسية، الإشعارات، سجل عمليات المطور، التصميم النهائي، والاختبار الشامل.

## الدخول برمز البريد
1. شغّل `0005_login_required.sql`.
2. في Supabase > Authentication > Emails > SMTP Settings فعّل SMTP خاصاً (مطلوب).
3. في Templates ضع `{{ .Token }}` في قالبي Confirm signup وMagic link.

## التراخيص
supabase-js (MIT)، AWS SDK for JavaScript (Apache-2.0)، app-info-parser (MIT). راجع `node_modules/*/LICENSE` للاعتماديات الفرعية.

## تحديث المرحلة الثانية
شغّل `supabase/migrations/0002_extra.sql` بعد الملف الأول. المتغير `VIRUSTOTAL_API_KEY` اختياري (راجع شروط استخدامه التجاري).

## التحديث الثالث
شغّل `supabase/migrations/0003_complete.sql`. أضيف: حذف الحسابات، سجل المطور، أقسام الرئيسية وإعلانها، تعديل الشروط، أيقونات التصنيفات، تقارير أسبوعية وشهرية، وضع الصيانة، إيقاف التسجيل (يمنع أيضاً إنشاء المستخدمين من لوحة Supabase)، والشعار في `public/brand` (الخلفية شفافة عدا الغلاف).

ما زال ناقصاً: مطابقة توقيع APK بين الإصدارات، الإشعارات، التصميم النهائي، والاختبارات العشرة على بيئة حقيقية.

## التحديث الرابع
شغّل `0004_signer.sql`. أضيف: مطابقة بصمة شهادة التوقيع (APK الموقّع بـ v1 فقط يُرفض)، إشعارات المطور، ونوافذ تعديل بدل المنبثقات.
