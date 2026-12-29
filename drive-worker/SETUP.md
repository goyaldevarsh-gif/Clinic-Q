# Silent Drive backup: one-time setup

1. Google Cloud Console (project of orthovault02) > APIs & Services > Credentials > Create credentials > OAuth client ID > **Web application**.
   - Authorised redirect URI: `https://<your-worker>.workers.dev/callback` (exact link of this worker, then `/callback`).
   - OAuth consent screen: add scope `.../auth/drive.appdata` (non-sensitive). Publish the app ("In production") so tokens do not expire after 7 days.
2. Cloudflare > Workers > Create > paste `worker.js` > Deploy.
3. Cloudflare > Storage > KV > create namespace `medscript-drive` > worker Settings > Bindings > add KV binding named `DRIVE_KV`.
4. Worker Settings > Variables and Secrets (type Secret): `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `STATE_SECRET` (any long random text).
5. Send the worker link to the app owner; it goes into `src/lib/driveAuto.ts`.

Run the tests: `node drive-worker/test.mjs`
