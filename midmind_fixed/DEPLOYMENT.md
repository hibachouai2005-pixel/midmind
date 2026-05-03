# MidMind — Deployment & Fix Guide

## Bugs Fixed in This Version

### 🐛 Bug 1 (CRITICAL): Login/Register stays stuck on page
**Root cause:** After `login()` / `register()` resolved, the page called
`setLocation("/")` immediately — but React had not yet re-rendered with the new
`user`, so `ProtectedRoute` still saw `user = null` and redirected back to `/login`.

**Fix:** Both pages now use a `useEffect` that watches `user` from `AuthContext`.
Navigation only fires after React confirms `user` is set.

```tsx
// login.tsx / register.tsx — the fix
useEffect(() => {
  if (!loading && user) {
    setLocation("/");
  }
}, [user, loading]);
```

### 🐛 Bug 2: Server missing bcryptjs & jsonwebtoken
`server/package.json` did not list `bcryptjs` or `jsonwebtoken`.
They were only in the root `package.json` which doesn't get installed for the server.
**Fix:** Added both to `server/package.json` dependencies.

---

## Local Development Setup

```bash
# 1. Install root deps
npm install

# 2. Install client deps
cd client && npm install && cd ..

# 3. Install server deps (now includes bcryptjs + jsonwebtoken)
cd server && npm install && cd ..

# 4. Copy and fill env files
cp server/.env.example server/.env       # fill in your AI key
cp client/.env.example client/.env       # set VITE_API_BASE if needed

# 5. Run everything (kills ports 5050 & 5173 first)
npm run dev
```

The app opens at http://localhost:5173  
The API runs at http://localhost:5050/api

---

## Production Deployment (e.g. Railway, Render, VPS)

### Server (Node.js)

1. Set these environment variables on your host:
   ```
   NODE_ENV=production
   PORT=5050
   JWT_SECRET=<generate with: node -e "console.log(require('crypto').randomBytes(64).toString('hex'))">
   JWT_EXPIRES_IN=7d
   BCRYPT_ROUNDS=10
   ADMIN_EMAIL=your@email.com
   ADMIN_PASSWORD=yourpassword
   CLIENT_ORIGIN=https://your-frontend-url.com   ← IMPORTANT for CORS
   AI_API_KEY=your_groq_or_openai_key
   AI_BASE_URL=https://api.groq.com/openai/v1
   AI_MODEL=llama-3.3-70b-versatile
   MAX_GUIDED_INTERACTIONS=4
   ```

2. Start command: `node src/index.js`  
   (or `npm start` from the `server/` folder)

3. The SQLite DB is at `server/data/midmind.db` — make sure this path is writable.

### Client (Vite/React → static files)

1. Create `client/.env` with:
   ```
   VITE_API_BASE=https://your-backend-url.com/api
   ```

2. Build:
   ```bash
   cd client && npm run build
   ```

3. Serve the `client/dist/` folder with any static host  
   (Netlify, Vercel, Nginx, etc.)

4. For Nginx, add a rewrite rule so deep links work:
   ```nginx
   location / {
     try_files $uri $uri/ /index.html;
   }
   ```

### Quick Deploy Option: Railway

- Create two Railway services: one for the server, one for the client.
- For the server service, set all env vars above and set `rootDirectory` to `server`.
- For the client service, set `VITE_API_BASE` and set `rootDirectory` to `client`.
- Railway will auto-detect Vite and run `npm run build`.

---

## Admin Account

On first server boot, an admin account is created from:
```
ADMIN_EMAIL=dina@midmind.com
ADMIN_PASSWORD=dina3111
```
Change these in your `.env` before deploying to production.
