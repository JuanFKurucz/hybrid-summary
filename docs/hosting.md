# Hosting on Firebase Hosting (Spark plan)

The app is a static build, so it can be published free on the Spark plan.

No billing is involved. App Check uses Fraud Defense (reCAPTCHA Enterprise),
which is free up to 10,000 checks a month. If any screen asks you to upgrade to Blaze or add a billing
account, stop and do not continue.

## One-time setup

1. Install the Firebase CLI: `npm install -g firebase-tools`.
2. `firebase login`.
3. Copy `.firebaserc.example` to `.firebaserc` (git-ignored) and put your own
   project id in it, or run `firebase use <project>`.

## Production App Check

- Keep `VITE_APPCHECK_DEBUG` empty in `.env.production.local`. The debug
  provider must be off in production.
- In the Fraud Defense (reCAPTCHA Enterprise) console, add the hosting domains to the site key's
  allowed domains: `<project>.web.app` and `<project>.firebaseapp.com`.
- Keep App Check enforced for the services the app uses (Firebase console,
  App Check). Do not switch enforcement off to make a deploy work.
- Set `VITE_APPCHECK_SITE_KEY` and the other `VITE_FIREBASE_*` values in
  `.env.production.local` (see `.env.example`).

## Deploy

```
npm run deploy:check
npm run build
firebase deploy --only hosting
```

`deploy:check` fails if `.env.production.local` sets `VITE_APPCHECK_DEBUG=true`,
so a debug build cannot be shipped by accident.

`firebase.json` serves `dist`, rewrites every path to `/index.html`, and caches
`/assets` for a year (file names are hashed by the build).
