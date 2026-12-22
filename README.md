# Last Circle

Real-life hide and seek with GPS, private rooms and a shrinking circle.

- Run it: `npm install`, then `npm start`, then open http://localhost:3000
- Test the rules: `npm test`
- Phones only share GPS over HTTPS, so friends need the hosted address, not a local one.
- `game.js` has the rules, `server.js` runs the rooms, `public/` is the website.
- `public/account.js` is built from `src/account.js` (Google sign-in). After changing it, run `npm run build` and commit both.
- Rooms are kept in memory. An update or restart ends every running game, so check `/status` first.
- Player reports are written to the server log as lines starting with `REPORT`.
- Match history is stored in Firestore under `users/{uid}/matches`, readable only by that user.
- Map data is from OpenStreetMap.

## Android app

- `android/` is a small Kotlin app around the live site. `android/app/src/main/assets/shim.js` answers the page's location, vibration, sharing and sign-in with the phone's own features, so GPS also works while the phone is locked.
- GitHub Actions builds it and plays a match on emulators. The unsigned APK and screenshots go to the draft release `app-build`.
- Raise `versionCode` in `android/app/build.gradle.kts` for every APK you give out, and sign it with the same key each time. The key is not in this repository.
