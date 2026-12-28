'use strict';
// 메모에 넣은 이미지 파일 보관. 메모 데이터에는 파일 이름만 적는다.
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

const MAX_BYTES = 30 * 1024 * 1024;
const MIME = { png: 'image/png', jpg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp' };
const isImageName = (v) => typeof v === 'string' && /^[0-9a-f-]{36}\.(png|jpg|gif|webp|bmp)$/.test(v);

// 확장자가 아니라 실제 내용으로 형식을 판단한다
function detectType(b) {
  const at = (start, end) => b.toString('latin1', start, end);
  if (at(0, 8) === '\x89PNG\r\n\x1a\n') return 'png';
  if (at(0, 3) === '\xff\xd8\xff') return 'jpg';
  if (at(0, 4) === 'GIF8') return 'gif';
  if (at(0, 4) === 'RIFF' && at(8, 12) === 'WEBP') return 'webp';
  if (at(0, 2) === 'BM') return 'bmp';
  return null;
}

class Images {
  constructor(dir) { this.dir = path.join(dir, 'images'); }

  path(name) { return isImageName(name) ? path.join(this.dir, name) : null; }

  add(bytes) {
    if (bytes.length > MAX_BYTES) throw new Error('이미지가 너무 큽니다. 30MB까지 넣을 수 있습니다.');
    const type = detectType(bytes);
    if (!type) throw new Error('지원하지 않는 형식입니다. PNG, JPG, GIF, WEBP, BMP만 넣을 수 있습니다.');
    fs.mkdirSync(this.dir, { recursive: true });
    const name = `${randomUUID()}.${type}`;
    fs.writeFileSync(path.join(this.dir, name), bytes, { flush: true });
    return name;
  }

  read(name) {
    const file = this.path(name);
    return file && fs.existsSync(file) ? { data: fs.readFileSync(file), type: MIME[path.extname(name).slice(1)] } : null;
  }

  remove(names) {
    for (const n of names) {
      try { fs.rmSync(this.path(n), { force: true }); } catch { /* 다른 프로그램에서 열려 있으면 파일만 남는다 */ }
    }
  }
}

module.exports = { Images, isImageName };
