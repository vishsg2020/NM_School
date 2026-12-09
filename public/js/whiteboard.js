// Teacher kit whiteboard: Malayalam four-line paper (or plain, or squares), pens in five colours and three sizes,
// eraser, undo and clear. Works with a mouse, a finger or a pen. Nothing is saved: share this tab in Meet.
const canvas = document.getElementById('wb'); const g = canvas.getContext('2d');
const strokes = []; let cur = null;
let colour = '#1f2a25'; let size = 6; let eraser = false; let paper = 'four';
try { paper = localStorage.getItem('wb-paper') || 'four'; } catch { /* private mode */ }
document.getElementById('wb-paper').value = paper;

// Ink is drawn on its own layer, so the eraser removes ink and never the paper lines.
const ink = document.createElement('canvas'); const k = ink.getContext('2d');
let dpr = 1;
function fit() {
  dpr = window.devicePixelRatio || 1; const r = canvas.getBoundingClientRect();
  for (const c of [canvas, ink]) { c.width = Math.round(r.width * dpr); c.height = Math.round(r.height * dpr); }
  g.setTransform(dpr, 0, 0, dpr, 0, 0); k.setTransform(dpr, 0, 0, dpr, 0, 0); draw();
}
function drawPaper(w, h) {
  g.fillStyle = '#ffffff'; g.fillRect(0, 0, w, h);
  g.lineWidth = 1;
  if (paper === 'squares') {
    g.strokeStyle = '#dbe6f3';
    for (let x = 0; x < w; x += 32) { g.beginPath(); g.moveTo(x + 0.5, 0); g.lineTo(x + 0.5, h); g.stroke(); }
    for (let y = 0; y < h; y += 32) { g.beginPath(); g.moveTo(0, y + 0.5); g.lineTo(w, y + 0.5); g.stroke(); }
  } else if (paper === 'four') {
    // Four-line writing paper: blue, red, red, blue in each band, with space between bands.
    const band = 132; const lines = [[0, '#9fb8e3'], [26, '#ee9b9b'], [52, '#ee9b9b'], [78, '#9fb8e3']];
    for (let top = 36; top < h; top += band) for (const [dy, c] of lines) { g.strokeStyle = c; g.beginPath(); g.moveTo(0, top + dy + 0.5); g.lineTo(w, top + dy + 0.5); g.stroke(); }
  }
}
function drawStroke(s) {
  k.globalCompositeOperation = s.erase ? 'destination-out' : 'source-over';
  k.strokeStyle = s.erase ? '#000' : s.colour; k.lineWidth = s.erase ? s.size * 4 : s.size; k.lineCap = 'round'; k.lineJoin = 'round';
  k.beginPath(); const [p0, ...rest] = s.points; k.moveTo(p0[0], p0[1]);
  if (!rest.length) k.lineTo(p0[0] + 0.01, p0[1]);
  for (const p of rest) k.lineTo(p[0], p[1]);
  k.stroke();
  k.globalCompositeOperation = 'source-over';
}
function draw() {
  const r = canvas.getBoundingClientRect();
  k.clearRect(0, 0, r.width, r.height);
  for (const s of strokes) drawStroke(s);
  if (cur) drawStroke(cur);
  drawPaper(r.width, r.height);
  g.drawImage(ink, 0, 0, r.width, r.height);
}
const pt = e => { const r = canvas.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
canvas.addEventListener('pointerdown', e => { canvas.setPointerCapture(e.pointerId); cur = { colour, size, erase: eraser, points: [pt(e)] }; draw(); });
canvas.addEventListener('pointermove', e => { if (!cur) return; for (const ce of (e.getCoalescedEvents ? e.getCoalescedEvents() : [e])) cur.points.push(pt(ce)); draw(); });
const end = () => { if (cur) { strokes.push(cur); cur = null; draw(); } };
canvas.addEventListener('pointerup', end); canvas.addEventListener('pointercancel', end);

document.querySelectorAll('[data-col]').forEach(b => b.addEventListener('click', () => {
  colour = b.dataset.col; eraser = false; document.getElementById('wb-eraser').setAttribute('aria-pressed', 'false'); document.getElementById('wb-eraser').classList.remove('on');
  document.querySelectorAll('[data-col]').forEach(x => x.classList.toggle('on', x === b));
}));
document.querySelectorAll('[data-size]').forEach(b => b.addEventListener('click', () => { size = Number(b.dataset.size); document.querySelectorAll('[data-size]').forEach(x => x.classList.toggle('on', x === b)); }));
document.getElementById('wb-eraser').addEventListener('click', e => { eraser = !eraser; e.currentTarget.classList.toggle('on', eraser); e.currentTarget.setAttribute('aria-pressed', String(eraser)); });
document.getElementById('wb-undo').addEventListener('click', () => { strokes.pop(); draw(); });
document.getElementById('wb-clear').addEventListener('click', () => { strokes.length = 0; draw(); });
document.getElementById('wb-paper').addEventListener('change', e => { paper = e.target.value; try { localStorage.setItem('wb-paper', paper); } catch { /* private mode */ } draw(); });
document.addEventListener('keydown', e => { if ((e.ctrlKey || e.metaKey) && e.key === 'z') { strokes.pop(); draw(); } });
window.addEventListener('resize', fit);
fit();
