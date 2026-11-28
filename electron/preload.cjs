const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('tarishDesktop', {
  saveExcel: (payload) => ipcRenderer.invoke('tarish:save-excel', payload),
  savePdf: (payload) => ipcRenderer.invoke('tarish:save-pdf', payload),
  openFile: (filePath) => ipcRenderer.invoke('tarish:open-file', filePath),
  openFolder: (filePath) => ipcRenderer.invoke('tarish:open-folder', filePath),
  restart: () => ipcRenderer.invoke('tarish:restart'),
})
