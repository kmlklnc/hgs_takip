import axios from 'axios';
import { queryLicensePlate } from './scraper';
import { 
  getConfig, 
  saveConfig, 
  addLog, 
  addHistoryEntry, 
  updateHistoryEntry,
  addVehicle,
  removeVehicle
} from './config-store';

let pollingIntervalId: NodeJS.Timeout | null = null;
let lastUpdateId = 0;
let isPollingActive = false;
let currentPollingDelay = 1000;

// Format plate using Turkish plate regex or return sanitized alphanumeric string
function parsePlateNumber(text: string): string | null {
  // Replace Turkish characters to English equivalents for robustness
  const englishText = text.toUpperCase()
    .replace(/Ğ/g, 'G')
    .replace(/Ü/g, 'U')
    .replace(/Ş/g, 'S')
    .replace(/İ/g, 'I')
    .replace(/Ö/g, 'O')
    .replace(/Ç/g, 'C');

  // Regex to match a Turkish license plate pattern inside text (e.g. 34 ABC 123, 34ABC123, 34AB1234, etc.)
  // Province code: 01-81
  // Middle letters: A-Z (1 to 3 letters)
  // End numbers: 0-9 (2 to 4 digits)
  const plateRegex = /\b(0[1-9]|[1-7][0-9]|8[0-1])\s*[A-Z]{1,3}\s*[0-9]{2,4}\b/;
  const match = englishText.match(plateRegex);
  
  if (match) {
    return match[0].replace(/\s+/g, '');
  }

  // Fallback: If no regex match but the fully sanitized alphanumeric string itself looks like a potential plate
  const sanitized = englishText.replace(/[^A-Z0-9]/g, '');
  if (sanitized.length >= 5 && sanitized.length <= 9) {
    const province = parseInt(sanitized.substring(0, 2), 10);
    if (!isNaN(province) && province >= 1 && province <= 81) {
      return sanitized;
    }
  }
  return null;
}

// Send a message via Telegram Bot API with optional reply markup, falling back to plain text on Markdown syntax errors
export async function sendTelegramMessage(token: string, chatId: string, text: string, replyMarkup?: any): Promise<boolean> {
  if (!token || !chatId) return false;
  
  const url = `https://api.telegram.org/bot${token}/sendMessage`;
  const payload: any = {
    chat_id: chatId,
    text: text,
    parse_mode: 'Markdown',
  };
  if (replyMarkup) {
    payload.reply_markup = replyMarkup;
  }

  try {
    await axios.post(url, payload);
    return true;
  } catch (error: any) {
    console.error('Error sending Telegram message with Markdown:', error?.response?.data || error.message);
    
    // If it is a 400 Bad Request, it is highly likely a Markdown parsing error (unmatched entities like underscores/asterisks).
    // Try sending as plain text as a bulletproof fallback.
    if (error?.response?.status === 400) {
      try {
        addLog(`Markdown message failed. Retrying as plain text...`);
        const fallbackPayload = { ...payload };
        delete fallbackPayload.parse_mode;
        await axios.post(url, fallbackPayload);
        return true;
      } catch (fallbackError: any) {
        console.error('Error sending Telegram message as plain text:', fallbackError?.response?.data || fallbackError.message);
        addLog(`Telegram mesajı düz metin olarak da gönderilemedi: ${fallbackError.message}`);
        return false;
      }
    }
    
    addLog(`Telegram mesajı gönderilemedi: ${error.message}`);
    return false;
  }
}

// Setup or delete Telegram webhook
export async function setupTelegramWebhook(token: string, appUrl: string): Promise<boolean> {
  if (!token) return false;
  
  try {
    const url = `https://api.telegram.org/bot${token}/setWebhook`;
    
    if (appUrl) {
      const webhookUrl = `${appUrl}/api/telegram-webhook`;
      addLog(`Setting Telegram Webhook to: ${webhookUrl}`);
      const res = await axios.post(url, { url: webhookUrl });
      addLog(`Telegram Webhook set: ${JSON.stringify(res.data)}`);
      return true;
    } else {
      addLog('Deleting Telegram Webhook (falling back to polling)...');
      const res = await axios.post(url, { url: '' });
      addLog(`Telegram Webhook deleted: ${JSON.stringify(res.data)}`);
      return true;
    }
  } catch (error: any) {
    console.error('Error configuring webhook:', error?.response?.data || error.message);
    addLog(`Webhook ayarlanamadı: ${error.message}`);
    return false;
  }
}

