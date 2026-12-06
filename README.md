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

Add these repository Actions secrets for the production build:
`VITE_FIREBASE_API_KEY`, `VITE_FIREBASE_AUTH_DOMAIN`,
`VITE_FIREBASE_PROJECT_ID`, `VITE_FIREBASE_STORAGE_BUCKET`,
`VITE_FIREBASE_MESSAGING_SENDER_ID`, `VITE_FIREBASE_APP_ID`, and
`VITE_FIREBASE_MEASUREMENT_ID`. Firebase web configuration is included in the
public JavaScript bundle; GitHub Secrets protects it in the source workflow,
not from people inspecting the deployed site. Firebase Security Rules provide
the data access control.

## Firebase Rules setup

Before deploying `firestore.rules` and `storage.rules`, ensure both files
contain the same six exact, verified sign-in emails. Any remaining
`REPLACE_WITH_MEMBER_*_EMAIL` entries must be replaced. The rules fail closed
for emails that are not on the allowlist.
`firebase.json` points the Firebase CLI at these rules files.
The soundboard playback feature also requires publishing the
`/soundboardPlayback/{eventId}` match from `firestore.rules`. Playback event
documents are readable by allowlisted members, can only be created by a
member for an existing sound, and can only be deleted by their creator.
Any allowlisted member can edit a clip's name, emoji, or audio. Creator,
creation time, and storage filename remain fixed; audio replacement overwrites
the existing file and requires publishing the updated `storage.rules` too.
The browser checks sound duration before upload; Firebase Rules can enforce the
declared duration metadata but cannot inspect the audio itself. Playback is
broadcast through Firestore and may be delayed by network/browser autoplay
policies; a listener may need to click a sound once to enable playback.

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
