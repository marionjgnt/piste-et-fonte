// Mon dressing, version téléphone : vêtements, photos et looks sont gardés dans ce téléphone (IndexedDB).
// Fournit à la page les mêmes fonctions de stockage que la version Claude. Rien n'est envoyé en ligne.
{
const LIB = 'https://cdn.jsdelivr.net/npm/@imgly/background-removal@1.7.0/+esm'; // détourage sur l'appareil, licence AGPL-3.0
const docs = {}, urls = {}, subs = [];
const req = r => new Promise((ok, no) => { r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
const opening = new Promise((ok, no) => {
  const r = indexedDB.open('mon-dressing', 1);
  r.onupgradeneeded = () => { r.result.createObjectStore('docs'); r.result.createObjectStore('blobs'); };
  r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error);
});
const tx = async (fn, mode = 'readwrite') => {
  const t = (await opening).transaction(['docs', 'blobs'], mode);
  const done = new Promise((ok, no) => { t.oncomplete = ok; t.onerror = t.onabort = () => no(t.error); });
  const out = fn(t.objectStore('docs'), t.objectStore('blobs')); await done; return out;
};
const all = async name => {
  const s = (await opening).transaction(name).objectStore(name);
  const [k, v] = await Promise.all([req(s.getAllKeys()), req(s.getAll())]);
  return k.map((x, i) => [x, v[i]]);
};
const show = (id, blob) => { if (urls[id]) URL.revokeObjectURL(urls[id]); urls[id] = URL.createObjectURL(blob); };
const load = async () => { for (const [k, v] of await all('docs')) docs[k] = v; for (const [k, b] of await all('blobs')) show(k, b); };
const loaded = load();
const snap = c => ({docs: Object.keys(docs).filter(k => k.startsWith(c + '/')).map(k => ({id: k.slice(c.length + 1), data: () => docs[k]}))});
const fire = c => subs.filter(s => s.c === c).forEach(s => s.f(snap(c)));
const put = async (p, v) => { await tx(d => d.put(v, p)); docs[p] = v; fire(p.split('/')[0]); };

const db = {
  collection: c => ({onSnapshot: (f, err) => { loaded.then(() => { subs.push({c, f}); f(snap(c)); }, err); }}),
  doc: p => ({
    set: async v => { await put(p, v); if (p.startsWith('vetements/')) queue(p); },
    update: async v => { if (!docs[p]) throw Error('absent'); await put(p, {...docs[p], ...v}); },
    delete: async () => {
      const ids = [docs[p]?.photo, docs[p]?.img].filter(Boolean);
      await tx((d, b) => { d.delete(p); ids.forEach(i => b.delete(i)); });
      delete docs[p]; for (const i of ids) if (urls[i]) { URL.revokeObjectURL(urls[i]); delete urls[i]; }
      fire(p.split('/')[0]);
    }})
};
const assets = {upload: async blob => {
  const id = [...crypto.getRandomValues(new Uint8Array(16))].map(x => x.toString(16).padStart(2, '0')).join('');
  await tx((d, b) => b.put(blob, id)); show(id, blob); return {id};
}, delete: async id => { await tx((d, b) => b.delete(id)); if (urls[id]) { URL.revokeObjectURL(urls[id]); delete urls[id]; } }};
window.blobUrl = id => urls[id] || '';
window.claude = {use: async n => ({db, assets})[n] || null};

// Détourage : une photo à la fois, en arrière-plan. En cas d'échec, la photo d'origine reste.
// Si le téléphone manque de mémoire et ferme la page : modèle léger, puis pause jusqu'au lendemain.
const day = new Date().toDateString(), kv = {get: () => { try { const [d, n] = JSON.parse(localStorage.mdCrash); return d === day ? n : 0; } catch { return 0; } }, set: n => { try { localStorage.mdCrash = JSON.stringify([day, n]); } catch {} }};
const wait = []; let busy = false, crash = kv.get(), cutting = false;
addEventListener('pagehide', () => { if (cutting) kv.set(crash); });
const queue = p => { if (!wait.includes(p)) wait.push(p); work(); };
async function trim(blob) { // recadre au plus près du vêtement
  const im = await createImageBitmap(blob), c = document.createElement('canvas'), k = Math.min(1, 1000 / Math.max(im.width, im.height));
  c.width = im.width * k; c.height = im.height * k; const x = c.getContext('2d'); x.drawImage(im, 0, 0, c.width, c.height);
  const px = x.getImageData(0, 0, c.width, c.height), a = px.data;
  for (let i = 3; i < a.length; i += 4) a[i] = a[i] < 70 ? 0 : a[i] > 190 ? 255 : (a[i] - 70) * 255 / 120; // efface le voile autour, garde un bord doux
  x.putImageData(px, 0, 0); let l = c.width, t = c.height, r = -1, b = -1;
  for (let j = 0; j < c.height; j++) for (let i = 0; i < c.width; i++) if (a[(j * c.width + i) * 4 + 3] > 40) { if (i < l) l = i; if (i > r) r = i; if (j < t) t = j; if (j > b) b = j; }
  if (r < 0) throw Error('aucun vêtement repéré');
  const o = document.createElement('canvas'); o.width = r - l + 1; o.height = b - t + 1; o.getContext('2d').drawImage(c, l, t, o.width, o.height, 0, 0, o.width, o.height);
  return new Promise((ok, no) => o.toBlob(z => z ? ok(z) : no(Error('image')), 'image/png'));
}
async function work() {
  if (busy) return; busy = true;
  while (wait.length) {
    const p = wait.shift(), v = docs[p]; if (!v?.photo || v.img || crash > 1) continue;
    cutting = true; kv.set(crash + 1);
    try {
      const blob = await req((await opening).transaction('blobs').objectStore('blobs').get(v.photo));
      const {removeBackground} = await import(LIB);
      const out = await trim(await removeBackground(blob, {model: crash ? 'isnet_quint8' : 'isnet_fp16', output: {format: 'image/png'}}));
      if (docs[p]) { const {id} = await assets.upload(out); await put(p, {...docs[p], img: id}); const im = document.getElementById('fImg'); if (im && im.src === urls[v.photo]) im.src = urls[id]; }
    } catch (e) { console.warn('Détourage impossible', p, e); }
    cutting = false; kv.set(crash);
  }
  busy = false;
}
loaded.then(() => { for (const p in docs) if (p.startsWith('vetements/') && docs[p].photo && !docs[p].img) queue(p); });
navigator.storage?.persist?.();

// Sauvegarde : un seul fichier = 4 octets (taille de l'en-tête) + en-tête JSON + images à la suite.
async function save() {
  const bl = await all('blobs'), head = new TextEncoder().encode(JSON.stringify({v: 1, docs, blobs: bl.map(([id, b]) => ({id, type: b.type, size: b.size}))}));
  const d = new Date(), name = `mon-dressing-${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}.dressing`;
  const f = new File([new Uint32Array([head.length]), head, ...bl.map(x => x[1])], name, {type: 'application/octet-stream'});
  if (/iPhone|iPad|Android/.test(navigator.userAgent) && navigator.canShare?.({files: [f]})) {
    try { return await navigator.share({files: [f]}); } catch (e) { if (e.name === 'AbortError') return; }
  }
  const a = document.createElement('a'); a.href = URL.createObjectURL(f); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}
async function restore(f) {
  const n = new Uint32Array(await f.slice(0, 4).arrayBuffer())[0]; if (!n || n > f.size) throw Error('fichier');
  const h = JSON.parse(await f.slice(4, 4 + n).text()); if (h.v !== 1 || !h.docs) throw Error('fichier');
  let at = 4 + n; const bl = []; for (const b of h.blobs) { bl.push([b.id, new Blob([await f.slice(at, at + b.size).arrayBuffer()], {type: b.type})]); at += b.size; }
  if (at !== f.size) throw Error('fichier incomplet');
  await tx((d, s) => { for (const [id, b] of bl) s.put(b, id); for (const k in h.docs) d.put(h.docs[k], k); });
  location.reload();
}
addEventListener('DOMContentLoaded', () => {
  const $ = i => document.getElementById(i), say = t => $('bk').textContent = t;
  $('bSave').onclick = () => save().catch(() => say('La sauvegarde a échoué. Réessayez.'));
  $('bLoad').onclick = () => $('bFile').click();
  $('bFile').onchange = e => { const f = e.target.files[0]; if (f) restore(f).catch(() => say("Ce fichier n'est pas une sauvegarde complète de Mon dressing. Rien n'a été changé.")); };
  $('inst').hidden = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true || !/iPhone|iPad|Android/.test(navigator.userAgent);
});
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');
}
