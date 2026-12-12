// Rear camera via getUserMedia. Exposes the <video> element for compositing.
import { S } from './state.js';

export const video = document.getElementById('camVideo');
let stream = null;

export async function startCamera() {
  stopCamera();
  if (!navigator.mediaDevices?.getUserMedia) { S.cam.status = 'error'; S.cam.err = 'אין תמיכה במצלמה'; return false; }
  S.cam.status = 'starting';
  const id = S.settings.cameraId;
  const v = { width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 30 } };
  if (id) v.deviceId = { exact: id }; else v.facingMode = { ideal: 'environment' };
  try {
    stream = await navigator.mediaDevices.getUserMedia({ video: v, audio: false });
  } catch (e) {
    if (id) { S.settings.cameraId = ''; return startCamera(); } // stored camera vanished
    S.cam.status = e.name === 'NotAllowedError' ? 'denied' : 'error';
    S.cam.err = e.name === 'NotAllowedError' ? 'הרשאת מצלמה נדחתה' : 'שגיאת מצלמה: ' + e.name;
    return false;
  }
  const track = stream.getVideoTracks()[0];
  track.addEventListener('ended', () => { S.cam.status = 'error'; S.cam.err = 'המצלמה נותקה'; });
  video.srcObject = stream;
  try { await video.play(); } catch { /* autoplay with muted should work */ }
  await new Promise(r => { if (video.videoWidth) r(); else video.onloadedmetadata = () => r(); setTimeout(r, 3000); });
  const st = track.getSettings ? track.getSettings() : {};
  Object.assign(S.cam, { status: 'ok', err: '', w: video.videoWidth || st.width || 0, h: video.videoHeight || st.height || 0, fps: st.frameRate || null, label: track.label || '' });
  return true;
}
export function stopCamera() { if (stream) { stream.getTracks().forEach(t => t.stop()); stream = null; } }
export async function listCameras() {
  try { return (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === 'videoinput'); } catch { return []; }
}
export function camTrackSettings() { try { return stream?.getVideoTracks()[0]?.getSettings() || {}; } catch { return {}; } }
