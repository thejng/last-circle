# Last Circle

Real-life hide and seek with GPS, private rooms and a shrinking circle.

- Run it: `npm install`, then `npm start`, then open http://localhost:3000
- Test the rules: `npm test`
- Phones only share GPS over HTTPS, so friends need the hosted address, not a local one.
- `game.js` has the rules, `terrain.js` reads map shapes for smart circles (saved tiles for DTU and West Patel Nagar are in `terrain/`), `server.js` runs the rooms, `public/` is the website.
- `public/account.js` is built from `src/account.js` (Google sign-in). After changing it, run `npm run build` and commit both.
- Rooms are kept in memory. An update or restart ends every running game, so check `/status` first.
- Player reports are written to the server log as lines starting with `REPORT`.
- Match history is stored in Firestore under `users/{uid}/matches`, readable only by that user.
- Map data is from OpenStreetMap.
