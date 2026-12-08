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
Sign in to the Firebase CLI once with `npx firebase login`, then deploy only
the rules you changed, or both rule sets together:

```sh
# Firestore only
npm run deploy:firestore-rules -- --project YOUR_FIREBASE_PROJECT_ID

# Storage only
npm run deploy:storage-rules -- --project YOUR_FIREBASE_PROJECT_ID

# Both Firestore and Storage rules
npm run deploy:rules -- --project YOUR_FIREBASE_PROJECT_ID
```

Passing `--project` explicitly avoids deploying rules to the wrong Firebase
project. These commands do not deploy the web app.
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

## The Call

The call uses a six-person WebRTC mesh with public Google and Cloudflare STUN
servers. Publish the `/calls/philosophy-night` participant and signaling rules
from `firestore.rules` before joining. Microphone and camera media travel
directly between browsers; Firestore carries only participant status and
connection signaling. Camera and screen-share track changes trigger a fresh
offer/answer exchange so existing peers can receive the updated tracks.
Participant presence refreshes every minute; entries that have not refreshed
for five minutes are ignored, preventing abandoned tabs from appearing active.

This design has no TURN relay. It is free of media-service charges, but some
firewalls and symmetric NATs block direct connections, and each participant
uploads media to every other participant. Camera starts off. Screen-share audio
depends on browser support and the selected tab or display source. Use HTTPS
(GitHub Pages provides it) and grant browser microphone, camera, or screen
permissions as needed. If Chrome cannot start screen audio capture, the app
reopens the picker for a video-only share. Capture requests include Chrome hints
to offer system audio for screen shares and selected-window audio for window
shares; browser and operating-system support still determines availability.
Screen sharers can adjust the outgoing screen-audio level, and each listener can
adjust their local playback volume independently.
Calls use browser echo cancellation and noise suppression where supported, with
automatic gain control disabled to avoid boosting background sounds. The local
GTCRN noise filter is on by default and has an adjustable mix slider during a
call. Higher settings apply more filtering and can affect voice quality. Its
WebAssembly model runs in the browser, and microphone audio is not uploaded for
filtering.
Camera zoom and pan, plus optional adjustable background blur, are processed
locally in the browser. Blur uses MediaPipe segmentation; its model and
WebAssembly runtime are downloaded from Google-hosted assets when blur is
enabled. Camera frames are not uploaded for processing. Camera effect settings
are saved in this browser per signed-in account. For accounts without saved
camera settings, background blur defaults to 10 px and enabled.

Storage Rules enforce per-file size and content-type limits. They cannot
enforce a project-wide 4 GB aggregate cap. A total computed from client-written
message/soundboard metadata is advisory only; the app must later add trusted
usage accounting or rely on Firebase console monitoring for the actual total.
