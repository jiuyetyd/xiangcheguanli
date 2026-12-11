const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  // 索引库 + 扫描引擎
  catalogLoad: () => ipcRenderer.invoke('catalog-load'),
  catalogAddFolders: (folders) => ipcRenderer.invoke('catalog-add-folders', folders),
  catalogSync: () => ipcRenderer.invoke('catalog-sync'),
  catalogRebuild: () => ipcRenderer.invoke('catalog-rebuild'),
  catalogRemoveFolder: (folder) => ipcRenderer.invoke('catalog-remove-folder', folder),
  catalogAddFile: (fp) => ipcRenderer.invoke('catalog-add-file', fp),
  scanCancel: () => ipcRenderer.invoke('scan-cancel'),
  scanStatus: () => ipcRenderer.invoke('scan-status'),
  onScanProgress: (cb) => ipcRenderer.on('scan:progress', (e, p) => cb(p)),
  onScanDone: (cb) => ipcRenderer.on('scan:done', (e, p) => cb(p)),

  // 相似照片扫描（dHash 感知哈希）
  similarityScan: () => ipcRenderer.invoke('similarity-scan'),
  similarityCancel: () => ipcRenderer.invoke('similarity-cancel'),
  verifyGroups: (ids) => ipcRenderer.invoke('verify-groups', ids),
  onSimProgress: (cb) => ipcRenderer.on('sim:progress', (e, p) => cb(p)),
  onSimDone: (cb) => ipcRenderer.on('sim:done', (e, p) => cb(p)),

  selectFolder: () => ipcRenderer.invoke('select-folder'),
  onMenuAddFolder: (cb) => ipcRenderer.on('menu-add-folder', () => cb()),
  imageDataUrl: (path, maxDim) => ipcRenderer.invoke('image-dataurl', path, maxDim),
  clearThumbCache: () => ipcRenderer.invoke('clear-thumb-cache'),

  // 打开 / 定位
  openImage: (p) => ipcRenderer.invoke('open-image', p),
  revealImage: (p) => ipcRenderer.invoke('reveal-image', p),

  // 收藏
  toggleFavorite: (id, fav) => ipcRenderer.invoke('toggle-favorite', id, fav),

  // 相册
  getAlbums: () => ipcRenderer.invoke('get-albums'),
  createAlbum: (name) => ipcRenderer.invoke('create-album', name),
  renameAlbum: (id, name) => ipcRenderer.invoke('rename-album', id, name),
  deleteAlbum: (id) => ipcRenderer.invoke('delete-album', id),
  albumAdd: (id, ids) => ipcRenderer.invoke('album-add', id, ids),
  albumRemove: (id, itemId) => ipcRenderer.invoke('album-remove', id, itemId),

  // 标签
  getTags: () => ipcRenderer.invoke('get-tags'),
  createTag: (name, color) => ipcRenderer.invoke('create-tag', name, color),
  deleteTag: (id) => ipcRenderer.invoke('delete-tag', id),
  togglePhotoTag: (photoId, tagId) => ipcRenderer.invoke('toggle-photo-tag', photoId, tagId),

  // 设置
  getSettings: () => ipcRenderer.invoke('get-settings'),
  setSettings: (patch) => ipcRenderer.invoke('set-settings', patch),

  // 回收站
  trashPhotos: (photos) => ipcRenderer.invoke('trash-photos', photos),
  getTrashed: () => ipcRenderer.invoke('get-trashed'),
  restorePhoto: (id) => ipcRenderer.invoke('restore-photo', id),
  restorePhotos: (ids) => ipcRenderer.invoke('restore-photos', ids),
  deleteForever: (id) => ipcRenderer.invoke('delete-forever', id),
  deleteForeverMany: (ids) => ipcRenderer.invoke('delete-forever-many', ids),
  emptyTrash: () => ipcRenderer.invoke('empty-trash'),

  // 详情 / 编辑 / 转换 / 导出 / 重命名
  imageDetails: (p) => ipcRenderer.invoke('image-details', p),
  saveImageData: (dataUrl, path, suffix, ext) => ipcRenderer.invoke('save-image-data', dataUrl, path, suffix, ext),
  exportImages: (photos, destDir) => ipcRenderer.invoke('export-images', photos, destDir),
  selectExportDir: () => ipcRenderer.invoke('select-export-dir'),
  batchRename: (items) => ipcRenderer.invoke('batch-rename', items),

  // 智能分类（v1.9.2）
  classifyRun: (opts) => ipcRenderer.invoke('classify-run', opts),
  classifyCancel: () => ipcRenderer.invoke('classify-cancel'),
  classifyStatus: () => ipcRenderer.invoke('classify-status'),
  classifySet: (id, cat) => ipcRenderer.invoke('classify-set', id, cat),
  onClassifyProgress: (cb) => ipcRenderer.on('classify:progress', (e, p) => cb(p)),
  onClassifyDone: (cb) => ipcRenderer.on('classify:done', (e, p) => cb(p)),

  // 人物（v1.9.3 人脸识别与聚类）
  faceRun: (opts) => ipcRenderer.invoke('face-run', opts),
  faceCancel: () => ipcRenderer.invoke('face-cancel'),
  faceStatus: () => ipcRenderer.invoke('face-status'),
  faceList: () => ipcRenderer.invoke('face-list'),
  faceRename: (pid, name) => ipcRenderer.invoke('face-rename', pid, name),
  faceMerge: (a, b) => ipcRenderer.invoke('face-merge', a, b),
  faceDelete: (pid) => ipcRenderer.invoke('face-delete', pid),
  faceAssign: (id, idx, pid) => ipcRenderer.invoke('face-assign', id, idx, pid),
  faceCrops: (id) => ipcRenderer.invoke('face-crops', id),
  faceRecluster: () => ipcRenderer.invoke('face-recluster'),
  onFaceProgress: (cb) => ipcRenderer.on('face:progress', (e, p) => cb(p)),
  onFaceDone: (cb) => ipcRenderer.on('face:done', (e, p) => cb(p)),

  getAppInfo: () => ipcRenderer.invoke('get-app-info'),
});
