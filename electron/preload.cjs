// 预加载脚本：只暴露 WebDAV 请求代理给渲染进程（主进程发请求，绕过 CORS）
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('xiaomanDesktop', {
  webdavRequest: (payload) => ipcRenderer.invoke('webdav:request', payload),
  openReaderWindow: (payload) => ipcRenderer.invoke('reader:open', payload),
  closeReaderWindow: () => ipcRenderer.invoke('reader:close'),
  showShelf: () => ipcRenderer.invoke('shelf:show'),
  saveImageAs: (payload) => ipcRenderer.invoke('image:save-as', payload),
});
