import React, { useState, useEffect, useRef } from 'react';
import { 
  Bot, 
  Send, 
  Settings, 
  History, 
  ListTodo, 
  Search, 
  AlertCircle, 
  CheckCircle, 
  Play, 
  X, 
  RefreshCw, 
  HelpCircle,
  FileText,
  Clock,
  Car,
  Check,
  Lock,
  LogOut
} from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';

// Intercept all native fetch calls to automatically attach the stored authentication token
const originalFetch = window.fetch;
window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
  const token = localStorage.getItem('auth_token');
  if (token) {
    init = init || {};
    init.headers = {
      ...init.headers,
      'Authorization': `Bearer ${token}`
    };
  }
  return originalFetch(input, init);
};

interface QueryHistory {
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

interface BotConfig {
  telegramToken: string;
  telegramChatId: string;
  botActive: boolean;
  history: QueryHistory[];
  logs: string[];
  vehicles: Vehicle[];
}

export default function App() {
  const [isAuthenticated, setIsAuthenticated] = useState<boolean | null>(null);
  const [usernameInput, setUsernameInput] = useState('');
  const [passwordInput, setPasswordInput] = useState('');
  const [loginError, setLoginError] = useState('');
  const [isLoggingIn, setIsLoggingIn] = useState(false);

  const [config, setConfig] = useState<BotConfig>({
    telegramToken: '',
    telegramChatId: '',
    botActive: false,
    history: [],
    logs: [],
    vehicles: []
  });

  const [tokenInput, setTokenInput] = useState('');
  const [chatIdInput, setChatIdInput] = useState('');
  const [plateQuery, setPlateQuery] = useState('');
  const [isSearching, setIsSearching] = useState(false);
  const [manualResult, setManualResult] = useState<{ success: boolean; report?: string; error?: string } | null>(null);
  
  const [newPlate, setNewPlate] = useState('');
  const [newOwner, setNewOwner] = useState('');
  const [isSavingVehicle, setIsSavingVehicle] = useState(false);
  const [deletingVehicleId, setDeletingVehicleId] = useState<string | null>(null);
  
  const [isBulkSearching, setIsBulkSearching] = useState(false);
  const [bulkProgress, setBulkProgress] = useState<{
    total: number;
    current: number;
    activePlate: string;
    results: Array<{ id: string; plate: string; owner?: string; status: 'waiting' | 'running' | 'success' | 'failed'; error?: string; report?: string }>;
  } | null>(null);
  const cancelBulkRef = useRef<boolean>(false);
  
  const [isLoadingConfig, setIsLoadingConfig] = useState(true);
  const [saveStatus, setSaveStatus] = useState<'idle' | 'saving' | 'success' | 'error'>('idle');
  const [activeTab, setActiveTab] = useState<'dashboard' | 'history' | 'logs' | 'setup'>('dashboard');

  const logsEndRef = useRef<HTMLDivElement>(null);

  // Check authorization on mount
  useEffect(() => {
    const checkAuth = async () => {
      const token = localStorage.getItem('auth_token');
      if (!token) {
        setIsAuthenticated(false);
        return;
      }

      try {
        const res = await fetch('/api/auth/check');
        if (res.ok) {
          const data = await res.json();
          if (data.authenticated) {
            setIsAuthenticated(true);
          } else {
            localStorage.removeItem('auth_token');
            setIsAuthenticated(false);
          }
        } else {
          localStorage.removeItem('auth_token');
          setIsAuthenticated(false);
        }
      } catch {
        setIsAuthenticated(false);
      }
    };

    checkAuth();
  }, []);

  // Fetch configuration on load and start periodic refresh (every 3 seconds)
  const fetchConfig = async (silent = false) => {
    if (!localStorage.getItem('auth_token')) return;
    if (!silent) setIsLoadingConfig(true);
    try {
      const res = await fetch('/api/config');
      if (res.status === 401) {
        localStorage.removeItem('auth_token');
        setIsAuthenticated(false);
        return;
      }
      if (res.ok) {
        const data: BotConfig = await res.json();
        setConfig(data);
        if (!silent) {
          setTokenInput(data.telegramToken);
          setChatIdInput(data.telegramChatId);
        }
      }
    } catch (error) {
      console.error('Failed to load bot configuration:', error);
    } finally {
      if (!silent) setIsLoadingConfig(false);
    }
  };

  useEffect(() => {
    if (isAuthenticated) {
      fetchConfig();
      const interval = setInterval(() => {
        fetchConfig(true);
      }, 3000);
      return () => clearInterval(interval);
    }
  }, [isAuthenticated]);

  // Save Config Changes
  const handleSaveConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaveStatus('saving');
    try {
      const res = await fetch('/api/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          telegramToken: tokenInput,
          telegramChatId: chatIdInput
        })
      });
      if (res.ok) {
        setSaveStatus('success');
        const data = await res.json();
        setConfig(data);
        setTimeout(() => setSaveStatus('idle'), 3000);
      } else {
        setSaveStatus('error');
      }
    } catch (err) {
      setSaveStatus('error');
    }
  };

  // Toggle active status
  const handleToggleBot = async () => {
    try {
      const res = await fetch('/api/config/toggle-bot', { method: 'POST' });
      if (res.ok) {
        const data = await res.json();
        setConfig(data);
      }
    } catch (err) {
      console.error(err);
    }
  };

  // Clear system history & logs
  const handleClearAll = async () => {
    if (!confirm('Tüm sorgu geçmişini ve sistem günlüklerini temizlemek istediğinize emin misiniz?')) return;
    try {
      const res = await fetch('/api/config/clear', { method: 'POST' });
      if (res.ok) {
        const data = await res.json();
        setConfig(data);
        setManualResult(null);
      }
    } catch (err) {
      console.error(err);
    }
  };

  // Manual plate search
  const handleManualSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!plateQuery.trim()) return;

    setIsSearching(true);
    setManualResult(null);
    setActiveTab('dashboard');

    try {
      const res = await fetch('/api/search', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ plate: plateQuery })
      });
      if (res.ok) {
        const data = await res.json();
        setManualResult(data);
        fetchConfig(true); // refresh history quickly
      } else {
        setManualResult({ success: false, error: 'Sunucuyla bağlantı kurulamadı.' });
      }
    } catch (error: any) {
      setManualResult({ success: false, error: error.message || 'Bilinmeyen bir hata oluştu.' });
    } finally {
      setIsSearching(false);
    }
  };

  // Save/Register a new vehicle profile
  const handleAddVehicle = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newPlate.trim()) return;
    setIsSavingVehicle(true);
    try {
      const res = await fetch('/api/vehicles', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ plate: newPlate, owner: newOwner })
      });
      if (res.ok) {
        const data = await res.json();
        setConfig(data);
        setNewPlate('');
        setNewOwner('');
      }
    } catch (err) {
      console.error(err);
    } finally {
      setIsSavingVehicle(false);
    }
  };

  // Delete a saved vehicle profile
  const handleDeleteVehicle = async (id: string) => {
    try {
      const res = await fetch(`/api/vehicles/${id}`, { method: 'DELETE' });
      if (res.ok) {
        const data = await res.json();
        setConfig(data);
        if (deletingVehicleId === id) {
          setDeletingVehicleId(null);
        }
      }
    } catch (err) {
      console.error(err);
    }
  };

  // Select a vehicle and query it
  const handleSelectVehicle = async (plate: string) => {
    setPlateQuery(plate);
    setIsSearching(true);
    setManualResult(null);
    setActiveTab('dashboard');

    try {
      const res = await fetch('/api/search', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ plate })
      });
      if (res.ok) {
        const data = await res.json();
        setManualResult(data);
        fetchConfig(true);
      } else {
        setManualResult({ success: false, error: 'Sunucuyla bağlantı kurulamadı.' });
      }
    } catch (error: any) {
      setManualResult({ success: false, error: error.message || 'Bilinmeyen bir hata oluştu.' });
    } finally {
      setIsSearching(false);
    }
  };

  // Run query for all registered vehicles sequentially
  const handleBulkSearch = async () => {
    if (!config.vehicles || config.vehicles.length === 0) return;
    if (isBulkSearching) return;

    setIsBulkSearching(true);
    cancelBulkRef.current = false;
    
    // Initialize bulk progress structure
    const initialResults = config.vehicles.map((v) => ({
      id: v.id,
      plate: v.plate,
      owner: v.owner,
      status: 'waiting' as const,
    }));

    setBulkProgress({
      total: config.vehicles.length,
      current: 0,
      activePlate: '',
      results: initialResults,
    });

    for (let i = 0; i < config.vehicles.length; i++) {
      if (cancelBulkRef.current) {
        break;
      }

      const currentVehicle = config.vehicles[i];
      
      // Update state: setting active index and status to running
      setBulkProgress((prev) => {
        if (!prev) return null;
        const updatedResults = [...prev.results];
        updatedResults[i] = { ...updatedResults[i], status: 'running' };
        return {
          ...prev,
          current: i + 1,
          activePlate: currentVehicle.plate,
          results: updatedResults,
        };
      });

      try {
        const res = await fetch('/api/search', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ plate: currentVehicle.plate })
        });
        
        if (cancelBulkRef.current) {
          break;
        }

        if (res.ok) {
          const data = await res.json();
          setBulkProgress((prev) => {
            if (!prev) return null;
            const updatedResults = [...prev.results];
            updatedResults[i] = {
              ...updatedResults[i],
              status: data.success ? 'success' : 'failed',
              report: data.report,
              error: data.error,
            };
            return {
              ...prev,
              results: updatedResults,
            };
          });
        } else {
          setBulkProgress((prev) => {
            if (!prev) return null;
            const updatedResults = [...prev.results];
            updatedResults[i] = {
              ...updatedResults[i],
              status: 'failed',
              error: 'Sunucu hatası veya bağlantı kesildi.',
            };
            return {
              ...prev,
              results: updatedResults,
            };
          });
        }
      } catch (err: any) {
        if (cancelBulkRef.current) {
          break;
        }
        setBulkProgress((prev) => {
          if (!prev) return null;
          const updatedResults = [...prev.results];
          updatedResults[i] = {
            ...updatedResults[i],
            status: 'failed',
            error: err.message || 'Hata oluştu.',
          };
          return {
            ...prev,
            results: updatedResults,
          };
        });
      }

      // Add a small friendly delay between sequential scrape runs to avoid heavy load or IP rate limiting
      if (i < config.vehicles.length - 1 && !cancelBulkRef.current) {
        await new Promise((resolve) => setTimeout(resolve, 1500));
      }
    }

    setIsBulkSearching(false);
    fetchConfig(true);
  };

  const handleCancelBulk = () => {
    cancelBulkRef.current = true;
    setIsBulkSearching(false);
    setBulkProgress((prev) => {
      if (!prev) return null;
      const updatedResults = prev.results.map((r) => 
        r.status === 'running' || r.status === 'waiting' 
          ? { ...r, status: 'failed' as const, error: 'İptal edildi.' } 
          : r
      );
      return {
        ...prev,
        results: updatedResults,
      };
    });
  };

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!usernameInput.trim() || !passwordInput.trim()) return;

    setIsLoggingIn(true);
    setLoginError('');

    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username: usernameInput,
          password: passwordInput
        })
      });

      if (res.ok) {
        const data = await res.json();
        if (data.success && data.token) {
          localStorage.setItem('auth_token', data.token);
          setIsAuthenticated(true);
        } else {
          setLoginError(data.error || 'Giriş başarısız.');
        }
      } else {
        const data = await res.json().catch(() => ({}));
        setLoginError(data.error || 'Kullanıcı adı veya şifre hatalı!');
      }
    } catch (err) {
      setLoginError('Sunucu bağlantısı başarısız oldu.');
    } finally {
      setIsLoggingIn(false);
    }
  };

  const handleLogout = () => {
    localStorage.removeItem('auth_token');
    setIsAuthenticated(false);
    setConfig({
      telegramToken: '',
      telegramChatId: '',
      botActive: false,
      history: [],
      logs: [],
      vehicles: []
    });
  };

  // Format Timestamps nicely
  const formatTime = (isoString: string) => {
    try {
      const date = new Date(isoString);
      return date.toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit', second: '2-digit' }) + 
        ' ' + date.toLocaleDateString('tr-TR', { day: '2-digit', month: '2-digit', year: 'numeric' });
    } catch {
      return isoString;
    }
  };

  if (isAuthenticated === null) {
    return (
      <div className="min-h-screen bg-[#0a0a0c] text-slate-200 font-sans flex items-center justify-center">
        <div className="flex flex-col items-center gap-4">
          <RefreshCw className="w-8 h-8 text-blue-500 animate-spin" />
          <p className="text-sm text-slate-400">Oturum kontrol ediliyor...</p>
        </div>
      </div>
    );
  }

  if (isAuthenticated === false) {
    return (
      <div className="min-h-screen bg-[#0a0a0c] text-slate-200 font-sans relative flex items-center justify-center p-4">
        {/* Background Glow Decoration */}
        <div className="absolute top-1/4 left-1/4 w-[400px] h-[400px] bg-blue-500/5 rounded-full blur-[100px] -z-10 pointer-events-none" />
        <div className="absolute bottom-1/4 right-1/4 w-[400px] h-[400px] bg-blue-600/5 rounded-full blur-[100px] -z-10 pointer-events-none" />

        <div className="w-full max-w-md bg-[#141418] border border-white/5 rounded-2xl p-8 shadow-xl relative overflow-hidden">
          <div className="absolute top-0 right-0 w-24 h-24 bg-blue-500/5 rounded-full blur-xl pointer-events-none" />
          
          <div className="flex flex-col items-center mb-8">
            <div className="w-14 h-14 bg-blue-600 rounded-2xl flex items-center justify-center shadow-lg shadow-blue-500/15 mb-4">
              <Bot className="w-8 h-8 text-white" />
            </div>
            <h2 className="text-xl font-serif italic text-white text-center">KGM İhlal Takip Botu</h2>
            <p className="text-xs text-slate-400 mt-1 uppercase tracking-wider text-center">Yönetici Giriş Paneli</p>
          </div>

          {loginError && (
            <motion.div 
              initial={{ opacity: 0, y: -10 }}
              animate={{ opacity: 1, y: 0 }}
              className="bg-rose-500/10 border border-rose-500/25 text-rose-400 p-4 rounded-xl text-xs flex items-center gap-3 mb-6"
            >
              <AlertCircle className="w-4 h-4 flex-shrink-0" />
              <span>{loginError}</span>
            </motion.div>
          )}

          <form onSubmit={handleLogin} className="space-y-5">
            <div>
              <label className="block text-slate-400 text-xs font-semibold uppercase tracking-wider mb-2">
                Kullanıcı Adı
              </label>
              <div className="relative">
                <input
                  type="text"
                  required
                  value={usernameInput}
                  onChange={(e) => setUsernameInput(e.target.value)}
                  placeholder="Yönetici kullanıcı adı"
                  className="w-full pl-4 pr-4 py-3 bg-black/40 border border-white/10 rounded-xl text-white placeholder-slate-600 focus:outline-none focus:ring-2 focus:ring-blue-500 text-sm font-sans"
                />
              </div>
            </div>

            <div>
              <label className="block text-slate-400 text-xs font-semibold uppercase tracking-wider mb-2">
                Şifre
              </label>
              <div className="relative">
                <input
                  type="password"
                  required
                  value={passwordInput}
                  onChange={(e) => setPasswordInput(e.target.value)}
                  placeholder="Yönetici şifresi"
                  className="w-full pl-4 pr-4 py-3 bg-black/40 border border-white/10 rounded-xl text-white placeholder-slate-600 focus:outline-none focus:ring-2 focus:ring-blue-500 text-sm font-sans"
                />
              </div>
            </div>

            <button
              type="submit"
              disabled={isLoggingIn}
              className="w-full py-3.5 bg-blue-600 hover:bg-blue-700 disabled:bg-blue-800 text-white rounded-xl font-semibold text-sm transition-all shadow-lg shadow-blue-500/10 flex items-center justify-center gap-2 cursor-pointer"
            >
              {isLoggingIn ? (
                <>
                  <RefreshCw className="w-4 h-4 animate-spin" />
                  <span>Giriş Yapılıyor...</span>
                </>
              ) : (
                <>
                  <Lock className="w-4 h-4" />
                  <span>Güvenli Giriş Yap</span>
                </>
              )}
            </button>
          </form>

          <div className="mt-8 pt-6 border-t border-white/5 text-center">
            <p className="text-[10px] text-slate-500 leading-relaxed uppercase tracking-wider">
              Giriş bilgileri için .env dosyasını kontrol edin.<br/>
              Varsayılan: <strong className="text-slate-400">admin</strong> / <strong className="text-slate-400">admin123</strong>
            </p>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#0a0a0c] text-slate-200 font-sans selection:bg-blue-600 selection:text-white relative flex flex-col justify-between">
      {/* Background Glow Decoration */}
      <div className="absolute top-0 right-0 w-[500px] h-[500px] bg-blue-500/5 rounded-full blur-[120px] -z-10 pointer-events-none" />
      <div className="absolute bottom-0 left-0 w-[500px] h-[500px] bg-blue-600/5 rounded-full blur-[120px] -z-10 pointer-events-none" />

      <div className="relative z-10 max-w-7xl mx-auto px-4 py-8 sm:px-6 lg:px-8 w-full flex-1 flex flex-col justify-between">
        <div>
          {/* Header Section */}
          <header className="flex flex-col md:flex-row md:items-center md:justify-between border-b border-white/10 pb-6 mb-8 gap-4">
            <div>
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 bg-blue-600 rounded flex items-center justify-center shadow-lg shadow-blue-500/10">
                  <span className="text-white font-serif font-bold text-xl">K</span>
                </div>
                <div>
                  <h1 className="text-2xl font-serif italic tracking-wide text-white flex items-center gap-2">
                    KGM İhlal Takip Botu
                    <span className="text-[10px] uppercase tracking-wider bg-blue-500/10 text-blue-400 px-2.5 py-0.5 rounded-full border border-blue-500/20 font-sans">
                      Telegram Entegrasyonu
                    </span>
                  </h1>
                  <p className="text-slate-400 text-xs mt-0.5 uppercase tracking-wide">
                    Plaka ihlal takip paneli ve Telegram entegrasyonu
                  </p>
                </div>
              </div>
            </div>

            <div className="flex items-center gap-3 self-start md:self-auto">
              {/* Status indicator button */}
              <button
                onClick={handleToggleBot}
                disabled={!config.telegramToken}
                className={`px-4 py-2 rounded-xl text-sm font-semibold flex items-center gap-2.5 transition-all cursor-pointer ${
                  !config.telegramToken 
                    ? 'bg-[#141418] text-slate-500 border border-white/5 cursor-not-allowed'
                    : config.botActive
                    ? 'bg-emerald-500/10 border border-emerald-500/25 text-emerald-400 shadow-none'
                    : 'bg-rose-500/10 border border-rose-500/25 text-rose-400 shadow-none'
                }`}
                title={!config.telegramToken ? 'Lütfen önce Bot Token giriniz' : 'Bot durumunu değiştir'}
              >
                <div className={`w-2.5 h-2.5 rounded-full ${config.botActive && config.telegramToken ? 'bg-emerald-400 animate-pulse' : 'bg-rose-400'}`} />
                {config.botActive && config.telegramToken ? 'Bot Aktif (Çalışıyor)' : 'Bot Pasif (Durduruldu)'}
              </button>

              <button
                onClick={() => fetchConfig(false)}
                className="p-2 bg-white/5 hover:bg-white/10 border border-white/10 rounded-xl text-slate-300 transition-colors cursor-pointer"
                title="Yenile"
              >
                <RefreshCw className="w-5 h-5" />
              </button>

              <button
                onClick={handleLogout}
                className="p-2 bg-rose-500/10 hover:bg-rose-500/20 border border-rose-500/20 rounded-xl text-rose-400 transition-colors cursor-pointer flex items-center gap-1.5 px-3.5"
                title="Çıkış Yap"
              >
                <LogOut className="w-4 h-4" />
                <span className="text-xs font-semibold hidden sm:inline">Çıkış Yap</span>
              </button>
            </div>
          </header>

          {/* Navigation Tabs */}
          <nav className="flex space-x-1 bg-[#0f0f12] p-1.5 rounded-xl border border-white/10 mb-8 max-w-md">
            {[
              { id: 'dashboard', label: 'Panel', icon: Bot },
              { id: 'history', label: 'Geçmiş', icon: History },
              { id: 'logs', label: 'Günlükler', icon: FileText },
              { id: 'setup', label: 'Kurulum Rehberi', icon: HelpCircle },
            ].map((tab) => {
              const Icon = tab.icon;
              return (
                <button
                  key={tab.id}
                  onClick={() => setActiveTab(tab.id as any)}
                  className={`flex items-center gap-2 px-4 py-2.5 rounded-lg text-sm font-medium transition-all w-full justify-center cursor-pointer ${
                    activeTab === tab.id
                      ? 'bg-blue-600 text-white shadow-md font-semibold hover:bg-blue-700'
                      : 'text-slate-400 hover:text-slate-200 hover:bg-white/5'
                  }`}
                >
                  <Icon className="w-4 h-4" />
                  <span className="hidden sm:inline">{tab.label}</span>
                </button>
              );
            })}
          </nav>

          {/* Main Content Sections */}
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">
            
            {/* Left / Middle Columns - Dynamic view based on Active Tab */}
            <div className="lg:col-span-2 space-y-8">
              <AnimatePresence mode="wait">
                
                {/* TAB 1: DASHBOARD / PANEL */}
                {activeTab === 'dashboard' && (
                  <motion.div
                    initial={{ opacity: 0, y: 15 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: -15 }}
                    className="space-y-8"
                  >
                    {/* Manual Query Form */}
                    <div className="bg-[#0f0f12] rounded-2xl border border-white/10 p-6 shadow-2xl relative overflow-hidden">
                      <div className="absolute top-0 right-0 w-24 h-24 bg-blue-500/5 rounded-full blur-2xl pointer-events-none" />
                      <h3 className="text-lg font-serif text-white mb-4 flex items-center gap-2">
                        <Search className="w-5 h-5 text-blue-500" />
                        Anlık Manuel Plaka Sorgula
                      </h3>
                      <p className="text-slate-400 text-sm mb-6">
                        KGM sunucularına anlık sorgu atarak yapay zeka ile captcha doğrulaması yapın. Sonuçlar hem buraya hem de ayarlıysa Telegram grubunuza raporlanır.
                      </p>
                      
                      <form onSubmit={handleManualSearch} className="flex gap-3">
                        <div className="relative flex-1">
                          <input
                            type="text"
                            required
                            value={plateQuery}
                            onChange={(e) => setPlateQuery(e.target.value)}
                            placeholder="Örn: 34XYZ34"
                            className="w-full pl-4 pr-4 py-3.5 bg-black/40 border border-white/10 rounded-xl text-white placeholder-slate-600 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent text-lg font-mono font-bold tracking-wider uppercase"
                          />
                        </div>
                        <button
                          type="submit"
                          disabled={isSearching}
                          className="px-6 py-3.5 bg-blue-600 hover:bg-blue-700 disabled:bg-white/5 disabled:text-slate-600 disabled:border-white/5 border border-transparent rounded-xl text-white font-semibold flex items-center gap-2 transition-all shadow-lg shadow-blue-500/10 cursor-pointer"
                        >
                          {isSearching ? (
                            <>
                              <RefreshCw className="w-5 h-5 animate-spin" />
                              Sorgulanıyor...
                            </>
                          ) : (
                            <>
                              <Play className="w-5 h-5" />
                              Sorgula
                            </>
                          )}
                        </button>
                      </form>
                    </div>

                    {/* Saved Vehicles Section */}
                    <div className="bg-[#0f0f12] rounded-2xl border border-white/10 p-6 shadow-2xl relative overflow-hidden">
                      <div className="absolute top-0 right-0 w-24 h-24 bg-blue-500/5 rounded-full blur-2xl pointer-events-none" />
                      
                      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between mb-6 gap-4">
                        <div>
                          <h3 className="text-lg font-serif text-white flex items-center gap-2">
                            <Car className="w-5 h-5 text-blue-500" />
                            Kayıtlı Araçlarım
                          </h3>
                          <p className="text-slate-400 text-xs mt-1">
                            Sık sorguladığınız araçları kaydedip tek tıklamayla anlık sorgulayabilirsiniz.
                          </p>
                        </div>
                        {config.vehicles && config.vehicles.length > 0 && (
                          <button
                            onClick={handleBulkSearch}
                            disabled={isBulkSearching || isSearching}
                            className="px-4 py-2.5 bg-blue-600 hover:bg-blue-700 disabled:bg-white/5 disabled:text-slate-500 text-white font-semibold rounded-xl text-xs flex items-center justify-center gap-1.5 transition-all cursor-pointer whitespace-nowrap shadow-md shadow-blue-500/10"
                          >
                            <Play className="w-3.5 h-3.5" />
                            Tümünü Sırayla Sorgula
                          </button>
                        )}
                      </div>

                      {/* Add Vehicle Inline Form */}
                      <form onSubmit={handleAddVehicle} className="flex flex-col md:flex-row gap-3 mb-6 bg-black/30 p-4 rounded-xl border border-white/5">
                        <div className="flex-1">
                          <input
                            type="text"
                            required
                            value={newPlate}
                            onChange={(e) => setNewPlate(e.target.value)}
                            placeholder="Plaka (Örn: 34XYZ34)"
                            className="w-full px-4 py-2.5 bg-black/40 border border-white/10 rounded-xl text-white placeholder-slate-600 focus:outline-none focus:ring-2 focus:ring-blue-500 text-sm font-mono font-bold uppercase tracking-wider"
                          />
                        </div>
                        <div className="flex-1">
                          <input
                            type="text"
                            value={newOwner}
                            onChange={(e) => setNewOwner(e.target.value)}
                            placeholder="Araç Açıklaması / Sahibi (Opsiyonel)"
                            className="w-full px-4 py-2.5 bg-black/40 border border-white/10 rounded-xl text-white placeholder-slate-600 focus:outline-none focus:ring-2 focus:ring-blue-500 text-sm"
                          />
                        </div>
                        <button
                          type="submit"
                          disabled={isSavingVehicle || isBulkSearching}
                          className="px-5 py-2.5 bg-blue-600 hover:bg-blue-700 disabled:bg-white/5 disabled:text-slate-600 text-white font-semibold rounded-xl text-sm flex items-center justify-center gap-2 transition-all cursor-pointer whitespace-nowrap"
                        >
                          {isSavingVehicle ? 'Ekleniyor...' : 'Araç Ekle'}
                        </button>
                      </form>

                      {/* Bulk Progress Panel */}
                      {bulkProgress && (
                        <div className="mb-6 bg-black/40 border border-blue-500/20 rounded-xl p-5 relative overflow-hidden">
                          <div className="absolute top-0 right-0 w-16 h-16 bg-blue-500/5 rounded-full blur-xl pointer-events-none" />
                          
                          <div className="flex justify-between items-center mb-3">
                            <div className="flex items-center gap-2">
                              <RefreshCw className={`w-4 h-4 text-blue-500 ${isBulkSearching ? 'animate-spin' : ''}`} />
                              <span className="text-sm font-semibold text-white">
                                {isBulkSearching ? 'Toplu Sorgulama Çalışıyor' : 'Sorgulama Tamamlandı'}
                              </span>
                            </div>
                            <span className="text-xs font-mono font-bold text-blue-500 bg-blue-500/10 px-2.5 py-1 rounded">
                              {bulkProgress.current} / {bulkProgress.total}
                            </span>
                          </div>

                          {/* Progress Bar */}
                          <div className="w-full bg-white/5 rounded-full h-1.5 mb-4 overflow-hidden">
                            <div 
                              className="bg-blue-600 h-1.5 rounded-full transition-all duration-300" 
                              style={{ width: `${(bulkProgress.current / bulkProgress.total) * 100}%` }}
                            />
                          </div>

                          {/* Active plate status details */}
                          {isBulkSearching && bulkProgress.activePlate && (
                            <p className="text-xs text-slate-400 mb-4 flex items-center gap-1.5">
                              <span className="inline-block w-1.5 h-1.5 rounded-full bg-blue-500 animate-pulse" />
                              Şu an sorgulanan plaka: <span className="font-mono font-bold text-white uppercase bg-white/5 px-1.5 py-0.5 rounded">{bulkProgress.activePlate}</span>
                            </p>
                          )}

                          {/* Individual list of progress */}
                          <div className="space-y-2 max-h-48 overflow-y-auto pr-1">
                            {bulkProgress.results.map((r, index) => (
                              <div key={r.id || index} className="flex items-center justify-between gap-3 bg-black/20 p-2.5 rounded-lg border border-white/5 text-xs">
                                <div className="flex items-center gap-2 min-w-0">
                                  <span className="font-mono font-bold text-white uppercase bg-white/5 px-2 py-0.5 rounded border border-white/5">{r.plate}</span>
                                  {r.owner && <span className="text-slate-400 truncate max-w-[120px] sm:max-w-[180px]">({r.owner})</span>}
                                </div>
                                <div className="flex items-center gap-2 flex-shrink-0">
                                  {r.status === 'waiting' && (
                                    <span className="text-slate-500 flex items-center gap-1">
                                      <span className="w-1.5 h-1.5 rounded-full bg-slate-600" /> Sıra Bekliyor
                                    </span>
                                  )}
                                  {r.status === 'running' && (
                                    <span className="text-blue-400 flex items-center gap-1 font-semibold animate-pulse">
                                      <RefreshCw className="w-3 h-3 animate-spin text-blue-500" /> Sorgulanıyor...
                                    </span>
                                  )}
                                  {r.status === 'success' && (
                                    <span className="text-emerald-400 font-semibold flex items-center gap-1">
                                      <Check className="w-3.5 h-3.5" /> Başarılı
                                    </span>
                                  )}
                                  {r.status === 'failed' && (
                                    <span className="text-rose-400 font-semibold flex items-center gap-1" title={r.error || 'Hata Oluştu'}>
                                      <X className="w-3.5 h-3.5" /> Başarısız
                                    </span>
                                  )}
                                </div>
                              </div>
                            ))}
                          </div>

                          <div className="flex justify-end gap-2 mt-4 pt-4 border-t border-white/5">
                            {isBulkSearching ? (
                              <button
                                onClick={handleCancelBulk}
                                className="px-3.5 py-1.5 bg-rose-500/25 hover:bg-rose-500 text-rose-300 hover:text-white rounded-lg text-xs font-semibold cursor-pointer transition-all"
                              >
                                Sorgulamayı Durdur
                              </button>
                            ) : (
                              <button
                                onClick={() => setBulkProgress(null)}
                                className="px-3.5 py-1.5 bg-white/5 hover:bg-white/10 text-slate-300 rounded-lg text-xs font-semibold cursor-pointer transition-all"
                              >
                                Temizle
                              </button>
                            )}
                          </div>
                        </div>
                      )}

                      {/* Vehicles List */}
                      {(!config.vehicles || config.vehicles.length === 0) ? (
                        <div className="text-center py-6 text-slate-500 border border-dashed border-white/5 rounded-xl bg-black/10">
                          <Car className="w-8 h-8 mx-auto mb-2 opacity-25 text-blue-500" />
                          <span className="text-xs">Kayıtlı aracınız bulunmuyor. Yukarıdaki formdan ekleyebilirsiniz.</span>
                        </div>
                      ) : (
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                          {config.vehicles.map((v) => (
                            <div key={v.id} className="bg-black/30 border border-white/5 hover:border-blue-500/30 rounded-xl p-4 flex items-center justify-between gap-4 transition-all group">
                              <div className="flex items-center gap-3 min-w-0">
                                {/* Turkish License Plate Representation */}
                                <div className="flex-shrink-0 flex items-center bg-white text-black font-mono font-extrabold rounded border border-slate-300 shadow-sm overflow-hidden h-9 px-2.5 text-xs tracking-widest select-none">
                                  <div className="bg-[#003399] text-white flex flex-col justify-end items-center text-[7px] font-sans font-bold w-4 h-full -ml-2.5 mr-2 pb-0.5">
                                    <span>TR</span>
                                  </div>
                                  <span className="uppercase">{v.plate}</span>
                                </div>
                                <div className="min-w-0">
                                  <p className="text-slate-300 text-sm font-semibold truncate">
                                    {v.owner || 'Açıklama Yok'}
                                  </p>
                                  <p className="text-[10px] text-slate-500 font-mono mt-0.5">
                                    {formatTime(v.createdAt)}
                                  </p>
                                </div>
                              </div>

                              <div className="flex items-center gap-1.5 flex-shrink-0">
                                <button
                                  onClick={() => handleSelectVehicle(v.plate)}
                                  disabled={isSearching || isBulkSearching || deletingVehicleId === v.id}
                                  className="p-2 bg-blue-500/10 hover:bg-blue-600 text-blue-400 hover:text-white rounded-lg transition-all text-xs font-semibold flex items-center gap-1 cursor-pointer disabled:opacity-40"
                                  title="Anlık Sorgula"
                                >
                                  <Play className="w-3.5 h-3.5" />
                                </button>
                                
                                {deletingVehicleId === v.id ? (
                                  <div className="flex items-center gap-1 bg-rose-500/10 border border-rose-500/20 p-1 rounded-lg">
                                    <button
                                      onClick={() => handleDeleteVehicle(v.id)}
                                      className="px-2 py-1 bg-rose-500 hover:bg-rose-600 text-white rounded text-[10px] font-bold cursor-pointer transition-all"
                                    >
                                      Sil
                                    </button>
                                    <button
                                      onClick={() => setDeletingVehicleId(null)}
                                      className="px-2 py-1 bg-white/5 hover:bg-white/10 text-slate-300 rounded text-[10px] font-medium cursor-pointer transition-all"
                                    >
                                      İptal
                                    </button>
                                  </div>
                                ) : (
                                  <button
                                    onClick={() => setDeletingVehicleId(v.id)}
                                    disabled={isBulkSearching}
                                    className="p-2 bg-rose-500/10 hover:bg-rose-500 text-rose-400 hover:text-white rounded-lg transition-all text-xs font-semibold flex items-center gap-1 cursor-pointer disabled:opacity-40"
                                    title="Kaydı Sil"
                                  >
                                    <X className="w-3.5 h-3.5" />
                                  </button>
                                )}
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>

                    {/* Manual Query Result Visualizer */}
                    {manualResult && (
                      <motion.div
                        initial={{ opacity: 0, scale: 0.98 }}
                        animate={{ opacity: 1, scale: 1 }}
                        className={`bg-[#141418] rounded-2xl border p-6 shadow-xl relative overflow-hidden ${
                          manualResult.success ? 'border-blue-500/30' : 'border-rose-500/30'
                        }`}
                      >
                        <button 
                          onClick={() => setManualResult(null)}
                          className="absolute top-4 right-4 text-slate-400 hover:text-white p-1 rounded-full hover:bg-white/5 cursor-pointer"
                        >
                          <X className="w-5 h-5" />
                        </button>

                        <div className="flex items-start gap-3 mb-4">
                          {manualResult.success ? (
                            <div className="p-2 bg-blue-500/15 rounded-lg text-blue-400">
                              <CheckCircle className="w-6 h-6" />
                            </div>
                          ) : (
                            <div className="p-2 bg-rose-500/10 rounded-lg text-rose-400">
                              <AlertCircle className="w-6 h-6" />
                            </div>
                          )}
                          <div>
                            <span className="text-blue-500 text-[10px] font-mono tracking-widest uppercase">Detaylı İhlal Raporu</span>
                            <h4 className="text-md font-serif text-white mt-0.5">
                              {manualResult.success ? 'Sorgulama Başarıyla Tamamlandı' : 'Sorgulama Hata ile Sonuçlandı'}
                            </h4>
                          </div>
                        </div>

                        {manualResult.success ? (
                          <div className="bg-black/35 rounded-xl p-4 border border-white/5 overflow-x-auto text-sm text-slate-300 whitespace-pre-wrap font-sans leading-relaxed">
                            {manualResult.report}
                          </div>
                        ) : (
                          <div className="bg-rose-500/10 border border-rose-500/20 text-rose-300 rounded-xl p-4 text-sm font-medium">
                            {manualResult.error}
                          </div>
                        )}
                      </motion.div>
                    )}

                    {/* Quick System Summary Metrics */}
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                      <div className="bg-[#141418] rounded-2xl border border-white/10 p-5 flex items-center justify-between shadow-md">
                        <div>
                          <p className="text-slate-400 text-xs font-semibold uppercase tracking-wider">Toplam İstek</p>
                          <h4 className="text-2xl font-bold text-blue-500 mt-1">{config.history.length}</h4>
                        </div>
                        <div className="p-3 bg-blue-500/10 rounded-xl text-blue-400">
                          <History className="w-6 h-6" />
                        </div>
                      </div>

                      <div className="bg-[#141418] rounded-2xl border border-white/10 p-5 flex items-center justify-between shadow-md">
                        <div>
                          <p className="text-slate-400 text-xs font-semibold uppercase tracking-wider">Başarılı Sorgu</p>
                          <h4 className="text-2xl font-bold text-emerald-400 mt-1">
                            {config.history.filter(h => h.status === 'success').length}
                          </h4>
                        </div>
                        <div className="p-3 bg-emerald-500/10 rounded-xl text-emerald-400">
                          <CheckCircle className="w-6 h-6" />
                        </div>
                      </div>

                      <div className="bg-[#141418] rounded-2xl border border-white/10 p-5 flex items-center justify-between shadow-md">
                        <div>
                          <p className="text-slate-400 text-xs font-semibold uppercase tracking-wider">Hata Alınan</p>
                          <h4 className="text-2xl font-bold text-rose-400 mt-1">
                            {config.history.filter(h => h.status === 'failed').length}
                          </h4>
                        </div>
                        <div className="p-3 bg-rose-500/10 rounded-xl text-rose-400">
                          <AlertCircle className="w-6 h-6" />
                        </div>
                      </div>
                    </div>

                    {/* Recent History Table */}
                    <div className="bg-[#0f0f12] rounded-2xl border border-white/10 p-6 shadow-xl">
                      <div className="flex items-center justify-between mb-4">
                        <h3 className="text-lg font-serif text-white flex items-center gap-2">
                          <History className="w-5 h-5 text-blue-500" />
                          Son Sorgulamalar
                        </h3>
                        {config.history.length > 0 && (
                          <button 
                            onClick={() => setActiveTab('history')}
                            className="text-blue-500 hover:text-blue-400 text-xs font-semibold uppercase tracking-wider cursor-pointer"
                          >
                            Tümünü Gör
                          </button>
                        )}
                      </div>

                      {config.history.length === 0 ? (
                        <div className="text-center py-8 text-slate-500">
                          <Clock className="w-12 h-12 mx-auto mb-3 opacity-30 text-blue-500" />
                          Henüz hiç plaka sorgulanmadı.
                        </div>
                      ) : (
                        <div className="divide-y divide-white/5">
                          {config.history.slice(0, 5).map((entry) => (
                            <div key={entry.id} className="py-3 flex items-center justify-between gap-4">
                              <div className="flex items-center gap-3">
                                <span className="font-serif bg-black text-white font-bold px-3 py-1.5 rounded-lg border border-white/10 text-sm tracking-wide">
                                  {entry.plate}
                                </span>
                                <div className="text-xs text-slate-500">
                                  {formatTime(entry.timestamp)}
                                </div>
                              </div>
                              <div className="flex items-center gap-2">
                                {entry.status === 'success' && (
                                  <span className="bg-emerald-500/10 border border-emerald-500/20 text-emerald-400 text-xs px-2.5 py-1 rounded-full font-medium">
                                    Başarılı
                                  </span>
                                )}
                                {entry.status === 'failed' && (
                                  <span className="bg-rose-500/10 border border-rose-500/20 text-rose-400 text-xs px-2.5 py-1 rounded-full font-medium">
                                    Hata
                                  </span>
                                )}
                                {entry.status === 'running' && (
                                  <span className="bg-blue-500/10 border border-blue-500/20 text-blue-400 text-xs px-2.5 py-1 rounded-full font-medium flex items-center gap-1.5">
                                    <RefreshCw className="w-3 h-3 animate-spin" />
                                    Aranıyor
                                  </span>
                                )}
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </motion.div>
                )}

                {/* TAB 2: HISTORY */}
                {activeTab === 'history' && (
                  <motion.div
                    initial={{ opacity: 0, y: 15 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: -15 }}
                    className="bg-[#0f0f12] rounded-2xl border border-white/10 p-6 shadow-xl"
                  >
                    <div className="flex items-center justify-between mb-6">
                      <h3 className="text-lg font-serif text-white flex items-center gap-2">
                        <History className="w-5 h-5 text-blue-500" />
                        Detaylı Sorgulama Geçmişi
                      </h3>
                      <button
                        onClick={handleClearAll}
                        className="px-3.5 py-1.5 bg-rose-500/10 hover:bg-rose-500/20 text-rose-400 border border-rose-500/10 rounded-lg text-xs font-semibold transition-colors cursor-pointer"
                      >
                        Geçmişi Temizle
                      </button>
                    </div>

                    {config.history.length === 0 ? (
                      <div className="text-center py-12 text-slate-500">
                        <History className="w-16 h-16 mx-auto mb-4 opacity-20 text-blue-400" />
                        Sorgulama geçmişi boş.
                      </div>
                    ) : (
                      <div className="space-y-4">
                        {config.history.map((entry) => (
                          <div 
                            key={entry.id} 
                            className="bg-[#141418] border border-white/5 rounded-xl p-4 flex flex-col gap-3"
                          >
                            <div className="flex items-center justify-between">
                              <div className="flex items-center gap-3">
                                <span className="font-serif bg-black text-white font-bold px-3 py-1.5 rounded-lg border border-white/10 text-sm tracking-wide">
                                  {entry.plate}
                                </span>
                                <span className="text-xs text-slate-500">
                                  {formatTime(entry.timestamp)}
                                </span>
                              </div>
                              <span className={`text-xs px-2.5 py-1 rounded-full font-medium ${
                                entry.status === 'success' 
                                  ? 'bg-emerald-500/10 border border-emerald-500/25 text-emerald-400'
                                  : entry.status === 'failed'
                                  ? 'bg-rose-500/10 border border-rose-500/25 text-rose-400'
                                  : 'bg-blue-500/10 border border-blue-500/25 text-blue-400'
                              }`}>
                                {entry.status === 'success' ? 'Başarılı' : entry.status === 'failed' ? 'Başarısız' : 'Aranıyor'}
                              </span>
                            </div>

                            {entry.result && (
                              <div className="bg-black/30 rounded-lg p-3 border border-white/5 text-xs text-slate-300 whitespace-pre-wrap leading-relaxed max-h-48 overflow-y-auto font-sans">
                                {entry.result}
                              </div>
                            )}

                            {entry.error && (
                              <div className="text-xs text-rose-400 font-medium bg-rose-500/5 p-3 rounded-lg border border-rose-500/10">
                                Hata Detayı: {entry.error}
                              </div>
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                  </motion.div>
                )}

                {/* TAB 3: SYSTEM LOGS */}
                {activeTab === 'logs' && (
                  <motion.div
                    initial={{ opacity: 0, y: 15 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: -15 }}
                    className="bg-[#0f0f12] rounded-2xl border border-white/10 p-6 shadow-xl flex flex-col h-[550px]"
                  >
                    <div className="flex items-center justify-between mb-4">
                      <h3 className="text-lg font-serif text-white flex items-center gap-2">
                        <FileText className="w-5 h-5 text-blue-500" />
                        Sistem Günlükleri (Terminal)
                      </h3>
                      <div className="flex items-center gap-2">
                        <div className="w-2 h-2 rounded-full bg-blue-500 animate-pulse" />
                        <span className="text-slate-400 text-xs font-semibold uppercase tracking-wider">Canlı Log Akışı</span>
                      </div>
                    </div>

                    <div className="flex-1 bg-black/60 rounded-xl p-4 font-mono text-xs text-blue-400/90 border border-white/10 overflow-y-auto space-y-1 leading-relaxed">
                      {config.logs.length === 0 ? (
                        <div className="text-slate-500 text-center py-12">Herhangi bir sistem aktivitesi henüz loglanmadı.</div>
                      ) : (
                        config.logs.map((log, index) => (
                          <div key={index} className="hover:bg-white/5 py-0.5 rounded">
                            {log}
                          </div>
                        ))
                      )}
                      <div ref={logsEndRef} />
                    </div>
                  </motion.div>
                )}

                {/* TAB 4: SETUP / BOT SETUP GUIDE */}
                {activeTab === 'setup' && (
                  <motion.div
                    initial={{ opacity: 0, y: 15 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: -15 }}
                    className="bg-[#0f0f12] rounded-2xl border border-white/10 p-6 shadow-xl space-y-6"
                  >
                    <h3 className="text-lg font-serif text-white flex items-center gap-2 mb-2">
                      <HelpCircle className="w-5 h-5 text-blue-500" />
                      Kendi Telegram Botunuzu Kurun
                    </h3>

                    <div className="space-y-4">
                      <div className="flex gap-4">
                        <div className="flex-shrink-0 w-8 h-8 rounded-full bg-blue-500/10 text-blue-400 flex items-center justify-center font-bold text-sm border border-blue-500/20">
                          1
                        </div>
                        <div>
                          <h4 className="text-sm font-semibold text-white">@BotFather aracılığıyla Bot Oluşturun</h4>
                          <p className="text-slate-400 text-xs mt-1 leading-relaxed">
                            Telegram uygulamasında <a href="https://t.me/BotFather" target="_blank" rel="noreferrer" className="text-blue-500 underline hover:text-blue-400 font-medium">@BotFather</a> hesabını aratın ve sohbet başlatın. <code>/newbot</code> komutunu göndererek botunuza isim ve kullanıcı adı verin. BotFather size <code>5830201:AAH...</code> gibi bir <b>Bot Token</b> verecektir.
                          </p>
                        </div>
                      </div>

                      <div className="flex gap-4">
                        <div className="flex-shrink-0 w-8 h-8 rounded-full bg-blue-500/10 text-blue-400 flex items-center justify-center font-bold text-sm border border-blue-500/20">
                          2
                        </div>
                        <div>
                          <h4 className="text-sm font-semibold text-white">Botunuzu Başlatın</h4>
                          <p className="text-slate-400 text-xs mt-1 leading-relaxed">
                            BotFather'ın size verdiği bot linkine tıklayarak botunuzla konuşma başlatın ve <code>/start</code> butonuna tıklayın.
                          </p>
                        </div>
                      </div>

                      <div className="flex gap-4">
                        <div className="flex-shrink-0 w-8 h-8 rounded-full bg-blue-500/10 text-blue-400 flex items-center justify-center font-bold text-sm border border-blue-500/20">
                          3
                        </div>
                        <div>
                          <h4 className="text-sm font-semibold text-white">Chat ID Değerinizi Öğrenin</h4>
                          <p className="text-slate-400 text-xs mt-1 leading-relaxed">
                            Oluşturduğunuz bot, gönderdiğiniz plaka sorgu raporlarını bu Chat ID numaralı Telegram hesabına iletecektir. 
                            Sohbet içinde <code>/start</code> komutunu yollarsanız sistemimiz Chat ID'nizi otomatik algılayıp panele kaydedecektir.
                            Veya Telegram'da <a href="https://t.me/userinfobot" target="_blank" rel="noreferrer" className="text-blue-500 underline hover:text-blue-400 font-medium">@userinfobot</a> botunu başlatarak Chat ID (Id) değerinizi doğrudan el ile de öğrenebilirsiniz.
                          </p>
                        </div>
                      </div>

                      <div className="flex gap-4">
                        <div className="flex-shrink-0 w-8 h-8 rounded-full bg-blue-500/10 text-blue-400 flex items-center justify-center font-bold text-sm border border-blue-500/20">
                          4
                        </div>
                        <div>
                          <h4 className="text-sm font-semibold text-white">Ayarları Kaydedin</h4>
                          <p className="text-slate-400 text-xs mt-1 leading-relaxed">
                            Öğrendiğiniz Token ve Chat ID bilgilerini sağ taraftaki <b>Telegram Entegrasyon Ayarları</b> formuna girip kaydedin ve botu aktif edin!
                          </p>
                        </div>
                      </div>

                      <div className="flex gap-4">
                        <div className="flex-shrink-0 w-8 h-8 rounded-full bg-blue-500/10 text-blue-400 flex items-center justify-center font-bold text-sm border border-blue-500/20">
                          5
                        </div>
                        <div>
                          <h4 className="text-sm font-semibold text-white">Çoklu Araç Yönetim Komutları</h4>
                          <p className="text-slate-400 text-xs mt-1 leading-relaxed">
                            Telegram üzerinden birden fazla kayıtlı aracınızı kolayca yönetmek ve sorgulamak için botunuza şu komutları gönderebilirsiniz:
                          </p>
                          <ul className="list-disc list-inside mt-2.5 text-slate-300 text-xs space-y-1.5 bg-black/40 p-3.5 rounded-xl border border-white/5 font-mono">
                            <li><span className="text-blue-400 font-bold">/araclar</span> - Kayıtlı tüm araçları listeler</li>
                            <li><span className="text-blue-400 font-bold">/aracekle &lt;plaka&gt; [açıklama]</span> - Yeni bir araç kaydeder</li>
                            <li><span className="text-blue-400 font-bold">/aracsil &lt;plaka&gt;</span> - Kayıtlı bir aracı siler</li>
                            <li><span className="text-blue-400 font-bold">/hepsini_sorgula</span> - Tüm kayıtlı araçları sırayla sorgular</li>
                          </ul>
                        </div>
                      </div>
                    </div>
                  </motion.div>
                )}

              </AnimatePresence>
            </div>

            {/* Right Column - Permanent Configuration Sidebar */}
            <div className="space-y-6">
              
              {/* CONFIGURATION CARD */}
              <div className="bg-[#0f0f12] rounded-2xl border border-white/10 p-6 shadow-xl relative overflow-hidden">
                <div className="absolute top-0 right-0 w-24 h-24 bg-blue-500/5 rounded-full blur-2xl pointer-events-none" />
                
                <h3 className="text-lg font-serif text-white mb-5 flex items-center gap-2">
                  <Settings className="w-5 h-5 text-blue-500" />
                  Entegrasyon Ayarları
                </h3>

                <form onSubmit={handleSaveConfig} className="space-y-4">
                  <div>
                    <label className="block text-slate-400 text-xs font-semibold uppercase tracking-wider mb-2">
                      Telegram Bot Token
                    </label>
                    <input
                      type="password"
                      required
                      value={tokenInput}
                      onChange={(e) => setTokenInput(e.target.value)}
                      placeholder="Örn: 583020111:AAH..."
                      className="w-full px-4 py-3 bg-black/40 border border-white/10 rounded-xl text-white placeholder-slate-600 focus:outline-none focus:ring-2 focus:ring-blue-500 text-sm font-mono"
                    />
                  </div>

                  <div>
                    <label className="block text-slate-400 text-xs font-semibold uppercase tracking-wider mb-2">
                      Hedef Chat ID
                    </label>
                    <input
                      type="text"
                      required
                      value={chatIdInput}
                      onChange={(e) => setChatIdInput(e.target.value)}
                      placeholder="Örn: 104820129"
                      className="w-full px-4 py-3 bg-black/40 border border-white/10 rounded-xl text-white placeholder-slate-600 focus:outline-none focus:ring-2 focus:ring-blue-500 text-sm font-mono"
                    />
                  </div>

                  <button
                    type="submit"
                    disabled={saveStatus === 'saving'}
                    className={`w-full py-3 rounded-xl font-semibold text-sm transition-all shadow-md cursor-pointer ${
                      saveStatus === 'saving'
                        ? 'bg-white/5 text-slate-500 border border-white/10'
                        : saveStatus === 'success'
                        ? 'bg-emerald-500/20 border border-emerald-500/30 text-emerald-400 hover:bg-emerald-500/30 font-semibold'
                        : saveStatus === 'error'
                        ? 'bg-rose-500/20 border border-rose-500/30 text-rose-400 hover:bg-rose-500/30 font-semibold'
                        : 'bg-blue-600 hover:bg-blue-700 text-white shadow-lg shadow-blue-500/10 font-semibold'
                    }`}
                  >
                    {saveStatus === 'saving' && 'Kaydediliyor...'}
                    {saveStatus === 'success' && 'Başarıyla Kaydedildi!'}
                    {saveStatus === 'error' && 'Kaydetme Hatası!'}
                    {saveStatus === 'idle' && 'Ayarları Güncelle'}
                  </button>
                </form>
              </div>

              {/* NETLIFY DEPLOYMENT GUIDE */}
              <div className="bg-[#0f0f12] rounded-2xl border border-blue-500/20 p-5 shadow-lg space-y-4 relative overflow-hidden">
                <div className="absolute top-0 right-0 w-20 h-20 bg-blue-500/5 rounded-full blur-xl pointer-events-none" />
                <h4 className="text-sm font-bold text-white flex items-center gap-2">
                  <span className="w-2 h-2 rounded-full bg-blue-500 animate-pulse" />
                  Netlify (Serverless) Kurulumu
                </h4>
                <p className="text-xs text-slate-400 leading-relaxed">
                  Netlify sunucusuz (Serverless) çalıştığı için ayarlarınızın kalıcı kalması ve botun kesintisiz çalışması için şu adımları yapmalısınız:
                </p>
                <div className="bg-black/40 p-3.5 rounded-xl border border-white/5 space-y-3">
                  <div>
                    <span className="text-[10px] uppercase font-mono tracking-wider text-blue-400 block mb-1">1. Çevre Değişkenleri (Env)</span>
                    <p className="text-[11px] text-slate-300">
                      Netlify panelinizde <strong>Site Settings &gt; Environment variables</strong> bölümüne gidin ve şu anahtarları ekleyin:
                    </p>
                    <ul className="list-disc list-inside mt-1.5 text-[10px] font-mono text-slate-400 space-y-1">
                      <li><span className="text-white">TELEGRAM_TOKEN</span> = bot_tokeniniz</li>
                      <li><span className="text-white">TELEGRAM_CHAT_ID</span> = chat_idiniz</li>
                      <li><span className="text-white">GEMINI_API_KEY</span> = gemini_keyiniz</li>
                    </ul>
                  </div>
                  <div>
                    <span className="text-[10px] uppercase font-mono tracking-wider text-blue-400 block mb-1">2. Webhook Aktivasyonu</span>
                    <p className="text-[11px] text-slate-300">
                      Değişkenleri ekleyip siteyi yeniden deploy ettikten sonra, yukarıdaki formu doldurup <strong>"Ayarları Güncelle"</strong> butonuna basın. Webhook otomatik olarak Netlify URL'nize tanımlanacaktır.
                    </p>
                  </div>
                </div>
              </div>

              {/* QUICK INFO PANEL */}
              <div className="bg-[#141418] rounded-2xl border border-white/5 p-5 shadow-lg space-y-4">
                <h4 className="text-sm font-bold text-white flex items-center gap-2">
                  <ListTodo className="w-4 h-4 text-blue-500" />
                  Önemli Bilgilendirmeler
                </h4>
                <ul className="space-y-3 text-xs text-slate-400 leading-relaxed list-disc list-inside">
                  <li>KGM sunucusu son 15 güne ait ihlalli geçişleri henüz sisteme yansıtmamış olabilir.</li>
                  <li>Hatalı güvenlik kodu denemelerinde sistem **3 kereye kadar otomatik olarak yeniden sorgulamayı** dener.</li>
                  <li>Okudum Anladım onayı ve tüm sayfa altındaki kurallar sorgulama öncesinde bot tarafından otomatik işaretlenir.</li>
                </ul>
              </div>

            </div>

          </div>
        </div>

        {/* Footer Status Bar */}
        <footer className="h-12 border-t border-white/5 bg-[#08080a] mt-12 flex items-center justify-between text-[10px] text-slate-500 uppercase tracking-widest px-4 sm:px-6 w-full">
          <div>Query ID: 9823-XJ-2023</div>
          <div className="flex space-x-6">
            <span>Hız: 1.2s</span>
            <span>Proxy: TR-RESIDENTIAL-04</span>
            <span>Status: OK (200)</span>
          </div>
        </footer>
      </div>
    </div>
  );
}
