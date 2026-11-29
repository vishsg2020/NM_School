// File uploads shared by several pages: type check, shrinking photos, base64, the attached-files list.
import { esc } from './core.js';

export const MAX_FILES = 5;
export const MAX_FILE_BYTES = 4 * 1024 * 1024;

export const kb = n => (n >= 1024 * 1024 ? (n / 1024 / 1024).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB');
export const isImage = m => /^image\/(jpeg|png|webp)$/.test(m);

export function guessType(file) {
  if (file.type) return file.type;
  const ext = (file.name.split('.').pop() || '').toLowerCase();
  return { pdf: 'application/pdf', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', heic: 'image/heic', heif: 'image/heif' }[ext] || '';
}

/** Phone photos are often 3–8 MB: resize to 1600 px and save as JPEG (~200–400 KB). */
export async function shrinkImage(file, type) {
  if (!isImage(type)) return { blob: file, type, name: file.name };
  try {
    const bmp = await createImageBitmap(file);
    const scale = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
    if (scale === 1 && file.size < 600 * 1024) return { blob: file, type, name: file.name };
    const cv = document.createElement('canvas');
    cv.width = Math.round(bmp.width * scale); cv.height = Math.round(bmp.height * scale);
    const ctx = cv.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, cv.width, cv.height);
    ctx.drawImage(bmp, 0, 0, cv.width, cv.height);
    const blob = await new Promise(r => cv.toBlob(r, 'image/jpeg', 0.82));
    return { blob, type: 'image/jpeg', name: file.name.replace(/\.[^.]+$/, '') + '.jpg' };
  } catch { return { blob: file, type, name: file.name }; }
}
export const toBase64 = blob => new Promise((res, rej) => {
  const fr = new FileReader(); fr.onload = () => res(String(fr.result).split(',')[1]); fr.onerror = rej; fr.readAsDataURL(blob);
});

/** Thumbnails / links for saved files. */
export function filesHtml(files, { removable = false } = {}) {
  if (!files.length) return '';
  return `<ul class="file-list">${files.map(f => `<li>
    ${isImage(f.mime) ? `<a href="/api/files/${f.id}" target="_blank" rel="noopener"><img class="thumb" src="/api/files/${f.id}" alt="" loading="lazy"></a>` : `<span class="thumb doc">${f.mime === 'application/pdf' ? 'PDF' : 'IMG'}</span>`}
    <div><a href="/api/files/${f.id}" target="_blank" rel="noopener">${esc(f.filename)}</a><div class="sz">${kb(f.size_bytes)}${f.uploaded_by_name ? ' · ' + esc(f.uploaded_by_name) : ''}</div></div>
    <a class="btn small" href="/api/files/${f.id}?download=1">Download</a>
    ${removable ? `<button class="btn small danger" type="button" data-del-file="${f.id}">Remove</button>` : ''}</li>`).join('')}</ul>`;
}
