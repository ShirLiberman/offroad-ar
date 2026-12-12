// HTML UI primitives (not recorded): toast + side sheet.
const toastEl = document.getElementById('toast');
let toastT = 0;
export function toast(msg, err = false, ms = 3500) {
  toastEl.textContent = msg; toastEl.classList.toggle('err', !!err); toastEl.classList.add('show');
  clearTimeout(toastT); toastT = setTimeout(() => toastEl.classList.remove('show'), ms);
}
const sheet = document.getElementById('sheet'), body = document.getElementById('sheetBody'), title = document.getElementById('sheetTitle');
let onClose = null;
export function openSheet(t, html, bind, closeCb) {
  title.textContent = t; body.innerHTML = html; sheet.classList.remove('hidden'); body.scrollTop = 0;
  onClose = closeCb || null;
  bind && bind(body);
}
export function closeSheet() { sheet.classList.add('hidden'); body.innerHTML = ''; const f = onClose; onClose = null; f && f(); }
export const sheetOpen = () => !sheet.classList.contains('hidden');
document.getElementById('sheetClose').onclick = closeSheet;
sheet.addEventListener('pointerdown', e => { if (e.target === sheet) closeSheet(); });
