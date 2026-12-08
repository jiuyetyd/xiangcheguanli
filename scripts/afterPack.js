// 打包后写入中文版本信息与图标（当前环境无法解压 electron-builder 自带签名工具，改用本地 rcedit）
const { execFileSync } = require('child_process');
const path = require('path');
const fs = require('fs');

exports.default = async function afterPack(context) {
  if (context.electronPlatformName !== 'win32') return;
  const exe = path.join(context.appOutDir, '九爷相册管理.exe');
  if (!fs.existsSync(exe)) return;
  const rcedit = path.join(__dirname, '..', 'build', 'rcedit-x64.exe');
  const icon = path.join(__dirname, '..', 'build', 'icon.ico');
  const pkg = require('../package.json');
  const args = [
    exe,
    '--set-icon', icon,
    '--set-file-version', pkg.version + '.0',
    '--set-product-version', pkg.version,
    '--set-version-string', 'ProductName', '九爷相册管理',
    '--set-version-string', 'FileDescription', '九爷相册管理',
    '--set-version-string', 'CompanyName', '九爷出品',
    '--set-version-string', 'LegalCopyright', '九爷出品',
    '--set-version-string', 'OriginalFilename', '九爷相册管理.exe',
    '--set-version-string', 'InternalName', 'jiuye-album',
  ];
  execFileSync(rcedit, args, { stdio: 'inherit' });
  console.log('已写入中文版本信息：', exe);
};
