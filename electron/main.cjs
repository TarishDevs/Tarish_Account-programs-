const { app, BrowserWindow, dialog, ipcMain, shell } = require('electron')
const { spawn } = require('node:child_process')
const { appendFileSync, mkdirSync, readFileSync, writeFileSync } = require('node:fs')
const path = require('node:path')
const http = require('node:http')

let serverProcess
const isDev = process.env.TARISH_DEV === '1'
const apiPort = 3001
const gotSingleInstance = app.requestSingleInstanceLock()

function saveDialogOptions(filename, extension, title) {
  const exportFolder = path.join(app.getPath('documents'), 'Tarish Exports')
  mkdirSync(exportFolder, { recursive: true })
  return { title, defaultPath: path.join(exportFolder, filename), filters: [{ name: extension.toUpperCase(), extensions: [extension] }] }
}

ipcMain.handle('tarish:save-excel', async (_event, { filename, bytes }) => {
  const choice = await dialog.showSaveDialog(BrowserWindow.getFocusedWindow(), saveDialogOptions(filename, 'xlsx', 'حفظ تقرير Excel'))
  if (choice.canceled || !choice.filePath) return { cancelled: true }
  mkdirSync(path.dirname(choice.filePath), { recursive: true })
  writeFileSync(choice.filePath, Buffer.from(bytes))
  return { cancelled: false, path: choice.filePath, folder: path.dirname(choice.filePath) }
})

ipcMain.handle('tarish:choose-database', async () => {
  const result = await dialog.showOpenDialog(BrowserWindow.getFocusedWindow(), {
    title: 'اختيار قاعدة بيانات SQLite',
    filters: [{ name: 'قاعدة بيانات SQLite', extensions: ['sqlite', 'db'] }],
    properties: ['openFile'],
  })
  return result.canceled ? null : result.filePaths[0]
})

ipcMain.handle('tarish:save-pdf', async (_event, { filename, html, generatedAt }) => {
  const choice = await dialog.showSaveDialog(BrowserWindow.getFocusedWindow(), saveDialogOptions(filename, 'pdf', 'حفظ تقرير PDF'))
  if (choice.canceled || !choice.filePath) return { cancelled: true }
  const pdfWindow = new BrowserWindow({ show: false, webPreferences: { contextIsolation: true, sandbox: true } })
  try {
    const arabicFontPath = path.join(__dirname, '..', 'node_modules', '@fontsource', 'cairo', 'files', 'cairo-arabic-400-normal.woff2')
    const latinFontPath = path.join(__dirname, '..', 'node_modules', '@fontsource', 'cairo', 'files', 'cairo-latin-400-normal.woff2')
    const embeddedHtml = html
      .replaceAll('__CAIRO_ARABIC_FONT__', readFileSync(arabicFontPath).toString('base64'))
      .replaceAll('__CAIRO_LATIN_FONT__', readFileSync(latinFontPath).toString('base64'))
    await pdfWindow.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(embeddedHtml)}`)
    await pdfWindow.webContents.executeJavaScript('document.fonts.ready.then(() => true)')
    const footerTime = String(generatedAt || '').replace(/[&<>"']/g, '')
    const pdf = await pdfWindow.webContents.printToPDF({ pageSize: 'A4', landscape: false, printBackground: true, displayHeaderFooter: true, headerTemplate: '<div></div>', footerTemplate: `<div style="width:100%;font-family:Arial;font-size:8px;text-align:center;direction:rtl">${footerTime} | <span class="pageNumber"></span> / <span class="totalPages"></span></div>`, margins: { top: 0.45, bottom: 0.55, left: 0.35, right: 0.35 } })
    mkdirSync(path.dirname(choice.filePath), { recursive: true })
    writeFileSync(choice.filePath, pdf)
    return { cancelled: false, path: choice.filePath, folder: path.dirname(choice.filePath) }
  } finally {
    pdfWindow.close()
  }
})

ipcMain.handle('tarish:open-file', async (_event, filePath) => { await shell.openPath(filePath) })
ipcMain.handle('tarish:open-folder', async (_event, folderPath) => { await shell.openPath(folderPath) })
ipcMain.handle('tarish:restart', () => {
  app.relaunch()
  app.exit(0)
})

if (!gotSingleInstance) app.quit()

function waitForApi(attempts = 40) {
  return new Promise((resolve, reject) => {
    const check = () => {
      const request = http.get(`http://127.0.0.1:${apiPort}/api/settings`, (response) => {
        response.resume()
        if (response.statusCode === 200) resolve()
        else retry()
      })
      request.on('error', retry)
      request.setTimeout(700, () => { request.destroy(); retry() })
    }
    const retry = () => {
      if (attempts-- > 0) setTimeout(check, 250)
      else reject(new Error('Tarish local database service did not start.'))
    }
    check()
  })
}

function startServer() {
  if (isDev) return
  const serverPath = path.join(process.resourcesPath, 'app.asar.unpacked', 'dist-server', 'index.cjs')
  const logPath = path.join(app.getPath('userData'), 'tarish-server.log')
  serverProcess = spawn(process.execPath, [serverPath], {
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '1',
      TARISH_DATA_DIR: path.join(app.getPath('userData'), 'data'),
      TARISH_ENV_FILE: path.join(app.getPath('userData'), '.env'),
      TARISH_ELECTRON_PATH: process.execPath,
      TARISH_RENDER_PDF_SCRIPT: path.join(__dirname, 'render-pdf.cjs'),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  })
  serverProcess.stdout.on('data', (data) => appendFileSync(logPath, data))
  serverProcess.stderr.on('data', (data) => appendFileSync(logPath, data))
  serverProcess.on('error', (error) => appendFileSync(logPath, `${error.stack || error}\n`))
}

async function createWindow() {
  startServer()
  try { await waitForApi() } catch (error) { dialog.showErrorBox('Tarish', error.message); app.quit(); return }
  const window = new BrowserWindow({ width: 1440, height: 950, minWidth: 980, minHeight: 700, backgroundColor: '#f5f7f5', autoHideMenuBar: true, title: 'Tarish Core', webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false } })
  if (isDev) await window.loadURL('http://localhost:5173')
  else await window.loadFile(path.join(__dirname, '..', 'dist', 'index.html'))
}

if (gotSingleInstance) app.whenReady().then(createWindow).catch((error) => { dialog.showErrorBox('Tarish', error.stack || String(error)); app.quit() })
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit() })
app.on('before-quit', () => { if (serverProcess && !serverProcess.killed) serverProcess.kill() })
