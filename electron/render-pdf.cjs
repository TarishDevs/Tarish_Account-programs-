const { app, BrowserWindow } = require('electron')
const { readFileSync, writeFileSync } = require('node:fs')
const path = require('node:path')

const [htmlPath, pdfPath, generatedAt] = process.argv.slice(2)
if (!htmlPath || !pdfPath) throw new Error('Expected HTML input and PDF output paths')

app.whenReady().then(async () => {
  const appRoot = path.dirname(__dirname)
  const arabicFont = path.join(appRoot, 'node_modules/@fontsource/cairo/files/cairo-arabic-400-normal.woff2')
  const latinFont = path.join(appRoot, 'node_modules/@fontsource/cairo/files/cairo-latin-400-normal.woff2')
  const html = readFileSync(htmlPath, 'utf8')
    .replaceAll('__CAIRO_ARABIC_FONT__', readFileSync(arabicFont).toString('base64'))
    .replaceAll('__CAIRO_LATIN_FONT__', readFileSync(latinFont).toString('base64'))
  const window = new BrowserWindow({ show: false })
  try {
    await window.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`)
    await window.webContents.executeJavaScript('document.fonts.ready.then(() => true)')
    const footerTime = String(generatedAt || new Intl.DateTimeFormat('ar-IQ', { timeZone: 'Asia/Baghdad', dateStyle: 'short', timeStyle: 'short' }).format(new Date())).replace(/[&<>"']/g, '')
    const pdf = await window.webContents.printToPDF({ pageSize: 'A4', landscape: false, printBackground: true, displayHeaderFooter: true, headerTemplate: '<div></div>', footerTemplate: `<div style="width:100%;font-family:Arial;font-size:8px;text-align:center;direction:rtl">Tarish Accounting | وقت الإنشاء ${footerTime} | <span class="pageNumber"></span> / <span class="totalPages"></span></div>`, margins: { top: 0.45, bottom: 0.55, left: 0.35, right: 0.35 } })
    writeFileSync(pdfPath, pdf)
    console.log(`PDF report created: ${pdfPath}`)
  } finally {
    window.close()
    app.quit()
  }
}).catch((error) => { console.error(error); app.exit(1) })
