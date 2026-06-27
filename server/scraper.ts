import axios from 'axios';
import * as cheerio from 'cheerio';
import { GoogleGenAI } from '@google/genai';
import { addLog } from './config-store';

// Initialize Gemini API
const ai = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  httpOptions: {
    headers: {
      'User-Agent': 'aistudio-build',
    },
  },
});

const KGM_URL = 'https://webihlaltakip.kgm.gov.tr/WebIhlalSorgulama/Sayfalar/Sorgulama.aspx?lang=tr';

export interface ScrapeResult {
  success: boolean;
  rawHtml?: string;
  report?: string;
  error?: string;
}

export async function queryLicensePlate(plate: string): Promise<ScrapeResult> {
  const cleanPlate = plate.toUpperCase().replace(/\s/g, '');
  addLog(`Starting query for license plate: ${cleanPlate}`);

  try {
    // 1. Initial GET request to retrieve cookies, ViewState, and Captcha
    addLog('Fetching KGM main page...');
    const session = axios.create({
      timeout: 15000,
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8',
        'Accept-Language': 'tr-TR,tr;q=0.9,en-US;q=0.8,en;q=0.7',
      },
    });

    const getRes = await session.get(KGM_URL);
    const html = getRes.data;
    const cookies = getRes.headers['set-cookie'] || [];
    const cookieHeader = cookies.map(c => c.split(';')[0]).join('; ');
    
    addLog(`Fetched KGM page successfully. Received cookies: ${cookieHeader ? 'Yes' : 'No'}`);

    const $ = cheerio.load(html);

    // Diagnostic logging for form controls and validators
    addLog('--- KGM Page Diagnostic Information ---');
    $('input').each((i, el) => {
      const inputId = $(el).attr('id') || '';
      const inputName = $(el).attr('name') || '';
      const inputType = $(el).attr('type') || '';
      const inputValue = $(el).attr('value') || '';
      addLog(`Input: i=${i}, id="${inputId}", name="${inputName}", type="${inputType}", value="${inputValue.substring(0, 50)}"`);
    });

    // Log validators
    $('[id*="Validator"], [class*="Validator"], span').each((i, el) => {
      const text = $(el).text().trim();
      const id = $(el).attr('id') || '';
      if (text || id.toLowerCase().includes('validator') || id.toLowerCase().includes('hata')) {
        addLog(`Potential Validator/Label: id="${id}", text="${text}"`);
      }
    });
    addLog('----------------------------------------');

    // Extract ASP.NET hidden fields
    const viewState = $('input[name="__VIEWSTATE"]').val() as string || '';
    const viewStateGenerator = $('input[name="__VIEWSTATEGENERATOR"]').val() as string || '';
    const eventValidation = $('input[name="__EVENTVALIDATION"]').val() as string || '';
    const viewStateEncrypted = $('input[name="__VIEWSTATEENCRYPTED"]').val() as string || '';

    addLog('Extracted ASP.NET viewstate variables.');

    // 2. Extract input field names and captcha image src
    // Using smart selectors that match the actual KGM page inputs ("txtPlk", "txtimgcode", "chkGuvenlikUyari", "btnSorgula")
    const plakaField = $('input[id="txtPlk"], input[name="txtPlk"], input[id*="Plk"], input[id*="txtPlaka"], input[name*="plaka"]').attr('name') || 'txtPlk';
    const captchaField = $('textarea[id="txtimgcode"], textarea[name="txtimgcode"], [id*="imgcode"], [name*="imgcode"]').attr('name') || 'txtimgcode';
    const checkboxField = $('input[type="checkbox"][id="chkGuvenlikUyari"], input[type="checkbox"][name="chkGuvenlikUyari"], input[type="checkbox"][id*="Uyari"], input[type="checkbox"]').first().attr('name') || 'chkGuvenlikUyari';
    const btnField = $('input[type="submit"][id="btnSorgula"], input[type="submit"][name="btnSorgula"], input[type="submit"][id*="Sorgula"], input[type="submit"]').first().attr('name') || 'btnSorgula';
    
    // Find captcha image URL
    const captchaImgSrc = $('img[id*="Captcha"], img[src*="Captcha"], img[id*="captcha"]').first().attr('src') || '';

    if (!captchaImgSrc) {
      throw new Error('Captcha image element not found in the HTML page.');
    }

    addLog(`Detected form fields: Plaka field=${plakaField}, Captcha field=${captchaField}, Checkbox field=${checkboxField}`);
    addLog(`Found captcha image src: ${captchaImgSrc}`);

    // Resolve captcha image URL
    let captchaUrl = captchaImgSrc;
    if (!captchaUrl.startsWith('http')) {
      // Resolve relative path
      const baseUrl = KGM_URL.substring(0, KGM_URL.lastIndexOf('/') + 1);
      captchaUrl = baseUrl + (captchaUrl.startsWith('/') ? captchaUrl.substring(1) : captchaUrl);
    }

    // 3. Fetch Captcha Image using same cookies
    addLog(`Downloading captcha image from: ${captchaUrl}...`);
    const imageRes = await session.get(captchaUrl, {
      responseType: 'arraybuffer',
      headers: {
        'Cookie': cookieHeader,
        'Referer': KGM_URL,
      }
    });

    const imageBuffer = Buffer.from(imageRes.data);
    const base64Image = imageBuffer.toString('base64');
    addLog('Downloaded captcha image and converted to base64.');

    // 4. Use Gemini with fallback solving
    addLog('Sending captcha image to Gemini for solving...');
    
    const captchaPrompt = `
Bu görsel, Karayolları Genel Müdürlüğü (KGM) araç ihlal sorgulama sayfasının güvenlik kodudur (Captcha).
Görselde iki farklı kısım bulunmaktadır:
1. Sol tarafta bir matematiksel işlem (örneğin "12+3", "9-2", "4+5" vb.) yer alır.
2. Sağ tarafta ise 5 haneli rastgele bir sayı (örneğin "85835", "12345" vb.) yer alır.

Senden istenen:
- Sol taraftaki matematiksel işlemin sonucunu hesapla (örneğin 12+3 = 15, veya 5-2 = 3).
- Sağ taraftaki 5 haneli sayıyı oku (örneğin 85835).
- Bu iki değeri aralarında tam olarak bir adet boşluk bırakarak tek bir satırda yaz (örneğin: "15 85835" veya "3 12345").

Lütfen cevap olarak SADECE bu sonucu yaz (örn: "15 85835"). Başka hiçbir şey yazma, açıklama ekleme, markdown formatı kullanma.
    `;

    const geminiRes = await generateContentWithFallback({
      contents: [
        {
          inlineData: {
            data: base64Image,
            mimeType: 'image/png'
          }
        },
        captchaPrompt
      ]
    });

    const rawSolvedCaptcha = geminiRes.text?.trim() || '';
    addLog(`Gemini captcha solver raw result: "${rawSolvedCaptcha}"`);

    // Clean up the captcha answer by preserving only digits and spaces, and merging multiple spaces
    let solvedCaptcha = rawSolvedCaptcha.replace(/[^0-9 ]/g, '').replace(/\s+/g, ' ').trim();
    addLog(`Cleaned captcha solver result to submit: "${solvedCaptcha}"`);

    // 5. Submit POST form to perform the query
    addLog(`Submitting plate query to KGM server...`);
    const postData = new URLSearchParams();
    postData.append('__VIEWSTATE', viewState);
    postData.append('__VIEWSTATEGENERATOR', viewStateGenerator);
    postData.append('__EVENTVALIDATION', eventValidation);
    if (viewStateEncrypted) {
      postData.append('__VIEWSTATEENCRYPTED', viewStateEncrypted);
    }
    
    postData.append(plakaField, cleanPlate);
    postData.append(captchaField, solvedCaptcha);
    postData.append(checkboxField, 'on'); // Check "OKUDUM ANLADIM"
    postData.append('txtGuvenlikCheck', 'Okay'); // Ensure the hidden check value is passed as "Okay" just like the JS would
    postData.append(btnField, 'Sorgula'); // Trigger search click

    const postRes = await session.post(KGM_URL, postData.toString(), {
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'Cookie': cookieHeader,
        'Referer': KGM_URL,
        'Origin': 'https://webihlaltakip.kgm.gov.tr',
      }
    });

    const resultHtml = postRes.data;
    addLog('Received response from KGM server.');

    // 6. Check if there is an ASP.NET alert or error message (e.g. wrong captcha)
    const result$ = cheerio.load(resultHtml);
    
    // ASP.NET validation messages or error labels often render in spans with IDs
    const validationSummary = result$('.ValidationSummary, [id*="ValidationSummary"], [id*="lblHata"]').text().trim();
    if (validationSummary) {
      addLog(`KGM Server returned an error: "${validationSummary}"`);
      if (validationSummary.toLowerCase().includes('güvenlik') || validationSummary.toLowerCase().includes('kod')) {
        return {
          success: false,
          rawHtml: resultHtml,
          error: `KGM Sunucusu hata döndürdü (Muhtemelen Captcha çözümü hatalı): ${validationSummary}`
        };
      }
      return {
        success: false,
        rawHtml: resultHtml,
        error: `KGM Hatası: ${validationSummary}`
      };
    }

    // Clean HTML content for Gemini parsing
    const cleanedContent = cleanHtmlForGemini(resultHtml);
    
    // 7. Use Gemini 3.5 Flash to parse the result page and formulate a human-readable Turkish report
    addLog('Parsing query results page using Gemini...');
    const parsePrompt = `
Aşağıda, Karayolları Genel Müdürlüğü (KGM) ihlalli geçiş sorgulama sayfasının sorgu sonrasındaki metin içeriği ve tablo yapıları yer almaktadır.
Sorgulanan Plaka: ${cleanPlate}

Senden istenen:
1. Bu sayfada sorgulanan plaka için herhangi bir "İhlalli Geçiş" veya "Ceza/Borç" kaydı bulunup bulunmadığını kontrol et.
2. Eğer ihlal kaydı YOKSA, bunu çok net ve sevecen bir dille belirt (Örn: "Sorgulanan ${cleanPlate} plakalı araç için herhangi bir ihlalli geçiş kaydı bulunmamaktadır. Keyifli sürüşler dileriz!").
3. Eğer ihlal kayıtları VARSA, bunları çok detaylı ve temiz bir tablo veya markdown formatında listele. Her bir ihlal kaydı için şu bilgileri dahil et:
   - Tarih ve Saat
   - Otoyol/Köprü/Giriş-Çıkış İstasyonları
   - İhlal Tutarı (TL)
   - Ceza Tutarı (TL)
   - Toplam Tutar (TL)
   - Ödeme Durumu/Açıklama (varsa)
4. En sonda toplam ödenecek ceza tutarını kalın harflerle belirt.
5. Raporu tamamen TÜRKÇE, profesyonel, anlaşılır ve okunaklı bir şekilde hazırla. Telegram mesajı olarak gönderileceği için başlıklar ve kalın fontları (örneğin *kalın*, _italik_) Telegram uyumlu şekilde biçimlendir.

Sayfa Verisi:
${cleanedContent}
    `;

    const reportRes = await generateContentWithFallback({
      contents: parsePrompt
    });

    const report = reportRes.text || '';
    addLog('Formulated detailed report successfully.');

    return {
      success: true,
      rawHtml: resultHtml,
      report: report
    };

  } catch (error: any) {
    console.error('Error during plate query:', error);
    addLog(`Error during plate query: ${error.message}`);
    return {
      success: false,
      error: `Sorgulama işlemi başarısız oldu: ${error.message}`
    };
  }
}

