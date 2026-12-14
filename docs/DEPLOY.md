# Putting Stormdrop Royale online

Two free services:

- **GitHub** stores the code and serves the game page (GitHub Pages): `https://<you>.github.io/stormdrop-royale/`
- **Render** runs the multiplayer server (matches, bots, parties, accounts) and its PostgreSQL database.

GitHub Pages only serves files, so the server has to live somewhere else. That's why there are two.

## 1. GitHub: create the repository and upload the code

1. Sign up at <https://github.com/signup> (skip if you have an account).
2. Create a new repository at <https://github.com/new>:
   - name `stormdrop-royale`
   - **Public**: GitHub Pages on a free account only works for public repositories
   - **don't** add a README, .gitignore or licence
3. In a terminal:

   ```powershell
   cd D:\Stormdrop-Royale
   git remote add origin https://github.com/<you>/stormdrop-royale.git
   git push -u origin main
   ```

   Git opens a GitHub sign-in window the first time.

## 2. Render: start the server and database

1. Sign up at <https://render.com> (you can sign in with GitHub).
2. **New → Blueprint**, connect GitHub and pick `stormdrop-royale`. Render reads `render.yaml` and creates:
   - `stormdrop-server`: the game server (free plan)
   - `stormdrop-db`: PostgreSQL (free plan)
3. When the deploy finishes, open `https://stormdrop-server.onrender.com/api/health` (use the address Render shows; it may have a suffix). It should say `{"ok":true,"db":"postgres"}`.

## 3. GitHub: turn on Pages and tell it where the server is

1. In the repository: **Settings → Pages → Build and deployment → Source: GitHub Actions**.
2. **Settings → Secrets and variables → Actions → Variables tab → New repository variable**:
   - Name `VITE_SERVER_URL`
   - Value `wss://stormdrop-server.onrender.com` (your Render address, with `wss://` instead of `https://`)
3. **Actions → Deploy game page → Run workflow**. The first push's run fails until the variable exists; that's expected.
4. When it's green, the game is at `https://<you>.github.io/stormdrop-royale/`.
5. Back in Render, set the server's `CLIENT_ORIGIN` environment variable to `https://<you>.github.io` (no path).

## Updating the game

Push to `main`. GitHub rebuilds the page, and Render redeploys the server automatically.

## Free plan limits

- **The server sleeps** after about 15 minutes without visitors. The next visitor waits about 30–60 s while it wakes. If the page says it can't reach the game server, wait a moment and refresh.
- **Render's free database is deleted after 30 days** unless upgraded. For a free database that stays, create one at <https://supabase.com>. Copy its connection string (Project Settings → Database, "Session pooler"), then in Render set `DATABASE_URL` to it and `DATABASE_SSL` to `true`.
- **Small machine:** the free server (0.1 CPU, 512 MB) is fine for testing with friends. A full 50-player match with bots needs a paid instance; that's part of Stage 8 testing.
- **Parties reset on redeploy:** parties live in the server's memory. Accounts and progress are kept.
- **Public code:** the repository must be public for free GitHub Pages. No passwords or keys are stored in it.
