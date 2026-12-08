/**
 * 工作窗口预加载：只暴露最小桥接面。
 * sim-job    主进程 → 工作窗口：解码批次 / 聚类任务
 * sim-result 工作窗口 → 主进程：批次结果 / 聚类结果
 * sim-abort  主进程 → 工作窗口：取消，丢弃在途解码
 */
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('simBridge', {
  onJob: (fn) => ipcRenderer.on('sim-job', (e, job) => fn(job)),
  sendResult: (obj) => ipcRenderer.send('sim-result', obj),
  onAbort: (fn) => ipcRenderer.on('sim-abort', () => fn()),
});
