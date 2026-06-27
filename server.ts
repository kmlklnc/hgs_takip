import express from 'express';
import path from 'path';
import crypto from 'crypto';
import { createServer as createViteServer } from 'vite';
import { 
  getConfig, 
  saveConfig, 
  addLog, 
  addHistoryEntry, 
  updateHistoryEntry,
  addVehicle,
  removeVehicle
} from './server/config-store';
import { queryLicensePlate } from './server/scraper';
import { initTelegramBot, handleTelegramUpdate, sendTelegramMessage, stopTelegramPolling } from './server/telegram';

const app = express();
const PORT = 3000;

app.use(express.json());

// Auth Utilities and Middleware
const getCredentials = () => {
  const username = process.env.ADMIN_USERNAME || 'admin';
  const password = process.env.ADMIN_PASSWORD || 'admin123';
  return { username, password };
};

const getSessionToken = () => {
  const { username, password } = getCredentials();
  return crypto.createHash('sha256').update(`${username}:${password}:kgm-salt-2026`).digest('hex');
};

// Middleware to protect API routes (exempting login, check-auth, and telegram webhook)
app.use((req, res, next) => {
  if (!req.path.startsWith('/api')) {
    return next();
  }

  const exemptRoutes = [
    '/api/auth/login',
    '/api/auth/check',
    '/api/telegram-webhook'
  ];

  if (exemptRoutes.includes(req.path)) {
    return next();
  }

  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Unauthorized: Missing or invalid token' });
  }

  const token = authHeader.split(' ')[1];
  const expectedToken = getSessionToken();

  if (token !== expectedToken) {
    return res.status(401).json({ error: 'Unauthorized: Invalid token' });
  }

  next();
});

// Authentication endpoints
app.post('/api/auth/login', (req, res) => {
  const { username, password } = req.body;
  const creds = getCredentials();

  if (username === creds.username && password === creds.password) {
    return res.json({ success: true, token: getSessionToken() });
  }

  return res.status(401).json({ success: false, error: 'Hatalı kullanıcı adı veya şifre!' });
});

app.get('/api/auth/check', (req, res) => {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.json({ authenticated: false });
  }

  const token = authHeader.split(' ')[1];
  const expectedToken = getSessionToken();

  if (token === expectedToken) {
    return res.json({ authenticated: true });
  }

  return res.json({ authenticated: false });
});

// API Endpoints for Dashboard Control Panel

// Get Current Configuration, Logs & History
app.get('/api/config', (req, res) => {
  res.json(getConfig());
});

// Update/Save Configuration
app.post('/api/config', async (req, res) => {
  const { telegramToken, telegramChatId } = req.body;
  
  if (telegramToken === undefined || telegramChatId === undefined) {
    return res.status(400).json({ error: 'Missing telegramToken or telegramChatId' });
  }

  addLog('Updating Telegram Configuration...');
  const updated = saveConfig({
    telegramToken: telegramToken.trim(),
    telegramChatId: telegramChatId.trim(),
  });

  // Re-initialize Telegram Bot with new settings
  try {
    const host = req.get('host');
    const requestUrl = host ? `https://${host}` : undefined;
    await initTelegramBot(requestUrl);
  } catch (err: any) {
    addLog(`Error initializing bot: ${err.message}`);
  }

  res.json(updated);
});

// Toggle Bot Status
app.post('/api/config/toggle-bot', async (req, res) => {
  const current = getConfig();
  const nextActive = !current.botActive;

  addLog(`Toggling bot active state to: ${nextActive}`);

  if (nextActive) {
    saveConfig({ botActive: true });
    const host = req.get('host');
    const requestUrl = host ? `https://${host}` : undefined;
    await initTelegramBot(requestUrl);
  } else {
    stopTelegramPolling();
    saveConfig({ botActive: false });
    // Clear webhook
    if (current.telegramToken) {
      try {
        const axios = (await import('axios')).default;
        await axios.post(`https://api.telegram.org/bot${current.telegramToken}/setWebhook`, { url: '' });
        addLog('Telegram webhook cleared.');
      } catch (err) {
        // Safe ignore
      }
    }
  }

  res.json(getConfig());
});

// Clear Logs and Query History
app.post('/api/config/clear', (req, res) => {
  const cleared = saveConfig({
    history: [],
    logs: [`[${new Date().toISOString()}] Configuration and query history cleared.`]
  });
  res.json(cleared);
});

// Save a new vehicle profile
app.post('/api/vehicles', (req, res) => {
  const { plate, owner } = req.body;
  if (!plate) {
    return res.status(400).json({ error: 'License plate is required.' });
  }
  const newVehicle = addVehicle(plate, owner);
  addLog(`Vehicle registered: ${newVehicle.plate} (${newVehicle.owner || 'İsimsiz'})`);
  res.json(getConfig());
});

// Delete a saved vehicle profile
app.delete('/api/vehicles/:id', (req, res) => {
  const { id } = req.params;
  const success = removeVehicle(id);
  if (success) {
    addLog(`Vehicle registration deleted: ${id}`);
  }
  res.json(getConfig());
});

// Perform manual plate search from Control Panel
app.post('/api/search', async (req, res) => {
  const { plate } = req.body;
  if (!plate) {
    return res.status(400).json({ error: 'License plate is required.' });
  }

  const cleanPlate = plate.toUpperCase().replace(/\s/g, '');
  addLog(`Manual web panel search triggered for: ${cleanPlate}`);

  const historyId = addHistoryEntry(cleanPlate, 'running');

  // Trigger scraper
  const result = await queryLicensePlate(cleanPlate);

  if (result.success && result.report) {
    updateHistoryEntry(historyId, { status: 'success', result: result.report });
    
    // Attempt to also send report to Telegram if chat ID is set
    const current = getConfig();
    if (current.telegramToken && current.telegramChatId) {
      addLog(`Sending manual search report to Telegram Chat ${current.telegramChatId}`);
      await sendTelegramMessage(
        current.telegramToken,
        current.telegramChatId,
        `📊 *Web Panelinden Tetiklenen Manuel Sorgu Sonucu*\n\nPlaka: *${cleanPlate}*\n\n${result.report}`
      );
    }

    res.json({ success: true, report: result.report });
  } else {
    const errMsg = result.error || 'Failed to complete query.';
    updateHistoryEntry(historyId, { status: 'failed', error: errMsg });
    res.json({ success: false, error: errMsg });
  }
});

// Telegram Webhook receiver endpoint
app.post('/api/telegram-webhook', async (req, res) => {
  try {
    const update = req.body;
    await handleTelegramUpdate(update);
    res.status(200).send('OK');
  } catch (error: any) {
    console.error('Webhook processing error:', error);
    res.status(500).send('Internal Server Error');
  }
});

// Export app for Netlify Serverless compatibility
export { app };

const IS_SERVERLESS = !!process.env.NETLIFY || !!process.env.LAMBDA_TASK_ROOT;

// Integrates Vite Server Middleware in development or serves production assets
async function bootstrap() {
  if (process.env.NODE_ENV !== 'production') {
    addLog('Bootstrapping server in DEVELOPMENT mode...');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    addLog('Bootstrapping server in PRODUCTION mode...');
    const distPath = path.join(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    addLog(`Server successfully running on port ${PORT}`);
    
    // Auto-start Telegram Bot on boot
    initTelegramBot().catch((err) => {
      addLog(`Bot startup failed: ${err.message}`);
    });
  });
}

if (!IS_SERVERLESS) {
  bootstrap();
}
