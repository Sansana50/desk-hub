// 零依赖标准 QR Code 编码器 (ISO/IEC 18004, Byte Mode, ECC Level L, Version 1-6, 最高支持 134 UTF-8 字节)
// 用途：启动终端打印半块字符二维码，以及为 /qr 页面与设置中心生成离线矢量 SVG 二维码（无需第三方服务）

'use strict';

// GF(256) 指数表与对数表（本原多项式 0x11D）
const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(function initGF() {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255];
})();

function gfMul(a, b) {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function rsGeneratorPoly(degree) {
  let poly = [1];
  for (let i = 0; i < degree; i++) {
    const next = new Array(poly.length + 1).fill(0);
    const factor = GF_EXP[i];
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], factor);
    }
    poly = next;
  }
  return poly;
}

function rsComputeEcc(data, ecCount) {
  const gen = rsGeneratorPoly(ecCount);
  const rem = new Uint8Array(ecCount);
  for (let i = 0; i < data.length; i++) {
    const factor = data[i] ^ rem[0];
    for (let j = 0; j < ecCount - 1; j++) rem[j] = rem[j + 1];
    rem[ecCount - 1] = 0;
    if (factor !== 0) {
      for (let j = 0; j < ecCount; j++) {
        rem[j] ^= gfMul(gen[j + 1], factor);
      }
    }
  }
  return Array.from(rem);
}

// Version 1-6, ECC Level L 参数表
const QR_VERSIONS = [
  null,
  { ver: 1, size: 21, dataBytes: 19,  blocks: 1, ecPerBlock: 7,  align: [] },
  { ver: 2, size: 25, dataBytes: 34,  blocks: 1, ecPerBlock: 10, align: [6, 18] },
  { ver: 3, size: 29, dataBytes: 55,  blocks: 1, ecPerBlock: 15, align: [6, 22] },
  { ver: 4, size: 33, dataBytes: 80,  blocks: 1, ecPerBlock: 20, align: [6, 26] },
  { ver: 5, size: 37, dataBytes: 108, blocks: 1, ecPerBlock: 26, align: [6, 30] },
  { ver: 6, size: 41, dataBytes: 136, blocks: 2, ecPerBlock: 18, align: [6, 34] }
];

function formatInfoBits(mask) {
  // ECC Level L = 01，5 位数据 = (0b01 << 3) | mask
  const data = (0b01 << 3) | (mask & 7);
  let rem = data << 10;
  const poly = 0x537; // x^10 + x^8 + x^5 + x^4 + x^2 + x + 1
  for (let i = 14; i >= 10; i--) {
    if (rem & (1 << i)) rem ^= poly << (i - 10);
  }
  return ((data << 10) | rem) ^ 0x5412;
}

function buildCodewords(bytes, spec) {
  const bits = [];
  const pushBits = (val, len) => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >> i) & 1);
  };
  pushBits(0b0100, 4);        // Byte mode
  pushBits(bytes.length, 8);  // 8-bit length (V1-V9)
  for (const b of bytes) pushBits(b, 8);

  const maxBits = spec.dataBytes * 8;
  const term = Math.min(4, maxBits - bits.length);
  for (let i = 0; i < term; i++) bits.push(0);
  while (bits.length % 8 !== 0) bits.push(0);

  const codewords = [];
  for (let i = 0; i < bits.length; i += 8) {
    let val = 0;
    for (let j = 0; j < 8; j++) val = (val << 1) | bits[i + j];
    codewords.push(val);
  }
  const padBytes = [0xec, 0x11];
  let pi = 0;
  while (codewords.length < spec.dataBytes) {
    codewords.push(padBytes[pi++ & 1]);
  }

  // 分块计算 Reed-Solomon 纠错码并交织
  const dataPerBlock = spec.dataBytes / spec.blocks;
  const dataBlocks = [];
  const ecBlocks = [];
  for (let b = 0; b < spec.blocks; b++) {
    const chunk = codewords.slice(b * dataPerBlock, (b + 1) * dataPerBlock);
    dataBlocks.push(chunk);
    ecBlocks.push(rsComputeEcc(chunk, spec.ecPerBlock));
  }

  const finalBytes = [];
  for (let i = 0; i < dataPerBlock; i++) {
    for (let b = 0; b < spec.blocks; b++) finalBytes.push(dataBlocks[b][i]);
  }
  for (let i = 0; i < spec.ecPerBlock; i++) {
    for (let b = 0; b < spec.blocks; b++) finalBytes.push(ecBlocks[b][i]);
  }

  const outBits = [];
  for (const byte of finalBytes) {
    for (let i = 7; i >= 0; i--) outBits.push((byte >> i) & 1);
  }
  return outBits;
}