// Helper to create a custom persistent Telegram reply keyboard with bulk search and other options
function getDefaultKeyboard() {
  return {
    keyboard: [
      [{ text: '🔍 Tüm Araçları Sorgula' }],
      [{ text: '🚗 Kayıtlı Araçlarım' }],
      [{ text: '➕ Toplu Araç Ekle' }, { text: '➖ Toplu Araç Sil' }],
      [{ text: 'ℹ️ Yardım / Nasıl Kullanılır?' }]
    ],
    resize_keyboard: true,
    one_time_keyboard: false
  };
}

// Process a single Telegram update message
export async function handleTelegramUpdate(update: any) {
  const message = update.message;
  if (!message || !message.text) return;

  const chatId = message.chat.id.toString();
  const rawText = message.text.trim();
  const token = getConfig().telegramToken;

  addLog(`Received message from Telegram ChatID ${chatId}: "${rawText}"`);

  // Map reply keyboard button text to their respective slash commands
  let text = rawText;
  if (rawText === '🔍 Tüm Araçları Sorgula') {
    text = '/hepsini_sorgula';
  } else if (rawText === '🚗 Kayıtlı Araçlarım') {
    text = '/araclar';
  } else if (rawText === '➕ Toplu Araç Ekle') {
    text = '/topluekle';
  } else if (rawText === '➖ Toplu Araç Sil') {
    text = '/toplusil';
  } else if (rawText === 'ℹ️ Yardım / Nasıl Kullanılır?') {
    text = '/help';
  }

  const kb = getDefaultKeyboard();

  // Handle command /start or /help
  if (text.startsWith('/start') || text.startsWith('/help')) {
    const welcomeText = `
🚗 *KGM İhlalli Geçiş Sorgulama Botu*

Bu bot, aracınızın Karayolları Genel Müdürlüğü (KGM) otoyol ve köprülerindeki ihlalli geçiş borçlarını otomatik sorgular.

🛠️ *Hızlı Komut Menüsü:*
• /start veya /help - Botu başlatır ve yardım menüsünü açar
• /araclar - Kayıtlı araçlarınızı listeler
• /aracekle plaka aciklama - Tek araç kaydeder
• /topluekle plaka1 aciklama1, plaka2 aciklama2 - Çoklu araç kaydeder
• /aracsil plaka - Kayıtlı bir aracı siler
• /toplusil plaka1, plaka2 - Çoklu kayıt siler
• /hepsini_sorgula - Kayıtlı tüm araçları sırayla sorgular

🔎 *Nasıl Sorgulanır?*
Herhangi bir plakayı doğrudan göndererek de anında sorgulama başlatabilirsiniz (Örn: *34XYZ34* veya *06 ABC 123*).

🤖 *Özellikler:*
- İhlalli geçişleri detaylı, şeffaf bir rapor halinde getirme.

_İşlem yapmak için aşağıdaki menü butonlarını kullanabilir veya doğrudan plaka gönderebilirsiniz._
    `;
    await sendTelegramMessage(token, chatId, welcomeText, kb);
    
    // Save the ChatID if it's not configured yet
    const currentConfig = getConfig();
    if (!currentConfig.telegramChatId) {
      saveConfig({ telegramChatId: chatId });
      addLog(`Saved ChatID ${chatId} automatically from /start command.`);
      await sendTelegramMessage(token, chatId, `✅ *Chat ID'niz sistemimize otomatik olarak kaydedildi:* *${chatId}*`, kb);
    }
    return;
  }

  // Handle command /araclar or /listele
  if (text.startsWith('/araclar') || text.startsWith('/listele')) {
    const currentConfig = getConfig();
    const vehicles = currentConfig.vehicles || [];
    if (vehicles.length === 0) {
      await sendTelegramMessage(token, chatId, '📭 *Kayıtlı herhangi bir aracınız bulunmuyor.*\n\nAraç eklemek için: /aracekle plaka aciklama veya /topluekle plaka1, plaka2 yazabilirsiniz.', kb);
    } else {
      let msg = '🚗 *Kayıtlı Araçlarınız:*\n\n';
      vehicles.forEach((v, index) => {
        msg += `${index + 1}. 📌 *${v.plate}* ${v.owner ? `(${v.owner})` : ''}\n`;
      });
      msg += '\nSorgulamak için plakayı direkt gönderebilir veya aşağıdaki *"🔍 Tüm Araçları Sorgula"* butonuna basarak hepsini birden sorgulayabilirsiniz.';
      await sendTelegramMessage(token, chatId, msg, kb);
    }
    return;
  }

  // Handle command /aracekle plaka aciklama
  if (text.startsWith('/aracekle')) {
    const parts = text.split(/\s+/);
    if (parts.length < 2) {
      await sendTelegramMessage(token, chatId, '⚠️ *Hatalı kullanım!* Doğru format:\n/aracekle plaka aciklama\n\nÖrnek:\n/aracekle 34XYZ34 Benim Arabam', kb);
      return;
    }
    const candidatePlate = parts[1];
    const plate = parsePlateNumber(candidatePlate);
    if (!plate) {
      await sendTelegramMessage(token, chatId, '⚠️ *Lütfen geçerli bir plaka formatı giriniz.* (Örn: *34XYZ34*)', kb);
      return;
    }
    const owner = parts.slice(2).join(' ') || '';
    addVehicle(plate, owner);
    await sendTelegramMessage(token, chatId, `✅ *Araç Başarıyla Kaydedildi!*\n\nPlaka: *${plate}*\nAçıklama: *${owner || 'Belirtilmedi'}*\n\nTüm araçlarınızı listelemek için /araclar yazabilirsiniz.`, kb);
    return;
  }

  // Handle command /topluekle plaka1 aciklama1, plaka2 aciklama2
  if (text.startsWith('/topluekle')) {
    const content = text.replace(/^\/topluekle/, '').trim();
    if (!content) {
      await sendTelegramMessage(token, chatId, `✍️ *Toplu Araç Ekleme*
      
Lütfen eklemek istediğiniz araçları şu formatta gönderin:
/topluekle plaka1 aciklama1, plaka2 aciklama2

*Örnek (Virgülle ayrılmış):*
/topluekle 34XYZ34 Benim Arabam, 06ABC123 Şirket, 35DEF56

*Örnek (Alt alta satırlar halinde):*
/topluekle
*34XYZ34 Benim Arabam*
*06ABC123 Şirket Aracı*
*35DEF56*

_Kopyalayıp düzenleyerek hızlıca gönderebilirsiniz._`, kb);
      return;
    }

    const items = content.split(/[\n,]+/);
    const addedVehicles: string[] = [];
    const invalidVehicles: string[] = [];
    
    for (const item of items) {
      const trimmedItem = item.trim();
      if (!trimmedItem) continue;
      
      const parts = trimmedItem.split(/\s+/);
      const rawPlate = parts[0];
      const plate = parsePlateNumber(rawPlate);
      if (plate) {
        const owner = parts.slice(1).join(' ') || '';
        addVehicle(plate, owner);
        addedVehicles.push(`• *${plate}* ${owner ? `(${owner})` : ''}`);
      } else {
        invalidVehicles.push(`• *${trimmedItem}* (Geçersiz Plaka)`);
      }
    }
    
    let responseMsg = '';
    if (addedVehicles.length > 0) {
      responseMsg += `✅ *Başarıyla Eklenen Araçlar (${addedVehicles.length}):*\n${addedVehicles.join('\n')}\n\n`;
    }
    if (invalidVehicles.length > 0) {
      responseMsg += `⚠️ *Eklenemeyenler (Format Hatası - Atlandı):*\n${invalidVehicles.join('\n')}\n\n`;
    }
    if (addedVehicles.length === 0) {
      responseMsg += `❌ *Hiçbir araç eklenemedi.* Lütfen plaka formatlarını kontrol edip tekrar deneyin.`;
    } else {
      responseMsg += `Tüm araçlarınızı listelemek için /araclar yazabilirsiniz.`;
    }
    await sendTelegramMessage(token, chatId, responseMsg, kb);
    return;
  }

  // Handle command /aracsil <plaka_veya_id>
  if (text.startsWith('/aracsil')) {
    const parts = text.split(/\s+/);
    if (parts.length < 2) {
      await sendTelegramMessage(token, chatId, '⚠️ *Hatalı kullanım!* Doğru format:\n/aracsil plaka_veya_id\n\nÖrnek:\n/aracsil 34XYZ34', kb);
      return;
    }
    const idOrPlate = parts[1];
    const success = removeVehicle(idOrPlate);
    if (success) {
      await sendTelegramMessage(token, chatId, `✅ *Aracın kaydı başarıyla silindi:* *${idOrPlate.toUpperCase()}*`, kb);
    } else {
      await sendTelegramMessage(token, chatId, `❌ *Hata:* Kayıtlı araçlar arasında *${idOrPlate.toUpperCase()}* bulunamadı. Listeyi /araclar ile kontrol edebilirsiniz.`, kb);
    }
    return;
  }

  // Handle command /toplusil <plakalar...>
  if (text.startsWith('/toplusil')) {
    const content = text.replace(/^\/toplusil/, '').trim();
    if (!content) {
      const currentConfig = getConfig();
      const vehicles = currentConfig.vehicles || [];
      if (vehicles.length === 0) {
        await sendTelegramMessage(token, chatId, '📭 *Kayıtlı herhangi bir aracınız bulunmuyor.*', kb);
        return;
      }
      let msg = `✍️ *Toplu Araç Silme*
      
Lütfen silmek istediğiniz plakaları şu formatta gönderin:
/toplusil plaka1, plaka2

*Kayıtlı Plakalarınız:*
`;
      vehicles.forEach((v) => {
        msg += `*${v.plate}* ${v.owner ? `(${v.owner})` : ''}\n`;
      });
      msg += `\n*Örnek:* /toplusil ${vehicles[0].plate}${vehicles[1] ? `, ${vehicles[1].plate}` : ''}`;
      await sendTelegramMessage(token, chatId, msg, kb);
      return;
    }

    const items = content.split(/[\n,]+/);
    const removedVehicles: string[] = [];
    const notFoundVehicles: string[] = [];
    
    for (const item of items) {
      const trimmed = item.trim().toUpperCase().replace(/\s+/g, '');
      if (!trimmed) continue;
      
      const plate = parsePlateNumber(trimmed) || trimmed;
      const success = removeVehicle(plate);
      if (success) {
        removedVehicles.push(`• *${plate}*`);
      } else {
        notFoundVehicles.push(`• *${trimmed}*`);
      }
    }
    
    let responseMsg = '';
    if (removedVehicles.length > 0) {
      responseMsg += `✅ *Başarıyla Silinen Araçlar (${removedVehicles.length}):*\n${removedVehicles.join('\n')}\n\n`;
    }
    if (notFoundVehicles.length > 0) {
      responseMsg += `❌ *Bulunamayan / Silinemeyenler (${notFoundVehicles.length}):*\n${notFoundVehicles.join('\n')}\n_Not: Plakanın sistemde kayıtlı olduğundan emin olun._\n\n`;
    }
    responseMsg += `Güncel listeyi görmek için /araclar yazabilirsiniz.`;
    await sendTelegramMessage(token, chatId, responseMsg, kb);
    return;
  }

  // Handle command /hepsini_sorgula or /sorgula_hepsi
  if (text.startsWith('/hepsini_sorgula') || text.startsWith('/sorgula_hepsi') || text.startsWith('/hepsi')) {
    const currentConfig = getConfig();
    const vehicles = currentConfig.vehicles || [];
    if (vehicles.length === 0) {
      await sendTelegramMessage(token, chatId, '📭 *Sorgulanacak kayıtlı araç bulunmuyor.* Lütfen önce araç ekleyin: /aracekle plaka', kb);
      return;
    }
    
    await sendTelegramMessage(token, chatId, `🔄 *Kayıtlı ${vehicles.length} araç için toplu sorgulama başlatıldı.* Sırayla sorgulama yapılıyor, lütfen bekleyin... ⏳`, kb);
    
    for (const v of vehicles) {
      const plate = v.plate;
      await sendTelegramMessage(token, chatId, `🔍 *${plate}* ${v.owner ? `(${v.owner})` : ''} için sorgulanıyor... ⏳`, kb);
      
      const historyId = addHistoryEntry(plate, 'running');
      let attempts = 0;
      const maxAttempts = 3;
      let success = false;
      let reportText = '';
      let lastError = '';

      while (attempts < maxAttempts && !success) {
        attempts++;
        const scrapeResult = await queryLicensePlate(plate);
        if (scrapeResult.success && scrapeResult.report) {
          success = true;
          reportText = scrapeResult.report;
        } else {
          lastError = scrapeResult.error || 'Bilinmeyen bir hata oluştu.';
        }
      }

      if (success) {
        updateHistoryEntry(historyId, { status: 'success', result: reportText });
        await sendTelegramMessage(token, chatId, `📊 *Sorgu Sonucu: ${plate}* ${v.owner ? `(${v.owner})` : ''}\n\n${reportText}`, kb);
      } else {
        updateHistoryEntry(historyId, { status: 'failed', error: lastError });
        await sendTelegramMessage(token, chatId, `❌ *Sorgu Başarısız: ${plate}* ${v.owner ? `(${v.owner})` : ''}\nHata: _${lastError}_`, kb);
      }
    }
    
    await sendTelegramMessage(token, chatId, '✅ *Toplu sorgulama işlemi tamamlandı.*', kb);
    return;
  }

  // Parse if it's a license plate
  const plate = parsePlateNumber(text);
  if (!plate) {
    await sendTelegramMessage(token, chatId, '⚠️ *Lütfen geçerli bir plaka formatı giriniz.* (Örn: *34XYZ34* veya *06ABC123*)', kb);
    return;
  }

  // Save the chat id to config if missing
  const config = getConfig();
  if (!config.telegramChatId) {
    saveConfig({ telegramChatId: chatId });
  }

  // Run the query with up to 3 automatic retries
  const historyId = addHistoryEntry(plate, 'running');
  await sendTelegramMessage(token, chatId, `🔍 *${plate}* plakası için KGM sorgulama işlemi başlatıldı. 

🤖 Yapay zeka güvenlik kodunu (Captcha) çözüyor ve sorgu yapılıyor. Lütfen bekleyin... ⏳`, kb);

  let attempts = 0;
  const maxAttempts = 3;
  let success = false;
  let reportText = '';
  let lastError = '';

  while (attempts < maxAttempts && !success) {
    attempts++;
    addLog(`Query attempt ${attempts}/${maxAttempts} for plate: ${plate}`);
    
    if (attempts > 1) {
      await sendTelegramMessage(token, chatId, `🔄 Güvenlik kodu çözümü başarısız oldu veya sunucu yanıt vermedi. Yeniden deneniyor... (Deneme ${attempts}/${maxAttempts}) ⏳`, kb);
    }

    const scrapeResult = await queryLicensePlate(plate);
    
    if (scrapeResult.success && scrapeResult.report) {
      success = true;
      reportText = scrapeResult.report;
    } else {
      lastError = scrapeResult.error || 'Bilinmeyen bir hata oluştu.';
    }
  }

  if (success) {
    updateHistoryEntry(historyId, { status: 'success', result: reportText });
    await sendTelegramMessage(token, chatId, reportText, kb);
    addLog(`Query completed successfully for plate ${plate} and sent to Telegram.`);
  } else {
    updateHistoryEntry(historyId, { status: 'failed', error: lastError });
    const failedText = `❌ *Sorgulama Başarısız Oldu* (${maxAttempts} deneme sonrası)
    
Plaka: *${plate}*
Hata: _${lastError}_

Lütfen daha sonra tekrar deneyiniz veya bot panelinden detayları kontrol ediniz.`;
    await sendTelegramMessage(token, chatId, failedText, kb);
    addLog(`Query failed for plate ${plate} after ${maxAttempts} attempts. Error: ${lastError}`);
  }
}

