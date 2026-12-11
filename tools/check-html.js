'use strict';

/**
 * 生成后校验：把"只在浏览器里才看得见"的排版问题挡在部署之前。
 *
 * 检查项：
 *   1. 未渲染的 Markdown 加粗（正文里裸奔的 **xxx**）
 *   2. 中文引号不成对（“ 与 ” 数量不等，常见于 smartypants 把 CJK 旁的双引号全转成 ”）
 *   3. 懒加载图片的本地目标不存在（头像/封面 404 但页面上看不出来）
 *   4. 空的 <title>
 *
 * 用法：
 *   npx hexo clean && npx hexo generate
 *   node scripts/check-html.js
 */

const fs = require('fs');
const path = require('path');

const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const errors = [];
const checked = { pages: 0, images: 0 };

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (entry.name.endsWith('.html')) out.push(full);
  }
  return out;
}

/** 去掉代码块、脚本、样式与注释，只留下读者真正看到的正文 */
function stripNoise(html) {
  return html
    .replace(/<pre[\s\S]*?<\/pre>/g, '')
    .replace(/<code[\s\S]*?<\/code>/g, '')
    .replace(/<script[\s\S]*?<\/script>/g, '')
    .replace(/<style[\s\S]*?<\/style>/g, '')
    .replace(/<!--[\s\S]*?-->/g, '');
}

function checkPage(file) {
  const rel = path.relative(PUBLIC_DIR, file).replace(/\\/g, '/');
  const html = fs.readFileSync(file, 'utf8');
  checked.pages += 1;

  if (/<title>\s*<\/title>/i.test(html)) {
    errors.push(`[空标题] ${rel}`);
  }

  const text = stripNoise(html);

  // 1) 未渲染的加粗标记
  const loose = text.match(/\*\*[^*<\n]{1,80}\*\*/g);
  if (loose) {
    errors.push(`[加粗未渲染] ${rel} → ${loose.slice(0, 3).join(' / ')}`);
  }

  // 2) 中文引号是否成对
  const open = (text.match(/\u201c/g) || []).length;
  const close = (text.match(/\u201d/g) || []).length;
  if (open !== close) {
    errors.push(`[引号不成对] ${rel} → “×${open} ”×${close}`);
  }

  // 3) 懒加载图片的本地目标必须存在
  const lazyRe = /data-(?:lazy-)?src="([^"]+)"/g;
  let match;
  while ((match = lazyRe.exec(html)) !== null) {
    const src = match[1];
    if (!src.startsWith('/')) continue; // 外链或 data: URI 交给浏览器
    checked.images += 1;
    const clean = decodeURI(src.split('?')[0].split('#')[0]);
    const target = path.join(PUBLIC_DIR, clean);
    if (!fs.existsSync(target)) {
      errors.push(`[图片不存在] ${rel} → ${src}`);
    }
  }
}

if (!fs.existsSync(PUBLIC_DIR)) {
  console.error('找不到 public/，请先运行 npx hexo generate');
  process.exit(1);
}

for (const page of walk(PUBLIC_DIR)) checkPage(page);

console.log(
  `检查完成：${checked.pages} 个页面、${checked.images} 个本地懒加载图片引用`
);

if (errors.length) {
  console.error(`\n发现 ${errors.length} 个问题：`);
  for (const err of errors) console.error(`  - ${err}`);
  process.exit(1);
}

console.log('全部通过 ✅');