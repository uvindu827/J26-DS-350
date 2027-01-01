# FishGuard AI

The Forecast tab opens the latest three-day issue. The archive preserves the distinction between simulations and operational forecasts. Historical results and Analysis share the selected location and date. Reference chlorophyll can arrive later than a forecast. SHAP contributions explain model output and do not establish causation.

## Local web development

From the repository root, start the API in PowerShell with the prepared backend environment and research database.

```powershell
cd backend
.\.venv\Scripts\python.exe -m uvicorn app.main:app --host 127.0.0.1 --port 8000
```

Open another terminal at the repository root.

```powershell
cd frontend
npm ci
npm run web
```

Open the address Expo prints. The API defaults to http://127.0.0.1:8000. To use another server, set the origin in frontend/.env.local and restart Expo.

```dotenv
EXPO_PUBLIC_API_URL=http://127.0.0.1:8001
```

Omit the /api suffix. This value is visible in the client. Keep credentials out of it. On a separate device use an address reachable from that device and configure the API to allow the web origin. The interactive Leaflet and Plotly maps target the web browser. Basemap tiles require internet access.

The admin dashboard and scheduled forecasting job run separately from Expo.

## Checks

```powershell
npx tsc --noEmit
npm run lint
npx expo export --platform web
```

Use a new native build to verify changes to the launcher icon, fishguard URL scheme and splash screen.