function drawFinder(grid, isFunc, size, top, left) {
  for (let r = -1; r <= 7; r++) {
    for (let c = -1; c <= 7; c++) {
      const rr = top + r;
      const cc = left + c;
      if (rr < 0 || rr >= size || cc < 0 || cc >= size) continue;
      const inOuter = r >= 0 && r <= 6 && c >= 0 && c <= 6;
      const dark = inOuter && (
        r === 0 || r === 6 || c === 0 || c === 6 ||
        (r >= 2 && r <= 4 && c >= 2 && c <= 4)
      );
      grid[rr][cc] = dark ? 1 : 0;
      isFunc[rr][cc] = true;
    }
  }
}

function drawAlignment(grid, isFunc, centerR, centerC) {
  for (let r = -2; r <= 2; r++) {
    for (let c = -2; c <= 2; c++) {
      const rr = centerR + r;
      const cc = centerC + c;
      const dark = Math.max(Math.abs(r), Math.abs(c)) !== 1;
      grid[rr][cc] = dark ? 1 : 0;
      isFunc[rr][cc] = true;
    }
  }
}

function writeFormatInfo(grid, size, mask) {
  const bits = formatInfoBits(mask);
  const bit = (i) => (bits >> i) & 1;

  // 左上探测图周围 (bit 0 在 (8,0) 附近? ISO 定义: bit 14 MSB 位于 (8,0) 与 (size-1,8))
  // 按 ISO/IEC 18004 图 25：
  // 拷贝 1（左上）：bit 14 -> (8,0), 13 -> (8,1), ..., 9 -> (8,5), 8 -> (8,7), 7 -> (8,8),
  //                 6 -> (7,8), 5 -> (5,8), ..., 0 -> (0,8)
  const pos1 = [
    [0, 8], [1, 8], [2, 8], [3, 8], [4, 8], [5, 8], [7, 8], [8, 8],
    [8, 7], [8, 5], [8, 4], [8, 3], [8, 2], [8, 1], [8, 0]
  ];
  // 拷贝 2（左下与右上）：bit 14 -> (size-1,8) .. 8 -> (size-7,8), 7 -> (8,size-8) .. 0 -> (8,size-1)
  const pos2 = [
    [8, size - 1], [8, size - 2], [8, size - 3], [8, size - 4],
    [8, size - 5], [8, size - 6], [8, size - 7], [8, size - 8],
    [size - 7, 8], [size - 6, 8], [size - 5, 8], [size - 4, 8],
    [size - 3, 8], [size - 2, 8], [size - 1, 8]
  ];
  for (let i = 0; i < 15; i++) {
    const v = bit(i);
    grid[pos1[i][0]][pos1[i][1]] = v;
    grid[pos2[i][0]][pos2[i][1]] = v;
  }
}

function maskCond(mask, r, c) {
  switch (mask) {
    case 0: return (r + c) % 2 === 0;
    case 1: return r % 2 === 0;
    case 2: return c % 3 === 0;
    case 3: return (r + c) % 3 === 0;
    case 4: return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
    case 5: return ((r * c) % 2) + ((r * c) % 3) === 0;
    case 6: return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
    case 7: return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
    default: return false;
  }
}

function calcPenalty(grid, size) {
  let pen = 0;
  // Rule 1: 连续同色模块
  for (let r = 0; r < size; r++) {
    let runColor = grid[r][0], runLen = 1;
    for (let c = 1; c < size; c++) {
      if (grid[r][c] === runColor) {
        runLen++;
        if (runLen === 5) pen += 3;
        else if (runLen > 5) pen += 1;
      } else { runColor = grid[r][c]; runLen = 1; }
    }
  }
  for (let c = 0; c < size; c++) {
    let runColor = grid[0][c], runLen = 1;
    for (let r = 1; r < size; r++) {
      if (grid[r][c] === runColor) {
        runLen++;
        if (runLen === 5) pen += 3;
        else if (runLen > 5) pen += 1;
      } else { runColor = grid[r][c]; runLen = 1; }
    }
  }
  // Rule 2: 2x2 同色块
  for (let r = 0; r < size - 1; r++) {
    for (let c = 0; c < size - 1; c++) {
      const v = grid[r][c];
      if (v === grid[r][c + 1] && v === grid[r + 1][c] && v === grid[r + 1][c + 1]) pen += 3;
    }
  }
  // Rule 4: 黑白比例平衡
  let dark = 0;
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) dark += grid[r][c];
  }
  const ratio = Math.abs(dark * 20 - size * size * 10);
  pen += Math.floor(ratio / (size * size)) * 10;
  return pen;
}

