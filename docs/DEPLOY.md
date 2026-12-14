# Putting Stormdrop Royale online

Two free services:

- **GitLab** stores the code and serves the game page (GitLab Pages): `https://<you>.gitlab.io/stormdrop-royale/`
- **Render** runs the multiplayer server (matches, bots, parties, accounts) and its PostgreSQL database.

GitLab Pages only serves files, so the server has to live somewhere else. That's why there are two.

## 1. GitLab: create the project and upload the code

1. Sign up at <https://gitlab.com/users/sign_up> and confirm your email.
2. **New project → Create blank project**:
   - name `stormdrop-royale`
   - visibility **Private** (the game page can still be public, see step 4)
   - **untick** "Initialize repository with a README"
3. GitLab shows the project's address, `https://gitlab.com/<you>/stormdrop-royale.git`. Then, in a terminal:

   ```powershell
   cd D:\Stormdrop-Royale
   git remote add origin https://gitlab.com/<you>/stormdrop-royale.git
   git push -u origin main
   ```

   Git opens a GitLab sign-in window the first time.

The first pipeline will fail at the `pages` step until the server address is set (step 3). That's expected.

## 2. Render: start the server and database

1. Sign up at <https://render.com> (you can sign in with GitLab).
2. **New → Blueprint**, connect your GitLab account and pick `stormdrop-royale`. Render reads `render.yaml` and creates:
   - `stormdrop-server`: the game server (free plan)
   - `stormdrop-db`: PostgreSQL (free plan)
3. Wait for the deploy to finish, then open `https://stormdrop-server.onrender.com/api/health` (the name may get a suffix; use the address Render shows). It should say `{"ok":true,"db":"postgres"}`.

## 3. GitLab: tell the game page where the server is

1. In the GitLab project: **Settings → CI/CD → Variables → Add variable**:
   - Key `VITE_SERVER_URL`
   - Value `wss://stormdrop-server.onrender.com` (your Render address, with `wss://` instead of `https://`)
   - Untick "Protect variable"
2. **Build → Pipelines → Run pipeline** on `main`. When it's green, the page is live.

## 4. Find the game address and make it public

- **Deploy → Pages** shows the address (`https://<you>.gitlab.io/stormdrop-royale/`, or a `...gitlab.io` address with a random part if "unique domain" is on).
- On a private project, Pages is members-only at first. To let anyone play: **Settings → General → Visibility → Pages → Everyone**.
- Back in Render, set the server's `CLIENT_ORIGIN` environment variable to the page's origin, e.g. `https://<you>.gitlab.io` (no path). It only controls which website may use the account API.

## Updating the game

Push to `main`. GitLab rebuilds the page, and Render redeploys the server automatically.

## Free plan limits

- **The server sleeps** after about 15 minutes without visitors. The next visitor waits about 30–60 s while it wakes. The page shows "Could not reach the game server" if it takes too long: refresh.
- **Render's free database is deleted after 30 days** unless upgraded. For a free database that stays, create one at <https://supabase.com>. Copy its connection string (Project Settings → Database, "Session pooler"), then in Render set `DATABASE_URL` to it and `DATABASE_SSL` to `true`.
- **Small machine:** the free server has 0.1 CPU and 512 MB RAM. That's fine for testing with friends, but a full 50-player match with bots needs a paid instance (Starter or above). That's part of Stage 8 testing.
- **Parties reset on redeploy:** parties live in the server's memory. Accounts and progress are kept.