// Start Long Polling if webhook is not used
export function startTelegramPolling(token: string) {
  if (!token) return;
  if (isPollingActive) return;
  
  isPollingActive = true;
  currentPollingDelay = 1000; // Reset delay to default on startup
  addLog('Starting Telegram Bot Polling...');
  
  const poll = async () => {
    if (!isPollingActive) return;
    
    try {
      const url = `https://api.telegram.org/bot${token}/getUpdates`;
      const res = await axios.get(url, {
        params: {
          offset: lastUpdateId + 1,
          timeout: 10, // Wait up to 10 seconds for new updates
        },
        timeout: 12000,
      });

      const updates = res.data.result || [];
      for (const update of updates) {
        lastUpdateId = update.update_id;
        try {
          await handleTelegramUpdate(update);
        } catch (err) {
          console.error('Error handling Telegram update:', err);
        }
      }
      
      // Reset delay on a fully successful response
      currentPollingDelay = 1000;
    } catch (error: any) {
      const isTimeout = error.code === 'ECONNABORTED' || error.message?.includes('timeout');
      const isConflict = error.response?.status === 409;

      if (isConflict) {
        const description = error.response?.data?.description || 'Conflict (409)';
        // Exponential backoff for 409 Conflict: start from 5s up to 60s
        currentPollingDelay = Math.min(currentPollingDelay * 2, 60000);
        if (currentPollingDelay < 5000) {
          currentPollingDelay = 5000;
        }
        console.warn(`Telegram Polling Conflict (409): ${description}. Retrying in ${currentPollingDelay / 1000}s...`);
        addLog(`Telegram Polling Çakışması (409): ${description}. ${currentPollingDelay / 1000} saniye sonra tekrar denenecek.`);
      } else if (!isTimeout) {
        console.error('Error polling Telegram updates:', error.message);
        addLog(`Telegram Polling hatası: ${error.message}`);
        // Small backoff for generic errors to avoid tight error loops
        currentPollingDelay = Math.min(currentPollingDelay * 1.5, 30000);
        if (currentPollingDelay < 3000) {
          currentPollingDelay = 3000;
        }
      } else {
        // Successful network polling timeout (no updates), keep short delay
        currentPollingDelay = 1000;
      }
    }
    
    // Set next poll
    if (isPollingActive) {
      pollingIntervalId = setTimeout(poll, currentPollingDelay);
    }
  };

  poll();
}