function generateMatrix(text) {
  const bytes = Array.from(Buffer.from(String(text || ''), 'utf8'));
  let spec = null;
  for (let v = 1; v < QR_VERSIONS.length; v++) {
    const cap = QR_VERSIONS[v].dataBytes - 2; // 4-bit mode + 8-bit count -> ~2 bytes header
    if (bytes.length <= cap) { spec = QR_VERSIONS[v]; break; }
  }
  if (!spec) throw new Error('QR payload too long (max 134 bytes)');

  const size = spec.size;
  const base = Array.from({ length: size }, () => new Uint8Array(size));
  const isFunc = Array.from({ length: size }, () => new Array(size).fill(false));

  // 三个定位探测图
  drawFinder(base, isFunc, size, 0, 0);
  drawFinder(base, isFunc, size, 0, size - 7);
  drawFinder(base, isFunc, size, size - 7, 0);

  // 对齐定位图 (V2-V6)
  for (const r of spec.align) {
    for (const c of spec.align) {
      if ((r === 6 && c === 6) || (r === 6 && c === size - 7) || (r === size - 7 && c === 6)) continue;
      drawAlignment(base, isFunc, r, c);
    }
  }

  // 时序图
  for (let i = 8; i < size - 8; i++) {
    if (!isFunc[6][i]) { base[6][i] = (i % 2 === 0) ? 1 : 0; isFunc[6][i] = true; }
    if (!isFunc[i][6]) { base[i][6] = (i % 2 === 0) ? 1 : 0; isFunc[i][6] = true; }
  }

  // 固定黑点 + 预留格式信息区
  base[size - 8][8] = 1;
  isFunc[size - 8][8] = true;
  for (let i = 0; i < 9; i++) {
    isFunc[8][i] = true;
    isFunc[i][8] = true;
  }
  for (let i = 0; i < 8; i++) {
    isFunc[8][size - 1 - i] = true;
    isFunc[size - 1 - i][8] = true;
  }

  // 放置数据与纠错比特（从右下角蛇形向上/向下扫描，跳过第 6 列）
  const bits = buildCodewords(bytes, spec);
  let bitIdx = 0;
  let upward = true;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let step = 0; step < size; step++) {
      const r = upward ? (size - 1 - step) : step;
      for (let dx = 0; dx < 2; dx++) {
        const c = right - dx;
        if (!isFunc[r][c]) {
          base[r][c] = bitIdx < bits.length ? bits[bitIdx++] : 0;
        }
      }
    }
    upward = !upward;
  }

  // 选择惩罚分最低的最佳掩码 (0-7)
  let bestGrid = null;
  let bestPen = Infinity;
  for (let m = 0; m < 8; m++) {
    const g = base.map(row => Uint8Array.from(row));
    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) {
        if (!isFunc[r][c] && maskCond(m, r, c)) g[r][c] ^= 1;
      }
    }
    writeFormatInfo(g, size, m);
    const p = calcPenalty(g, size);
    if (p < bestPen) { bestPen = p; bestGrid = g; }
  }
  return bestGrid;
}

function toSvg(text, opts = {}) {
  const mat = generateMatrix(text);
  const size = mat.length;
  const quiet = Number.isInteger(opts.quiet) ? opts.quiet : 3;
  const fg = opts.fg || '#0f172a';
  const bg = opts.bg || '#ffffff';
  const full = size + quiet * 2;
  const rects = [];
  for (let r = 0; r < size; r++) {
    let runStart = -1;
    for (let c = 0; c <= size; c++) {
      const dark = c < size && mat[r][c] === 1;
      if (dark && runStart < 0) runStart = c;
      else if (!dark && runStart >= 0) {
        rects.push(`M${runStart + quiet} ${r + quiet}h${c - runStart}v1h-${c - runStart}z`);
        runStart = -1;
      }
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${full} ${full}" shape-rendering="crispEdges"><rect width="${full}" height="${full}" fill="${bg}"/><path fill="${fg}" d="${rects.join('')}"/></svg>`;
}

function toTerminalString(text, quiet = 2) {
  const mat = generateMatrix(text);
  const size = mat.length;
  const full = size + quiet * 2;
  const at = (r, c) => {
    const rr = r - quiet;
    const cc = c - quiet;
    if (rr < 0 || rr >= size || cc < 0 || cc >= size) return 0; // 白边
    return mat[rr][cc];
  };
  // 反相半块渲染（适配黑底终端：白边用满格亮块，黑码点用空/暗）
  const lines = [];
  for (let r = 0; r < full; r += 2) {
    let line = '  ';
    for (let c = 0; c < full; c++) {
      const topWhite = at(r, c) === 0;
      const botWhite = (r + 1 < full) ? (at(r + 1, c) === 0) : true;
      if (topWhite && botWhite) line += '█';
      else if (topWhite && !botWhite) line += '▀';
      else if (!topWhite && botWhite) line += '▄';
      else line += ' ';
    }
    lines.push(line);
  }
  return lines.join('\n');
}

module.exports = { generateMatrix, toSvg, toTerminalString, toTerminal: toTerminalString };
