# Maxtreme Web App

Standalone AMOLED Black (`#000000`) & Crimson (`#EF4444`) Movies & TV streaming web app designed for phones, tablets, and desktops.

## Features
- **Full Paginated TMDB v3 Catalog**: Trending, Popular, Top Rated, Now Playing, On The Air, genre discovery, and live multi-search.
- **Watch Now → Details → Play**: Details view with backdrop, poster, metadata pills, synopsis, season/episode picker (skipping `season_number === 0` Specials), and recommendations.
- **Sandboxed BingeAPI Player**: Uses `welcome=1&color=ef4444&download=0` with the full server list, cleanly recreated per `embedUrl`, no Link Inspector, and no `allow-popups` / `allow-top-navigation`.
- **Library (`localStorage`)**: Complete Watchlist and Continue Watching / History with All/Movies/TV filtering, sorting, search, resume progress bars, and Clear History.
- **Anime Section**: Dedicated Japanese Torii-gate Anime coming-soon hub kept separate from Movies & TV (no external links or streams yet).
- **Toggleable Liquid Glass Nav**: Floating bottom pill bar on mobile and floating side rail on tablet/desktop.

## Quick Start (Local)
```bash
npm run dev
```
Or open `index.html` with any static server (e.g., VS Code Live Server, `python3 -m http.server 3000`).

## Deploy to GitHub Pages / Vercel / Netlify
1. Push the contents of the `web/` folder to a GitHub repository.
2. **GitHub Pages**: Settings → Pages → Deploy from branch `main` / root folder.
3. **Vercel**: Import the GitHub repo — deploys automatically using `vercel.json`.
4. **Netlify**: Import the GitHub repo — deploys automatically using `netlify.toml`.

## TMDB API Key
Open **Profile & Settings** inside the web app and enter your TMDB v3 API key (stored locally in your browser's `localStorage`).
