'use strict';

/**
 * 统一 atom.xml 的版权声明。
 *
 * hexo-generator-feed 把 <rights> 硬编码成 "All rights reserved <year>, <author>"，
 * 与文章底部的 CC BY-NC-SA 4.0 冲突。这里在进程退出前把 <rights> 改写为实际许可，
 * 并补一条机器可读的 <link rel="license">。
 *
 * 用 before_exit 而不是 after_generate：确保所有静态文件都已落盘后再改，避免竞态。
 * 站点许可协议若要更换，只改下面两个常量即可。
 */

const fs = require('fs');
const path = require('path');

const LICENSE_NAME = 'CC BY-NC-SA 4.0';
const LICENSE_URL = 'https://creativecommons.org/licenses/by-nc-sa/4.0/';
const SINCE = 2024;

function escapeXml(text) {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

hexo.extend.filter.register('before_exit', function () {
  const file = path.join(this.public_dir, 'atom.xml');
  if (!fs.existsSync(file)) return;

  const nowYear = new Date().getFullYear();
  const years = SINCE === nowYear ? String(SINCE) : `${SINCE}-${nowYear}`;
  const rightsText = escapeXml(
    `${LICENSE_NAME} · ${years} · ${this.config.author || 'anonymous'}`
  );

  const xml = fs.readFileSync(file, 'utf8');
  if (!/<rights>[^<]*<\/rights>/.test(xml)) return;

  const patched = xml.replace(
    /<rights>[^<]*<\/rights>/,
    `<rights>${rightsText}</rights>\n  <link href="${LICENSE_URL}" rel="license"/>`
  );

  fs.writeFileSync(file, patched);
  hexo.log.info(`[feed-license] atom.xml 的 <rights> 已统一为 ${LICENSE_NAME}`);
});