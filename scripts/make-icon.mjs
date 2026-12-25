// 把 build/icon.svg 渲染成 build/icon.png（512x512），供 electron-builder 生成 Windows 图标。
// 仓库里只存 SVG 文本，PNG 是构建产物，不进版本库。
import sharp from 'sharp';
import { fileURLToPath } from 'url';
import path from 'path';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
await sharp(path.join(root, 'build', 'icon.svg'))
  .resize(512, 512)
  .png()
  .toFile(path.join(root, 'build', 'icon.png'));
console.log('build/icon.png generated');
