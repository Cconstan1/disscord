# Disscord

Static Vite + React + TypeScript scaffold for Philosophy Night.

## Local development

```sh
npm ci
npm run dev
```

Run `npm run build` to type-check and create the production site in `dist`.

## GitHub Pages

The Vite base path is `/disscord/`. The workflow at
`.github/workflows/deploy.yml` builds and deploys on pushes to `main`. In the
repository settings, set Pages to **GitHub Actions**.

## Firebase Rules setup

Before deploying `firestore.rules` and `storage.rules`, replace all six
`REPLACE_WITH_MEMBER_*_EMAIL` values in both files with the members' exact,
verified sign-in emails. Both files intentionally fail closed until configured.
`firebase.json` points the Firebase CLI at these rules files.

These rules authorize data access and uploads; they do not prevent an
unallowlisted person from creating or authenticating a Firebase Auth account.
Preventing account creation/sign-in itself requires an Identity Platform
blocking function or a provider/domain restriction. With no backend function,
the guarantee is that nonmembers cannot read or write protected app data.

The `/config/room` rule protects reads of that Firestore document, but a Daily
room URL is not an access credential. A public Daily room can be joined by
anyone who obtains its URL. For a private Daily room, use per-member meeting
tokens in `/config/dailyTokens/{firebaseUid}`; the rules permit a member to
read only their own token document. Generate and rotate tokens outside the
browser, bind each token to the private room and that member, and give tokens
an expiry. Never put the Daily API key in the app or Firestore.

Storage Rules enforce per-file size and content-type limits. They cannot
enforce a project-wide 4 GB aggregate cap. A total computed from client-written
message/soundboard metadata is advisory only; the app must later add trusted
usage accounting or rely on Firebase console monitoring for the actual total.
