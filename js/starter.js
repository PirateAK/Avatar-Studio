/* starter.js — seeds two starter beasts into the Library on first run, so the
   Arena has a fight without any Build work. Runs once per browser: if the
   Library already has beasts, or the flag is set, it does nothing.
   The side image is the test render; each beast gets one placeholder part on
   one socket. Replace them by cutting real parts in Build. */
import { storage } from './storage.js';
import { makePose } from './poses.js';

const FLAG_ID = 'starter-seed';
const IMAGE_URL = './starter/side_left.png';

const readAsDataUrl = blob => new Promise((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(reader.result);
  reader.onerror = () => reject(reader.error);
  reader.readAsDataURL(blob);
});

async function sideView() {
  const res = await fetch(IMAGE_URL);
  if (!res.ok) throw new Error(`starter image ${res.status}`);
  const dataUrl = await readAsDataUrl(await res.blob());
  const img = new Image();
  img.src = dataUrl;
  await img.decode();
  return { dataUrl, width: img.naturalWidth, height: img.naturalHeight, updatedAt: Date.now() };
}

function placeholderPart(id, color) {
  const width = 120, height = 90;
  const canvas = document.createElement('canvas');
  canvas.width = width; canvas.height = height;
  const g = canvas.getContext('2d');
  g.fillStyle = color; g.fillRect(0, 0, width, height);
  g.strokeStyle = '#ffffff'; g.lineWidth = 4; g.strokeRect(2, 2, width - 4, height - 4);
  return {
    id, name: 'starter limb', tier: 'green', hits: 3,
    dataUrl: canvas.toDataURL('image/png'), width, height,
    joint: { x: 12, y: height / 2 }, radius: 10,
  };
}

function starterRecord({ key, name, color, socket, left }) {
  const socketId = `socket-${key}`, attId = `att-${key}`;
  return {
    id: `starter-${key}`, kind: 'beast', name, at: Date.now(),
    dataUrl: left.dataUrl,
    beast: {
      views: { left },
      sockets: { left: [{ id: socketId, ...socket, radius: 18 }] },
      assembly: {
        attached: {
          left: [{ id: attId, socketId, angle: 0, part: placeholderPart(`part-${key}`, color) }],
        },
        moves: [{
          id: `move-${key}-swing`, name: 'Swing',
          poses: [makePose({ [attId]: 0 }), makePose({ [attId]: 60 })],
        }],
      },
    },
  };
}

/** Returns true when starter beasts were added on this call. */
export async function seedStarterBeasts() {
  if (await storage.get('session', FLAG_ID)) return false;
  const existing = await storage.all('library');
  if (existing.some(r => r.beast)) {
    await storage.put('session', { id: FLAG_ID, at: Date.now(), skipped: true });
    return false;
  }
  const left = await sideView();
  const socket = { x: 560, y: 330 };
  const records = [
    starterRecord({ key: 'a', name: 'Starter Ember', color: '#c0572b', socket, left }),
    starterRecord({ key: 'b', name: 'Starter Frost', color: '#3b7fb8', socket, left }),
  ];
  for (const rec of records) await storage.put('library', rec);
  await storage.put('session', { id: FLAG_ID, at: Date.now() });
  return true;
}
