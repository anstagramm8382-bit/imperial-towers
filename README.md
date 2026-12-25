# NEXORA STORE
© 2026 NEXORA STORE — All Rights Reserved. Owner: Ali Khalid Al-Mamouri.

## Current implementation
- Arabic RTL storefront interface in `index.html`.
- Supabase browser configuration template in `config.js` (publishable/anon key only).
- Isolated NEXORA database schema in `supabase/migrations/0001_nexora_core.sql`.
- PWA install metadata and brand icon.

## Important project safety
The connected Supabase project previously used by وَصْل contains existing application data and other tables. The NEXORA migration only creates `nexora_*` tables and a private helper schema; it does not delete or alter وَصْل tables, Auth users, or Storage objects. Do not run broad DROP/TRUNCATE commands.

## Supabase setup
1. Open the intended Supabase project and back up its database first.
2. Run `supabase/migrations/0001_nexora_core.sql` once in SQL Editor.
3. In Authentication, enable the sign-in methods you intend to support.
4. Add the project URL and publishable key (or legacy anon key) to `config.js`. Never put a `service_role` or secret key in browser code.
5. Create your account, then promote only your own profile from the SQL Editor:
```sql
update public.nexora_profiles
set role = 'super_admin'
where id = (select id from auth.users where email = 'YOUR_EMAIL');
```

## Deploy
1. Import this repository into Vercel.
2. Use the repository root as the project root. No build command is required for the current static storefront.
3. Deploy, then set the Supabase URL and publishable key in `config.js` and redeploy.

## Current limitations / next development work
This commit is the storefront foundation, not a finished app marketplace. Still to implement and verify:
- Secure server API for APK uploads, metadata extraction, malware scanning and signed downloads.
- Cloudflare R2 private bucket integration and CORS.
- Developer dashboard and app submission flow.
- Super-admin review dashboard, app approval/rejection and audit log UI.
- App details, ratings, reports, version history and download counting.
- Account management, notifications, legal pages and full mobile testing.

## Security notes
- Never expose `SUPABASE_SERVICE_ROLE_KEY`, R2 secret keys, or VirusTotal keys in `index.html` or `config.js`.
- Do not enable public write access to APK storage.
- Keep APK files private and issue short-lived signed download URLs only after checking the app's published status.