// Stop Long Polling
export function stopTelegramPolling() {
  isPollingActive = false;
  if (pollingIntervalId) {
    clearTimeout(pollingIntervalId);
    pollingIntervalId = null;
  }
  addLog('Telegram Bot Polling stopped.');
}

// Set Bot Command Menu in Telegram
export async function setTelegramBotCommands(token: string): Promise<boolean> {
  if (!token) return false;
  try {
    const url = `https://api.telegram.org/bot${token}/setMyCommands`;
    const payload = {
      commands: [
        { command: 'start', description: 'Botu başlatır ve yardım menüsünü açar' },
        { command: 'araclar', description: 'Kayıtlı araçlarınızı listeler' },
        { command: 'aracekle', description: 'Tek araç ekler: /aracekle <plaka> [açıklama]' },
        { command: 'topluekle', description: 'Çoklu araç ekler: /topluekle <plaka1>, <plaka2>' },
        { command: 'aracsil', description: 'Tek araç siler: /aracsil <plaka_veya_id>' },
        { command: 'toplusil', description: 'Çoklu araç siler: /toplusil <plaka1>, <plaka2>' },
        { command: 'hepsini_sorgula', description: 'Kayıtlı tüm araçları sırayla sorgular' },
        { command: 'help', description: 'Kullanım yardımını görüntüler' }
      ]
    };
    await axios.post(url, payload);
    addLog('Telegram Bot Command Menu set successfully.');
    return true;
  } catch (error: any) {
    console.error('Error setting Telegram bot commands:', error?.response?.data || error.message);
    addLog(`Telegram Bot komutları güncellenemedi: ${error.message}`);
    return false;
  }
}

