import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn, execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const OUT_DIR = path.join(ROOT, 'assets', 'pdf');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.pdf': 'application/pdf',
};

function findBrowserExecutable() {
  if (process.env.CHROME_PATH && fs.existsSync(process.env.CHROME_PATH)) {
    return process.env.CHROME_PATH;
  }

  const candidates = [
    'google-chrome',
    'chromium',
    'chromium-browser',
    '/snap/bin/chromium',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ];

  for (const candidate of candidates) {
    if (candidate.startsWith('/')) {
      if (fs.existsSync(candidate)) return candidate;
      continue;
    }
    try {
      const resolved = execSync(`command -v ${candidate}`, { encoding: 'utf8' }).trim();
      if (resolved) return resolved;
    } catch {
      // ignore missing binary
    }
  }

  throw new Error('لم يتم العثور على Chromium أو Google Chrome لتوليد ملفات PDF.');
}

function startStaticServer(rootDir) {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
      let relPath = decodeURIComponent(reqUrl.pathname);
      if (relPath === '/') relPath = '/index.html';

      const filePath = path.resolve(rootDir, '.' + relPath);
      if (!filePath.startsWith(rootDir + path.sep) && filePath !== rootDir) {
        res.writeHead(403);
        res.end('Forbidden');
        return;
      }

      fs.readFile(filePath, (err, data) => {
        if (err) {
          res.writeHead(404);
          res.end('Not Found');
          return;
        }
        const ext = path.extname(filePath).toLowerCase();
        res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
        res.end(data);
      });
    });

    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      resolve({ server, url: `http://127.0.0.1:${address.port}` });
    });
  });
}

function launchBrowser(executablePath) {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cv-pdf-chrome-'));
  const args = [
    '--headless=new',
    '--disable-gpu',
    '--no-sandbox',
    '--disable-dev-shm-usage',
    '--disable-extensions',
    '--disable-background-networking',
    '--disable-sync',
    '--disable-translate',
    '--mute-audio',
    '--no-first-run',
    '--remote-debugging-port=0',
    `--user-data-dir=${userDataDir}`,
    'about:blank',
  ];

  const proc = spawn(executablePath, args, {
    stdio: ['ignore', 'ignore', 'pipe'],
  });

  const wsUrlPromise = new Promise((resolve, reject) => {
    let buffer = '';
    const timer = setTimeout(() => {
      reject(new Error(`انتهت مهلة تشغيل المتصفح. آخر مخرجات:\n${buffer}`));
    }, 30000);

    proc.stderr.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      const match = buffer.match(/DevTools listening on (ws:\/\/[^\s]+)/);
      if (match) {
        clearTimeout(timer);
        resolve(match[1]);
      }
    });

    proc.on('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`توقف المتصفح بشكل مفاجئ (code=${code}).\n${buffer}`));
    });

    proc.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });

  const cleanup = () => {
    try {
      proc.kill('SIGTERM');
    } catch {
      // ignore
    }
    try {
      fs.rmSync(userDataDir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  };

  return { proc, wsUrlPromise, cleanup };
}

async function getPageWebSocketUrl(browserWsUrl) {
  const parsed = new URL(browserWsUrl);
  const baseHttp = `http://${parsed.hostname}:${parsed.port}`;
  const res = await fetch(`${baseHttp}/json/list`);
  if (!res.ok) throw new Error(`فشل جلب قائمة الصفحات من CDP: ${res.status}`);
  const targets = await res.json();
  const pageTarget = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
  if (pageTarget) return pageTarget.webSocketDebuggerUrl;

  const newRes = await fetch(`${baseHttp}/json/new?about:blank`, { method: 'PUT' });
  if (!newRes.ok) throw new Error(`فشل إنشاء صفحة جديدة عبر CDP: ${newRes.status}`);
  const newTarget = await newRes.json();
  return newTarget.webSocketDebuggerUrl;
}

class CDPClient {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Map();
  }

  async connect() {
    if (this.ws.readyState === WebSocket.OPEN) return;
    await new Promise((resolve, reject) => {
      this.ws.addEventListener('open', resolve, { once: true });
      this.ws.addEventListener('error', reject, { once: true });
    });

    this.ws.addEventListener('message', (event) => {
      const msg = JSON.parse(typeof event.data === 'string' ? event.data : event.data.toString());
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) {
          reject(new Error(`CDP Error (${msg.error.code}): ${msg.error.message}`));
        } else {
          resolve(msg.result);
        }
      } else if (msg.method && this.listeners.has(msg.method)) {
        for (const handler of this.listeners.get(msg.method)) {
          handler(msg.params);
        }
      }
    });
  }

  send(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  waitForEvent(method, timeoutMs = 20000) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        off();
        reject(new Error(`انتهت مهلة انتظار الحدث: ${method}`));
      }, timeoutMs);

      const handler = (params) => {
        clearTimeout(timer);
        off();
        resolve(params);
      };

      const off = () => {
        const set = this.listeners.get(method);
        if (set) set.delete(handler);
      };

      if (!this.listeners.has(method)) this.listeners.set(method, new Set());
      this.listeners.get(method).add(handler);
    });
  }

  close() {
    try {
      this.ws.close();
    } catch {
      // ignore
    }
  }
}

