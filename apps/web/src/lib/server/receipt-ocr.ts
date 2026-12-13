import { execFile } from 'node:child_process';

const MAX_BYTES = 5 * 1024 * 1024;
const receiptHost = 'prodereceiptimages.blob.core.windows.net';

// Never follow tracking redirects, print links, or arbitrary URLs in mail.
async function receiptBytes(src: string) {
  if (/^data:image\/(?:png|jpeg|gif);base64,/i.test(src)) {
    if (src.length > MAX_BYTES * 1.4) return;
    return Buffer.from(src.slice(src.indexOf(',') + 1), 'base64');
  }
  const url = new URL(src);
  if (url.protocol !== 'https:' || url.port || url.username || url.password || url.hostname !== receiptHost || !/^\/ereceipt-images\/\d+\.jpe?g$/i.test(url.pathname)) return;
  const res = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(7000) });
  if (!res.ok || !res.body || !/^(?:image\/(?:png|jpeg|gif)|application\/octet-stream)\b/i.test(res.headers.get('content-type') || '')) {
    await res.body?.cancel();
    return;
  }
  const reader = res.body.getReader(), chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) return Buffer.concat(chunks);
      size += value.length;
      if (size > MAX_BYTES) return;
      chunks.push(value);
    }
  } finally { await reader.cancel(); }
}

function pipe(program: string, args: string[], input: Uint8Array): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const child = execFile(program, args, {
      encoding: 'buffer', timeout: 12000, killSignal: 'SIGKILL', maxBuffer: 12 * 1024 * 1024,
      env: { PATH: process.env.PATH, OMP_THREAD_LIMIT: '1', MAGICK_THREAD_LIMIT: '1' }
    }, (err, data) => err ? reject(err) : resolve(data));
    child.stdin?.on('error', reject);
    child.stdin?.end(input);
  });
}

async function recognize(bytes: Buffer) {
  if (bytes.length < 3000 || bytes.length > MAX_BYTES) return '';
  const format = bytes.readUInt16BE() === 0xffd8 ? 'jpeg' : bytes.readUInt32BE() === 0x89504e47 ? 'png' :
    bytes.toString('ascii', 0, 3) === 'GIF' ? 'gif' : '';
  if (!format) return '';
  // Force the raster decoder, first frame only. Enlarge small print before OCR.
  const image = await pipe('magick', ['-limit','memory','96MiB','-limit','map','0','-limit','disk','0',
    '-limit','width','4096','-limit','height','10000', format + ':-[0]', '-background','white',
    '-alpha','remove','-colorspace','Gray','-resize','1050x6000','-auto-level','-sharpen','0x1','-depth','8','pgm:-'], bytes);
  return (await pipe('tesseract', ['stdin','stdout','-l','eng','--psm','6'], image)).toString();
}

// Read the largest first-page scan without passing a PDF to an external decoder.
export async function scannedReceiptText(bytes: Uint8Array) {
  const { getDocumentProxy, extractImages } = await import('unpdf');
  const pdf = await getDocumentProxy(new Uint8Array(bytes), { maxImageSize: 8_000_000 });
  try {
    const [scan] = (await extractImages(pdf, 1))
      .filter(i => i.width >= 240 && i.height >= 240 && i.width * i.height <= 8_000_000)
      .sort((a,b) => b.width * b.height - a.width * a.height);
    if (!scan) return '';
    const { width, height, data, channels } = scan;
    if (data.length !== width * height * channels) return '';
    const header = Buffer.from(`P5\n${width} ${height}\n255\n`);
    const image = Buffer.alloc(header.length + width * height);
    header.copy(image);
    for (let i = 0, j = header.length; i < data.length; i += channels, j++) {
      image[j] = channels === 1 ? data[i] : (data[i] + 2 * data[i+1] + data[i+2]) >> 2;
    }
    return (await pipe('tesseract', ['stdin','stdout','-l','eng','--psm','6'], image)).toString();
  } finally { await pdf.destroy(); }
}

export async function floorReceiptText(html: string, inline: () => Promise<Uint8Array | undefined>, attached = false) {
  // Use the original signed JPEG, regardless of CSS width or the thumbnail in the email.
  // Do not log or store its query parameters.
  const original = html.match(/https:\/\/prodereceiptimages\.blob\.core\.windows\.net\/ereceipt-images\/\d+\.jpe?g(?:\?[^"'<>\s]*)?/i)?.[0];
  const sources = new Set<string>();
  if (original) sources.add(original.replace(/&amp;|&#38;/gi, '&'));
  for (const match of html.matchAll(/<img\b[^>]*?\ssrc\s*=\s*["']((?:cid:|data:image\/)[^"']+)["']/gi)) sources.add(match[1]);
  if (attached) sources.add('cid:');
  let usedInline = false;
  let problem = '';
  for (const src of [...sources].slice(0, 3)) {
    try {
      const cid = /^cid:/i.test(src);
      if (cid && usedInline) continue;
      if (cid) usedInline = true;
      const bytes = cid ? await inline() : await receiptBytes(src);
      if (!bytes) {
        if (!cid) problem = 'Receipt image download unavailable';
        continue;
      }
      const text = await recognize(Buffer.from(bytes));
      if (text.trim()) {
        if (/grand\s*total|retail\s*total|pro\s*job\s*name|amount\s*paid|total\s*[:$]/i.test(text)) return text;
      } else if (bytes.length >= 3000) problem = 'Receipt image OCR returned no text';
    } catch (e) {
      problem = (e as NodeJS.ErrnoException)?.code === 'ENOENT' ? 'Receipt OCR tool unavailable' : 'Receipt image download or OCR failed';
    }
  }
  if (problem) throw new Error(problem);
  return '';
}
