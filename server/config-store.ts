import fs from 'fs';
import path from 'path';

export interface QueryHistory {
  id: string;
  plate: string;
  timestamp: string;
  status: 'success' | 'failed' | 'running';
  result?: string;
  error?: string;
}

export interface Vehicle {
  id: string;
  plate: string;
  owner?: string;
  createdAt: string;
}

export interface BotConfig {
  telegramToken: string;
  telegramChatId: string;
  botActive: boolean;
  history: QueryHistory[];
  logs: string[];
  vehicles: Vehicle[];
}

const IS_NETLIFY = !!process.env.NETLIFY || !!process.env.LAMBDA_TASK_ROOT;
const CONFIG_PATH = IS_NETLIFY 
  ? path.join('/tmp', 'config.json') 
  : path.join(process.cwd(), 'data', 'config.json');

const DEFAULT_CONFIG: BotConfig = {
  telegramToken: '',
  telegramChatId: '',
  botActive: false,
  history: [],
  logs: [],
  vehicles: [],
};

// Keep config in memory to support read-only/serverless environments (like Netlify)
let memoryConfig: BotConfig | null = null;

// Ensure data directory exists
function ensureDirectory() {
  const dir = path.dirname(CONFIG_PATH);
  if (!fs.existsSync(dir)) {
    try {
      fs.mkdirSync(dir, { recursive: true });
    } catch (err) {
      console.warn('Could not create directory for config, may be read-only:', err);
    }
  }
}

export function getConfig(): BotConfig {
  if (!memoryConfig) {
    memoryConfig = { ...DEFAULT_CONFIG };
    try {
      ensureDirectory();
      if (fs.existsSync(CONFIG_PATH)) {
        const data = fs.readFileSync(CONFIG_PATH, 'utf8');
        const parsed = JSON.parse(data);
        memoryConfig = {
          ...DEFAULT_CONFIG,
          ...parsed,
          history: parsed.history || [],
          logs: parsed.logs || [],
          vehicles: parsed.vehicles || [],
        };
      }
    } catch (error) {
      console.error('Error reading config from disk:', error);
    }
  }

  // Always merge/override with environment variables (crucial for Netlify deployment)
  if (process.env.TELEGRAM_TOKEN) {
    memoryConfig.telegramToken = process.env.TELEGRAM_TOKEN;
  }
  if (process.env.TELEGRAM_CHAT_ID) {
    memoryConfig.telegramChatId = process.env.TELEGRAM_CHAT_ID;
  }
  return { ...memoryConfig };
}

export function saveConfig(config: Partial<BotConfig>): BotConfig {
  // Ensure memoryConfig is loaded
  const current = getConfig();
  
  // Update memory state
  memoryConfig = {
    ...current,
    ...config,
  };

  // Try saving to disk (it might fail on serverless, but the in-memory cache is successfully updated!)
  try {
    ensureDirectory();
    fs.writeFileSync(CONFIG_PATH, JSON.stringify(memoryConfig, null, 2), 'utf8');
  } catch (err) {
    console.warn('Failed to write config file (safe on serverless/read-only):', err);
  }
  return { ...memoryConfig };
}

export function addLog(message: string) {
  const timestamp = new Date().toISOString();
  const logMsg = `[${timestamp}] ${message}`;
  console.log(logMsg);
  
  const current = getConfig();
  const logs = [logMsg, ...current.logs].slice(0, 100); // Limit to last 100 logs
  saveConfig({ logs });
}

export function addHistoryEntry(plate: string, status: 'success' | 'failed' | 'running', result?: string, error?: string): string {
  const id = Math.random().toString(36).substring(2, 9);
  const entry: QueryHistory = {
    id,
    plate: plate.toUpperCase().replace(/\s/g, ''),
    timestamp: new Date().toISOString(),
    status,
    result,
    error,
  };
  
  const current = getConfig();
  const history = [entry, ...current.history].slice(0, 50); // Keep last 50 queries
  saveConfig({ history });
  return id;
}

export function updateHistoryEntry(id: string, update: Partial<QueryHistory>) {
  const current = getConfig();
  const history = current.history.map((entry) => {
    if (entry.id === id) {
      return { ...entry, ...update };
    }
    return entry;
  });
  saveConfig({ history });
}

export function addVehicle(plate: string, owner?: string): Vehicle {
  const cleanPlate = plate.toUpperCase().replace(/\s/g, '');
  const current = getConfig();
  
  // Check if plate already exists
  const existing = current.vehicles.find(v => v.plate === cleanPlate);
  if (existing) {
    if (owner !== undefined) {
      existing.owner = owner;
      saveConfig({ vehicles: current.vehicles });
    }
    return existing;
  }

  const id = Math.random().toString(36).substring(2, 9);
  const newVehicle: Vehicle = {
    id,
    plate: cleanPlate,
    owner: owner || '',
    createdAt: new Date().toISOString(),
  };

  saveConfig({ vehicles: [...current.vehicles, newVehicle] });
  return newVehicle;
}

export function removeVehicle(id: string): boolean {
  const current = getConfig();
  const initialCount = current.vehicles.length;
  // Allow removal by ID or plate directly
  const filtered = current.vehicles.filter(v => v.id !== id && v.plate !== id.toUpperCase().replace(/\s/g, ''));
  
  if (filtered.length !== initialCount) {
    saveConfig({ vehicles: filtered });
    return true;
  }
  return false;
}
