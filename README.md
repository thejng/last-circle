![Last Circle: real-life hide and seek](public/preview.png)

# Last Circle

**Hide for real. The circle keeps shrinking. Be the last one hidden.**

Last Circle is hide and seek for a group of friends outdoors, with a battle royale twist. Everyone plays on their own phone. GPS puts you on a live map, and the safe zone gets smaller until the hiders run out of places to go.

**[Play it in your browser](https://hide-and-seek-cxf9.onrender.com)**. There is nothing to install and no account needed. The site is on a free server that sleeps when nobody is using it, so the first visit can take about a minute to load.

| Join with a code | Hide inside the circle | Seek when hiders flash |
| :---: | :---: | :---: |
| <img src="docs/home.jpg" width="240" alt="Home screen with a name field, animal pictures, and buttons to join or create a room"> | <img src="docs/hider.jpg" width="240" alt="A hider's map with the red safe zone, the next circle as a dashed line, and a warning that a seeker is nearby"> | <img src="docs/seeker.jpg" width="240" alt="A seeker's map during a flash, with every hider visible for a few seconds"> |

*Screenshots are from a simulated match with made-up players.*

## How to play

1. **Create a room** and share its 6-digit code, QR code or link. You need 2 to 24 players.
2. **Choose the area and the rules.** For now, games have to be in the Delhi area.
3. **Hiders go hide.** The game picks the seekers at random, and they wait while everyone else gets a head start.
4. **Stay inside the red circle.** The dashed line shows where it will shrink to next. If you step outside, you have 30 seconds to get back in.
5. **Watch out for flashes.** Every 90 seconds, seekers see all the hiders for 10 seconds.
6. **Catch hiders.** When a seeker gets close to a hider, a catch button appears and the hider confirms. If they disagree, the seeker can type in the 4-digit code on the hider's phone.

Seekers win if they catch everyone. Hiders win if at least one of them is still in when time runs out.

| Game length | Time | First circle |
| --- | --- | --- |
| Quick | about 11 minutes | 200 m wide |
| Classic | about 31 minutes | 300 m wide |
| Long | about 55 minutes | 600 m wide |

## Features

- **Smart circles:** uses map data to steer the circles away from buildings, main roads, railways and water.
- **Two ways to be caught:** caught hiders are either out or join the seekers.
- **Danger meter:** a hider's phone warns them when a seeker is near, with a silent vibration on phones that support it.
- **Team chat:** hiders, seekers and players who are out each have their own.
- **Match results and replay:** see who hid longest, who caught the most, and everyone's path on the map.
- **Emergency stop:** any player can freeze the game and show everyone where they are.
- **Optional Google sign-in:** saves your match history.

## Play safely

- Never cross a road, railway line, wall or fence to stay in the circle. Being out of the game is always better.
- Smart circles only know what is on the map. The host should check the area in person first.
- Look up while you move, and stay off private property.
- If you are under 18, play only with a parent or guardian's permission.
- The emergency stop only alerts other players. In a real emergency in India, call 112.

## Privacy

- Your location is sent to the game server while you are in a room.
- Seekers see hiders only during a flash. Players who are out can see everyone.
- After a match, everyone in the room can watch a replay of all the paths.
- Rooms, locations and chat are kept in the server's memory and deleted when the room closes.
- If you sign in, Firebase stores your Google name, email address and picture with your match results, but not your locations.

The full details are on the [privacy and safety page](https://hide-and-seek-cxf9.onrender.com/privacy).

## Run it yourself

You need [Node.js](https://nodejs.org) 20 or newer.

```sh
git clone https://github.com/thejng/last-circle.git
cd last-circle
npm install
npm start
```

Then open http://localhost:3000. Run the tests with `npm test`.

- **Playing with friends:** browsers share GPS only over HTTPS, so other phones need a hosted copy. `render.yaml` has the settings for [Render](https://render.com).
- **Google sign-in:** `public/firebase-config.js` points to this game's Firebase project. For your own copy, use your own config, or set it to `null` to hide sign-in.
- **Updates:** rooms are kept in memory, so restarting the server ends every running game. `/status` shows how many are being played.

## What's in the code

| Path | What it does |
| --- | --- |
| `game.js` | The rules: circles, flashes, catching and winning |
| `terrain.js`, `terrain/` | Reads map shapes for smart circles, with some map tiles saved |
| `server.js` | Runs the rooms over WebSockets and serves the site |
| `public/` | The website, in plain JavaScript, HTML and CSS |
| `src/account.js` | Google sign-in and match history. Run `npm run build` after changing it. |
| `test/` | Tests for the rules and the map code |

## Android app

The Android app is on the [`android-app` branch](https://github.com/thejng/last-circle/tree/android-app), in the `android/` folder. It is a small Kotlin app around the website that keeps GPS working while the phone is locked. It needs Android 8 or newer. There is no public download yet.

## Project status

Last Circle is new. So far it has mostly been tested with automated tests and simulated phones, so expect some rough edges in a real match. GPS can be off by several metres, especially near tall buildings.

## Credits

Map data is © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors. Map shapes for smart circles come from [OpenFreeMap](https://openfreemap.org), and the map is drawn with [Leaflet](https://leafletjs.com).
