const { contextBridge, ipcRenderer } = require('electron');

const api = {};
for (const method of [
  'projects',
  'importFolder',
  'files',
  'previewUrl',
  'leaveProject',
  'readHtml',
  'saveHtml',
  'history',
  'readImage',
  'send',
  'cancel',
]) {
  api[method] = (...args) => ipcRenderer.invoke('studio:' + method, ...args);
}
api.onChange = (callback) => {
  const listener = (_event, change) => callback(change);
  ipcRenderer.on('studio:change', listener);
  return () => ipcRenderer.removeListener('studio:change', listener);
};
contextBridge.exposeInMainWorld('studio', api);
