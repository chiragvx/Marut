# Duel room server

Passes messages between the two browsers of a friend duel ("Dogfight a friend"). Cloudflare Workers
with one Durable Object per share link; the free plan is enough. Nothing is stored.

- Run it here: `npm install`, `npm run dev` (port 8787), and the game with
  `VITE_DUEL_SERVER=http://localhost:8787 npm run dev` in the folder above.
- It is deployed by Cloudflare from GitHub: project name `marut` (the same as in `wrangler.jsonc`), path `server`, deploy command
  `npx wrangler deploy`, no build command.
- The game finds it through `DUEL_SERVER` in `src/net/duel.ts`. `DUEL_IN_MENU` there shows "Dogfight a
  friend" in the menu; `/play/#duel=new` always opens it.
- `ORIGIN` in `src/index.js` lists the sites allowed to connect.
