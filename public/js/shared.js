// Small helpers shared by the app and the no-login pages (student page, family, feedback, leave, monitor).
const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
/** Escapes text for HTML. null and undefined become ''. */
export const esc = v => (v === null || v === undefined ? '' : String(v).replace(/[&<>"']/g, c => ESC[c]));
export const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const MONTHS_LONG = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** A photo from the phone, made smaller as a JPEG (base64, without the "data:" part). Read through a data: URL because the
 *  app's security policy allows data: images but not blob: ones. White behind see-through PNGs. */
export function shrinkPhoto(file, max = 600) {
  return new Promise((ok, no) => {
    const fail = () => no(new Error('That photo could not be read. Try a JPG or PNG.'));
    if (!file || (file.type && !file.type.startsWith('image/'))) return fail();
    const r = new FileReader();
    r.onerror = fail;
    r.onload = () => {
      const img = new Image();
      img.onload = () => {
        const k = Math.min(1, max / Math.max(img.width, img.height));
        const c = document.createElement('canvas'); c.width = Math.max(1, Math.round(img.width * k)); c.height = Math.max(1, Math.round(img.height * k));
        const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(img, 0, 0, c.width, c.height);
        ok(c.toDataURL('image/jpeg', 0.85).split(',')[1]);
      };
      img.onerror = fail;
      img.src = String(r.result);
    };
    r.readAsDataURL(file);
  });
}

/** What a fee row is called: "Instalment 2 of 3" (short: "2 of 3"), "Course fee" for a single payment, "Extra class". */
export const feeLabel = (p, short = false) => (!p ? '' : p.stage === 'Extra' ? 'Extra class'
  : p.inst_of > 1 && p.inst_no ? (short ? `${p.inst_no} of ${p.inst_of}` : `Instalment ${p.inst_no} of ${p.inst_of}`) : 'Course fee');
/** The same in a sentence: "instalment 2 of 3 fee", "course fee", "extra-class fee". */
export const feeWord = p => (!p ? 'fee' : p.stage === 'Extra' ? 'extra-class' : p.inst_of > 1 && p.inst_no ? `instalment ${p.inst_no} of ${p.inst_of}` : 'course');