function countPdfPages(buffer) {
  const text = buffer.toString('latin1');
  const matches = text.match(/\/Type\s*\/Page\b(?!s)/g);
  return matches ? matches.length : 0;
}

async function waitForPageReady(client) {
  await client.send('Runtime.evaluate', {
    awaitPromise: true,
    expression: `(async () => {
      try {
        await Promise.race([
          document.fonts.ready,
          new Promise(r => setTimeout(r, 6000))
        ]);
      } catch {}
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
      return true;
    })()`,
  });
}

async function exportDesignedPdf(client, pageUrl, outPath) {
  const viewportWidth = 960;
  await client.send('Emulation.setDeviceMetricsOverride', {
    width: viewportWidth,
    height: 1200,
    deviceScaleFactor: 1,
    mobile: false,
  });

  const loadPromise = client.waitForEvent('Page.loadEventFired', 25000);
  await client.send('Page.navigate', { url: pageUrl });
  await loadPromise;
  await waitForPageReady(client);

  // حقن تنسيقات خاصة للحفاظ على التصميم الرسمي كاملاً داخل صفحة PDF واحدة متصلة
  const prepResult = await client.send('Runtime.evaluate', {
    awaitPromise: true,
    returnByValue: true,
    expression: `(async () => {
      document.body.classList.remove('plain-ats-mode');
      document.documentElement.classList.remove('anim-ready');

      const style = document.createElement('style');
      style.id = 'pdf-designed-override';
      style.textContent = \`
        @media print, screen {
          @page {
            margin: 0 !important;
          }
          html, body {
            background: #F6F1EA !important;
            background-color: #F6F1EA !important;
            margin: 0 !important;
            width: ${viewportWidth}px !important;
            max-width: ${viewportWidth}px !important;
            overflow: visible !important;
            -webkit-print-color-adjust: exact !important;
            print-color-adjust: exact !important;
          }
          body {
            padding: 32px 24px 40px !important;
          }
          .no-print,
          .toolbar,
          .scroll-progress {
            display: none !important;
          }
          .cv-container {
            max-width: 880px !important;
            margin: 0 auto !important;
            gap: 16px !important;
          }
          .card {
            background: #FFFDF9 !important;
            border: 1px solid #E2D5C3 !important;
            box-shadow: 0 4px 20px rgba(43, 29, 20, 0.05) !important;
            break-inside: avoid !important;
            page-break-inside: avoid !important;
          }
          .header-card {
            border-top: 5px solid #4A2C18 !important;
          }
          .header-card .header-top,
          .header-card .meta-row,
          .links-p1-card,
          .section-title .icon,
          .section-title-label,
          .motion-fade-up,
          .sub-box,
          .cert-p1-card,
          .edu-box,
          .skill-group,
          .exp-p1-item,
          .exp-p1-dot,
          .tag {
            opacity: 1 !important;
            transform: none !important;
            transition: none !important;
          }
          .section-title::after {
            transform: scaleX(1) !important;
          }
          .exp-p1-timeline::after {
            transform: scaleY(1) !important;
          }
        }
      \`;
      document.head.appendChild(style);

      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
      await new Promise(r => setTimeout(r, 150));

      const rect = document.querySelector('.cv-container').getBoundingClientRect();
      const bodyHeight = Math.ceil(Math.max(
        document.documentElement.scrollHeight,
        document.body.scrollHeight,
        rect.bottom + 40
      ));
      return { width: ${viewportWidth}, height: bodyHeight };
    })()`,
  });

  const dims = prepResult.result.value;
  // إضافة هامش ارتفاع بسيط لتفادي إنشاء صفحة ثانية فارغة بسبب التقريب الكسري
  const paperWidthIn = dims.width / 96;
  const paperHeightIn = (dims.height + 16) / 96;

  // نضبط مقاس @page ليطابق الأبعاد المطلوبة حرفياً
  await client.send('Runtime.evaluate', {
    expression: `(() => {
      const s = document.getElementById('pdf-designed-override');
      if (s) {
        s.textContent += '\\n@page { size: ${paperWidthIn.toFixed(4)}in ${paperHeightIn.toFixed(4)}in; margin: 0 !important; }';
      }
    })()`,
  });

  const pdfResult = await client.send('Page.printToPDF', {
    landscape: false,
    displayHeaderFooter: false,
    printBackground: true,
    scale: 1,
    paperWidth: paperWidthIn,
    paperHeight: paperHeightIn,
    marginTop: 0,
    marginBottom: 0,
    marginLeft: 0,
    marginRight: 0,
    preferCSSPageSize: true,
    generateDocumentOutline: false,
    generateTaggedPDF: true,
  });

  const buffer = Buffer.from(pdfResult.data, 'base64');
  fs.writeFileSync(outPath, buffer);
  return { size: buffer.length, pages: countPdfPages(buffer), widthPx: dims.width, heightPx: dims.height };
}

