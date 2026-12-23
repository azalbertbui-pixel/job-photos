// Turns a picked file or a camera frame into a stamped JPEG.
const MAX_SIDE = 3200; // long edge in pixels: sharp enough to zoom, quick enough on cell signal

const two = n => String(n).padStart(2, '0');
const dayOf = d => `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
const timeOf = d => `${two(d.getHours())}-${two(d.getMinutes())}-${two(d.getSeconds())}`;

// Reads the date a photo was taken from its EXIF data. Returns null when there is none.
function takenDate(buffer) {
  const bytes = new Uint8Array(buffer), view = new DataView(buffer);
  for (let i = 0; i + 14 < bytes.length; i++) {
    // "Exif\0\0" comes before the metadata in both JPEG and HEIC files
    if (bytes[i] !== 0x45 || bytes[i + 1] !== 0x78 || bytes[i + 2] !== 0x69 || bytes[i + 3] !== 0x66 || bytes[i + 4] || bytes[i + 5]) continue;
    try {
      const base = i + 6, little = view.getUint16(base) === 0x4949;
      if (!little && view.getUint16(base) !== 0x4d4d) continue;
      const u16 = p => view.getUint16(base + p, little), u32 = p => view.getUint32(base + p, little);
      const find = (dir, tag) => {
        for (let n = 0; n < u16(dir); n++) if (u16(dir + 2 + n * 12) === tag) return u32(dir + 2 + n * 12 + 8);
      };
      const sub = find(u32(4), 0x8769);
      const at = sub && find(sub, 0x9003);
      if (!at) return null;
      const m = String.fromCharCode(...bytes.subarray(base + at, base + at + 19)).match(/^(\d{4}):(\d\d):(\d\d) (\d\d):(\d\d):(\d\d)$/);
      if (!m || +m[1] < 1990) return null;
      return new Date(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +m[6]);
    } catch { return null; }
  }
  return null;
}

function drawScaled(source, width, height, maxSide = MAX_SIDE) {
  const scale = Math.min(1, maxSide / Math.max(width, height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  canvas.getContext('2d').drawImage(source, 0, 0, canvas.width, canvas.height);
  return canvas;
}

function loadImage(blob) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob), img = new Image();
    img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('This phone could not open that file as a photo.')); };
    img.src = url;
  });
}

function stamp(canvas, person, date, dateIsKnown) {
  const when = date.toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });
  // Without a taken date, say "Uploaded" so the stamp never claims more than we know.
  const text = `${person} · ${dateIsKnown ? '' : 'Uploaded '}${when}`;
  const ctx = canvas.getContext('2d');
  let size = Math.max(14, Math.min(canvas.width, canvas.height) * 0.034);
  const font = () => { ctx.font = `600 ${size}px system-ui, -apple-system, Roboto, sans-serif`; };
  font();
  const room = canvas.width * 0.94 - size * 1.2, width = ctx.measureText(text).width;
  if (width > room) { size *= room / width; font(); }
  const pad = size * 0.6, boxW = ctx.measureText(text).width + pad * 2, boxH = size * 1.8, gap = size * 0.6;
  const x = canvas.width - boxW - gap, y = canvas.height - boxH - gap;
  ctx.fillStyle = 'rgba(0,0,0,.62)';
  ctx.fillRect(x, y, boxW, boxH);
  ctx.fillStyle = '#fff';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, x + pad, y + boxH / 2);
}

async function finishPhoto(canvas, person, date, dateIsKnown) {
  stamp(canvas, person, date, dateIsKnown);
  const blob = await new Promise(done => canvas.toBlob(done, 'image/jpeg', 0.88));
  if (!blob) throw new Error('This phone ran out of memory. Try fewer photos at once.');
  return { person, day: dayOf(date), time: timeOf(date), blob, thumb: drawScaled(canvas, canvas.width, canvas.height, 400).toDataURL('image/jpeg', 0.7) };
}

async function photoFromFile(file, person) {
  const taken = takenDate(await file.arrayBuffer());
  const img = await loadImage(file);
  return finishPhoto(drawScaled(img, img.naturalWidth, img.naturalHeight), person, taken || new Date(), !!taken);
}
