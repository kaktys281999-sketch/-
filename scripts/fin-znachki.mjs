// Картинки значка приложения из scripts/znachok.svg. Сначала python3 scripts/fin-mark.py, потом node scripts/fin-znachki.mjs. Печатает фоновый браузер мака
import { withBrowser, openPage } from '/Users/timurergasev/.local/bin/chrome-safe.mjs'
import fs from 'node:fs'
const A = new URL('../', import.meta.url).pathname
const snyat = async (b, f, n, vyh, pole = 0) => { const p = await openPage(b, { width: n, height: n, dpr: 1 }); const s = fs.readFileSync(A + f, 'utf8'); await p.goto('data:text/html,' + encodeURIComponent(`<body style="margin:0;background:#1711a8;display:grid;place-items:center;height:${n}px"><div style="width:${n - 2 * pole}px;height:${n - 2 * pole}px">${s.replace('<svg ', '<svg style="display:block;width:100%;height:100%" ')}</div>`), { waitMs: 80 }); fs.writeFileSync(A + vyh, Buffer.from((await p.send('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width: n, height: n, scale: 1 } })).data, 'base64')); await p.close() }
await withBrowser(async (b) => { await snyat(b, 'scripts/znachok.svg', 192, 'public/icon-192.png'); await snyat(b, 'scripts/znachok.svg', 512, 'public/icon-512.png'); await snyat(b, 'scripts/znachok.svg', 512, 'public/icon-maskable.png', 52); await snyat(b, 'scripts/znachok.svg', 180, 'app/apple-icon.png')
}, { maxLifetimeSec: 40 })
process.exit(0)
