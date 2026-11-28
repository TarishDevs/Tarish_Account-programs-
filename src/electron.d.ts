export {}

declare global {
  interface Window {
    tarishDesktop: {
      saveExcel: (payload: { filename: string; bytes: number[] }) => Promise<{ cancelled: boolean; path?: string; folder?: string }>
      savePdf: (payload: { filename: string; html: string; generatedAt: string }) => Promise<{ cancelled: boolean; path?: string; folder?: string }>
      openFile: (filePath: string) => Promise<void>
      openFolder: (filePath: string) => Promise<void>
      restart: () => Promise<void>
    }
  }
}
