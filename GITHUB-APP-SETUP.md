# GitHub App storage integration — IRAQ STORE

Status: preparation only. The current APK upload path (Vercel Blob) remains active until the GitHub App flow is configured and tested. No Supabase schema, RLS, storage bucket, existing files, or credentials are changed by this document.

## Target flow

1. A developer signs in to IRAQ STORE and opens the Developer page.
2. They choose **Connect GitHub** and are redirected to the official GitHub App installation page.
3. GitHub returns to the Vercel API callback. The API verifies a short-lived, HMAC-signed state value and confirms the installation with a GitHub App JWT.
4. The server stores only the installation ID and GitHub account identity in the signed-in user's Supabase `app_metadata`. No personal access token is requested or stored.
5. The developer chooses one repository from repositories granted to this installation.
6. APK release uploads are enabled only after the repository-scoped upload flow is implemented and tested. The existing Vercel Blob path remains the fallback until then.

## GitHub App registration

Create a GitHub App under the account that will own the store integration.

- App name: `IRAQ STORE Storage` (or another available unique name).
- Homepage URL: `https://anstagramm8382-bit.github.io/imperial-towers/`
- Setup URL: `https://imperial-towers-taupe.vercel.app/api?a=github_callback`
- Callback URL: `https://imperial-towers-taupe.vercel.app/api?a=github_callback`
- Webhook: disabled for the first version; no webhook secret is needed.
- Where can this GitHub App be installed?: **Any account**.
- Repository permissions:
  - Metadata: Read-only (required by GitHub).
  - Contents: Read and write (needed to create releases and upload APK release assets).
- Account permissions: none.
- Subscribe to events: none for the first version.

Install the App only on the repositories the developer intends to use. Prefer selecting specific repositories rather than all repositories.

## Vercel environment variables

Add these only in **Vercel → Project → Settings → Environment Variables**. Never put them in `index.html`, GitHub commits, browser storage, or chat messages.

- `GITHUB_APP_ID`: numeric App ID from the GitHub App settings.
- `GITHUB_APP_SLUG`: URL slug shown on the GitHub App page.
- `GITHUB_APP_PRIVATE_KEY`: complete PEM private key generated for the App; preserve the BEGIN/END lines.
- `GITHUB_STATE_SECRET`: a separate random secret (at least 32 random bytes) used only to sign short-lived OAuth/installation state.
- `STORE_FRONTEND_URL`: `https://anstagramm8382-bit.github.io/imperial-towers/`

After setting variables, redeploy the Vercel project. Never send the private key or state secret to anyone.

## Security requirements before enabling APK uploads

- Verify installation callback state with HMAC and a short expiry; reject missing, expired, or altered state.
- Confirm the installation belongs to the expected GitHub App before storing it.
- Keep installation IDs in server-controlled Supabase `app_metadata`, never `user_metadata`.
- Mint installation access tokens on the server and scope each token to the one selected repository and only the permissions required.
- Never persist installation access tokens in the browser, localStorage, database, or logs.
- Validate repository ownership against the installation's repository list on every operation.
- Use unique release tags and asset names; handle duplicate assets explicitly rather than silently replacing them.
- Keep the current Vercel Blob upload path available until GitHub upload, download, update, and failure recovery tests pass.
- Do not describe GitHub Releases as unlimited storage. GitHub's current release asset limits and acceptable-use policies apply.

## Acceptance tests

- Unlinked developer sees a clear Connect GitHub action and no storage error.
- Successful installation returns to the developer page and displays the connected GitHub account.
- Only repositories granted to the installation are listed.
- A different signed-in store user cannot use another user's installation.
- Disconnect removes the store-side installation association.
- A failed GitHub API call leaves the existing Vercel Blob upload path usable.
- A test APK can be uploaded as a release asset, downloaded byte-for-byte, and verified by SHA-256 before GitHub storage becomes the default.