async function exportAtsPdf(client, pageUrl, outPath) {
  await client.send('Emulation.setDeviceMetricsOverride', {
    width: 794,
    height: 1123,
    deviceScaleFactor: 1,
    mobile: false,
  });

  const loadPromise = client.waitForEvent('Page.loadEventFired', 25000);
  await client.send('Page.navigate', { url: pageUrl });
  await loadPromise;
  await waitForPageReady(client);

  await client.send('Runtime.evaluate', {
    awaitPromise: true,
    expression: `(async () => {
      document.documentElement.classList.remove('anim-ready');
      document.body.classList.add('plain-ats-mode');
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
      await new Promise(r => setTimeout(r, 120));
      return true;
    })()`,
  });

  const pdfResult = await client.send('Page.printToPDF', {
    landscape: false,
    displayHeaderFooter: false,
    printBackground: true,
    scale: 1,
    paperWidth: 8.2677, // A4 width (210mm)
    paperHeight: 11.6929, // A4 height (297mm)
    preferCSSPageSize: true,
    generateTaggedPDF: true,
  });

  const buffer = Buffer.from(pdfResult.data, 'base64');
  fs.writeFileSync(outPath, buffer);
  return { size: buffer.length, pages: countPdfPages(buffer) };
}

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const browserPath = findBrowserExecutable();
  console.log(`Browser: ${browserPath}`);

  const { server, url } = await startStaticServer(ROOT);
  const browser = launchBrowser(browserPath);
  let client;

  try {
    const browserWsUrl = await browser.wsUrlPromise;
    const pageWsUrl = await getPageWebSocketUrl(browserWsUrl);
    client = new CDPClient(pageWsUrl);
    await client.connect();
    await client.send('Page.enable');
    await client.send('Runtime.enable');

    const designedOut = path.join(OUT_DIR, 'Suhaib_Eltayeb_CV_Designed.pdf');
    const atsOut = path.join(OUT_DIR, 'Suhaib_Eltayeb_CV_ATS.pdf');

    const designedStats = await exportDesignedPdf(client, `${url}/index.html`, designedOut);
    console.log(
      `[Designed PDF] ${path.relative(ROOT, designedOut)} — ${designedStats.pages} page(s), ${(designedStats.size / 1024).toFixed(1)} KB (${designedStats.widthPx}x${designedStats.heightPx}px)`
    );

    const atsStats = await exportAtsPdf(client, `${url}/index.html`, atsOut);
    console.log(
      `[ATS PDF]      ${path.relative(ROOT, atsOut)} — ${atsStats.pages} page(s), ${(atsStats.size / 1024).toFixed(1)} KB`
    );

    if (designedStats.pages !== 1) {
      throw new Error(`النسخة المصممة خرجت في ${designedStats.pages} صفحات بدلاً من صفحة واحدة متصلة.`);
    }
  } finally {
    if (client) client.close();
    browser.cleanup();
    server.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});