// Initialize bot based on active configuration
export async function initTelegramBot(incomingAppUrl?: string) {
  const config = getConfig();
  const token = config.telegramToken;
  const appUrl = incomingAppUrl || process.env.APP_URL || process.env.URL || '';

  // Stop any active polling first
  stopTelegramPolling();

  if (!token) {
    addLog('No Telegram Bot Token configured. Bot is inactive.');
    return;
  }

  addLog(`Initializing Telegram Bot with Token: ${token.substring(0, 6)}...`);

  // Set the command menu dynamically
  await setTelegramBotCommands(token);

  // Detect if running in an AI Studio development preview/sandbox environment where external webhooks are blocked
  const isDevPreview = appUrl.includes('ais-dev-') || appUrl.includes('ais-pre-') || appUrl.includes('localhost') || appUrl.includes('127.0.0.1');

  // Serverless environments like Netlify MUST use webhooks!
  const IS_SERVERLESS = !!process.env.NETLIFY || !!process.env.LAMBDA_TASK_ROOT;

  if (appUrl && !isDevPreview) {
    // Configure Webhook
    const webhookSuccess = await setupTelegramWebhook(token, appUrl);
    if (webhookSuccess) {
      saveConfig({ botActive: true });
      addLog('Telegram Bot initialized in WEBHOOK mode.');
      return;
    }
  }

  if (IS_SERVERLESS) {
    addLog('Warning: Running on serverless (Netlify) but no valid APP_URL could be determined for Webhook. Polling is disabled in serverless mode.');
    return;
  }
  
  // If no APP_URL, or webhook setup failed, or we are in a dev preview environment, fall back to POLLING.
  // We MUST clear the webhook first, otherwise Telegram API disables getUpdates polling!
  addLog('Entering POLLING mode (clearing existing webhooks first)...');
  await setupTelegramWebhook(token, ''); // Deletes webhook on Telegram's servers
  startTelegramPolling(token);
  saveConfig({ botActive: true });
  addLog('Telegram Bot initialized in POLLING mode.');
}
