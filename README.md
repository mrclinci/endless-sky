# Endless Sky ✈️

A relaxing, endless 3D flying playground for young children. No losing, no timers, no ads, no accounts.
Built with Three.js + TypeScript + Vite. Separate project, not connected to the drifting game.

## Run it on this Mac
```
npm install
npm run dev        # then open the printed http://localhost:5173 address
```
Keyboard: ← → steer · ↑ ↓ dive/climb (Free Flight) · Space = turbo · R = barrel roll · C = camera

## Build for the iPad
```
npm run build      # creates the dist/ folder: the whole finished game (~160 KB)
```
The iPad needs the game served over **HTTPS** (Apple only allows tilt controls and
home-screen installs on secure sites). Upload the `dist/` folder to any free static host
(GitHub Pages, Netlify, Cloudflare Pages), open it in Safari on the iPad, tap Share →
"Add to Home Screen". After the first launch it works offline.

## For parents
* Hold ⚙️ for about a second to open settings (so little fingers don't open it by accident).
* Super Easy (default): tilt left/right only; height is automatic. Free Flight: also tilt forward/back.
* 🎯 re-centres the tilt. "Tilt check" in settings shows the dot moving as you tilt.
* If tilting goes the wrong way on your iPad, set "Flip tilt".

## How "never losing" works
`src/flight.ts` looks ~4.5 s ahead along the predicted flight path (terrain, water, building
roofs) and climbs early and gently. Floating islands, balloons, birds and other planes are
steered around. A final safety floor makes touching anything impossible.

## Assets & licences
See `public/CREDITS.txt`. All 3D models, sounds and music are generated in code (no
third-party asset files). three.js is MIT-licensed.
