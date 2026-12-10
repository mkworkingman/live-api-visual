# live-api-visual

- `web/`: Next.js frontend
- `server/`: FastAPI backend

## Run both

```powershell
.\dev.ps1
```

Starts the web app and the server in one terminal, installing dependencies on the first run. `Ctrl+C` stops both.

## Web

```powershell
cd web
npm install
npm run dev
```

Runs on http://localhost:3000

## Server

```powershell
cd server
py -3.14 -m venv .venv
.venv\Scripts\Activate.ps1
pip install -r requirements.txt
fastapi dev main.py
```

Runs on http://localhost:8000 (health check: `/health`)
