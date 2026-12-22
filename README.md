# Hide and Seek

Real-life hide and seek with GPS, private rooms and a shrinking zone.

- Run it: `npm install`, then `npm start`, then open http://localhost:3000
- Test the rules: `npm test`
- Phones only share GPS over HTTPS, so friends need the hosted address, not a local one.
- `game.js` has the rules, `server.js` runs the rooms, `public/` is the website.
- Rooms are kept in memory. If the server restarts, running games are lost.
- Map data is from OpenStreetMap.