async function generateContentWithFallback(params: {
  contents: any;
  config?: any;
}): Promise<any> {
  const modelsToTry = ['gemini-3.5-flash', 'gemini-flash-latest', 'gemini-3.1-flash-lite'];
  let lastError: any = null;

  for (const model of modelsToTry) {
    try {
      addLog(`Calling Gemini API using model: ${model}...`);
      const response = await ai.models.generateContent({
        model,
        contents: params.contents,
        config: params.config,
      });
      return response;
    } catch (error: any) {
      lastError = error;
      const errorMsg = error?.message || error?.toString() || '';
      const errorCode = error?.status || error?.code || '';
      addLog(`Gemini API error with model ${model}: [${errorCode}] ${errorMsg}`);
      
      // If it is an authentication/key issue, fail fast
      if (errorMsg.includes('API key') || errorMsg.includes('not found') || errorMsg.includes('invalid') || errorMsg.includes('Invalid API key')) {
        throw error;
      }
      addLog(`Model ${model} failed. Attempting next fallback model...`);
    }
  }
  
  throw lastError;
}

function cleanHtmlForGemini(html: string): string {
  const $ = cheerio.load(html);
  
  // Remove script, style and header/footer elements that do not contain query data
  $('script, style, head, header, footer, iframe, noscript, link, meta').remove();
  
  // Extract visible body texts
  const bodyText = $('body').text().replace(/\s+/g, ' ').trim();
  
  // Extract all table data because the violation listings are strictly in tables
  const tables: string[] = [];
  $('table').each((i, tableEl) => {
    const tableText = $(tableEl).text().replace(/\s+/g, ' ').trim();
    if (tableText.length > 20) {
      tables.push(`[Table ${i+1}]: ` + tableText);
    }
  });

  return `
--- SORGULAMA SAYFASI ÖZETİ ---
Genel Sayfa Metni:
${bodyText.substring(0, 2000)} // Limit to protect tokens

Bulunan Tablo İçerikleri:
${tables.join('\n\n')}
  `;
}
