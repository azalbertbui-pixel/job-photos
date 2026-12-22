// Small QR code generator: byte mode, error correction level M, versions 1-9 (up to 180 bytes).
// makeQr(text) returns a square array of booleans, true = dark.
function makeQr(text) {
  const ECC = [0, 10, 16, 26, 18, 24, 16, 18, 22, 22];
  const BLOCKS = [0, 1, 1, 1, 2, 2, 4, 4, 4, 5];
  const ALIGN = [[], [], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34], [6, 22, 38], [6, 24, 42], [6, 26, 46]];
  const bytes = [...new TextEncoder().encode(text)];

  const totalCodewords = v => {
    let bits = (16 * v + 128) * v + 64;
    if (v >= 2) { const n = Math.floor(v / 7) + 2; bits -= (25 * n - 10) * n - 55; if (v >= 7) bits -= 36; }
    return Math.floor(bits / 8);
  };
  let ver = 1;
  while (ver <= 9 && totalCodewords(ver) - ECC[ver] * BLOCKS[ver] < bytes.length + 2) ver++;
  if (ver > 9) throw new Error('Link is too long for a QR code.');
  const total = totalCodewords(ver), eccLen = ECC[ver], nBlocks = BLOCKS[ver];
  const capacity = total - eccLen * nBlocks;

  // Data codewords
  const bits = [];
  const push = (val, len) => { for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1); };
  push(4, 4); push(bytes.length, 8); bytes.forEach(b => push(b, 8));
  push(0, Math.min(4, capacity * 8 - bits.length));
  while (bits.length % 8) bits.push(0);
  const data = [];
  for (let i = 0; i < bits.length; i += 8) data.push(parseInt(bits.slice(i, i + 8).join(''), 2));
  for (let pad = 0xec; data.length < capacity; pad ^= 0xec ^ 0x11) data.push(pad);

  // Reed-Solomon error correction
  const mul = (x, y) => { let z = 0; for (let i = 7; i >= 0; i--) { z = (z << 1) ^ ((z >>> 7) * 0x11d); z ^= ((y >>> i) & 1) * x; } return z; };
  const gen = Array(eccLen).fill(0); gen[eccLen - 1] = 1;
  for (let i = 0, root = 1; i < eccLen; i++, root = mul(root, 2))
    for (let j = 0; j < eccLen; j++) gen[j] = mul(gen[j], root) ^ (gen[j + 1] || 0);
  const eccOf = block => {
    const rem = Array(eccLen).fill(0);
    for (const b of block) { const f = b ^ rem.shift(); rem.push(0); gen.forEach((g, i) => { rem[i] ^= mul(g, f); }); }
    return rem;
  };
  const nShort = nBlocks - total % nBlocks, shortLen = Math.floor(total / nBlocks) - eccLen;
  const blocks = [];
  for (let i = 0, k = 0; i < nBlocks; i++) {
    const d = data.slice(k, k += shortLen + (i < nShort ? 0 : 1));
    blocks.push({ d, e: eccOf(d) });
  }
  const words = [];
  for (let i = 0; i <= shortLen; i++) blocks.forEach(b => { if (i < b.d.length) words.push(b.d[i]); });
  for (let i = 0; i < eccLen; i++) blocks.forEach(b => words.push(b.e[i]));

  // Fixed patterns
  const size = ver * 4 + 17;
  const m = Array.from({ length: size }, () => Array(size).fill(false));
  const fixed = Array.from({ length: size }, () => Array(size).fill(false));
  const set = (x, y, dark) => { m[y][x] = !!dark; fixed[y][x] = true; };
  for (let i = 0; i < size; i++) { set(6, i, i % 2 === 0); set(i, 6, i % 2 === 0); }
  for (const [cx, cy] of [[3, 3], [size - 4, 3], [3, size - 4]])
    for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) {
      const x = cx + dx, y = cy + dy, r = Math.max(Math.abs(dx), Math.abs(dy));
      if (x >= 0 && x < size && y >= 0 && y < size) set(x, y, r !== 2 && r !== 4);
    }
  const al = ALIGN[ver], last = al.length - 1;
  al.forEach((cx, i) => al.forEach((cy, j) => {
    if ((i === 0 && j === 0) || (i === 0 && j === last) || (i === last && j === 0)) return;
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++)
      set(cx + dx, cy + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
  }));
  const drawFormat = mask => {
    let rem = mask; // level M is 00
    for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
    const f = ((mask << 10) | rem) ^ 0x5412, bit = i => (f >>> i) & 1;
    for (let i = 0; i <= 5; i++) set(8, i, bit(i));
    set(8, 7, bit(6)); set(8, 8, bit(7)); set(7, 8, bit(8));
    for (let i = 9; i < 15; i++) set(14 - i, 8, bit(i));
    for (let i = 0; i < 8; i++) set(size - 1 - i, 8, bit(i));
    for (let i = 8; i < 15; i++) set(8, size - 15 + i, bit(i));
    set(8, size - 8, true);
  };
  drawFormat(0);
  if (ver >= 7) {
    let rem = ver;
    for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
    const v = (ver << 12) | rem;
    for (let i = 0; i < 18; i++) {
      const a = size - 11 + i % 3, b = Math.floor(i / 3), d = (v >>> i) & 1;
      set(a, b, d); set(b, a, d);
    }
  }

  // Data, in the zigzag order
  let n = 0;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let vert = 0; vert < size; vert++) for (let j = 0; j < 2; j++) {
      const x = right - j, y = ((right + 1) & 2) === 0 ? size - 1 - vert : vert;
      if (!fixed[y][x] && n < words.length * 8) { m[y][x] = ((words[n >>> 3] >>> (7 - (n & 7))) & 1) === 1; n++; }
    }
  }

  // Use the mask that gives the most even pattern
  const MASKS = [
    (x, y) => (x + y) % 2, (x, y) => y % 2, (x, y) => x % 3, (x, y) => (x + y) % 3,
    (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2, (x, y) => (x * y) % 2 + (x * y) % 3,
    (x, y) => ((x * y) % 2 + (x * y) % 3) % 2, (x, y) => ((x + y) % 2 + (x * y) % 3) % 2,
  ];
  const applyMask = k => { for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) if (!fixed[y][x] && MASKS[k](x, y) === 0) m[y][x] = !m[y][x]; };
  const penalty = () => {
    let p = 0, dark = 0;
    for (const at of [(a, b) => m[a][b], (a, b) => m[b][a]])
      for (let a = 0; a < size; a++) {
        let run = 0, prev = null, line = '';
        for (let b = 0; b < size; b++) {
          const c = at(a, b); line += c ? 1 : 0;
          run = c === prev ? run + 1 : 1; prev = c;
          if (run === 5) p += 3; else if (run > 5) p++;
        }
        for (let b = 0; b + 11 <= size; b++) { const s = line.slice(b, b + 11); if (s === '10111010000' || s === '00001011101') p += 40; }
      }
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
      if (m[y][x]) dark++;
      if (x && y && m[y][x] === m[y - 1][x] && m[y][x] === m[y][x - 1] && m[y][x] === m[y - 1][x - 1]) p += 3;
    }
    return p + Math.floor(Math.abs(dark * 20 - size * size * 10) / (size * size)) * 10;
  };
  let best = 0, bestScore = Infinity;
  for (let k = 0; k < 8; k++) { applyMask(k); drawFormat(k); const s = penalty(); if (s < bestScore) { best = k; bestScore = s; } applyMask(k); }
  applyMask(best); drawFormat(best);
  return m;
}
