import { contextBridge, ipcRenderer } from 'electron';
import type { AppSettings, BubbleApi, ListDirectoryOptions } from '../shared/types';

const api: BubbleApi = {
  listDirectory: (targetPath: string, options: ListDirectoryOptions) =>
    ipcRenderer.invoke('fs:list', targetPath, options),
  openFile: (filePath: string) => ipcRenderer.invoke('fs:openFile', filePath),
  revealInExplorer: (targetPath: string) => ipcRenderer.invoke('fs:reveal', targetPath),
  openInIde: (ideId: string, targetPath: string) => ipcRenderer.invoke('ide:open', ideId, targetPath),
  detectIdes: () => ipcRenderer.invoke('ide:detect'),
  pickExecutable: () => ipcRenderer.invoke('ide:pickExecutable'),
  getSettings: () => ipcRenderer.invoke('settings:get'),
  saveSettings: (settings: AppSettings) => ipcRenderer.invoke('settings:save', settings),
  resetSettings: () => ipcRenderer.invoke('settings:reset'),
  minimizeWindow: () => ipcRenderer.invoke('window:minimize'),
};

contextBridge.exposeInMainWorld('bubbleApi', api);
