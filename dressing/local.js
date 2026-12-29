// Mon dressing, version téléphone : vêtements, photos et looks sont gardés dans ce téléphone (IndexedDB).
// Fournit à la page les mêmes fonctions de stockage que la version Claude. Rien n'est envoyé en ligne.
{
// Détourage sur l'appareil : MediaPipe Interactive Segmenter (Apache 2.0), modèle léger prévu pour les mobiles.
const VISION = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14';
const MODEL = 'https://storage.googleapis.com/mediapipe-models/interactive_segmenter/magic_touch/float32/1/magic_touch.tflite';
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
const wait = [], state = {}; let busy = false, engine;
window.cutState = id => state['vetements/' + id] || '';
const queue = p => { if (!wait.includes(p)) wait.push(p); state[p] = 'Détourage en cours…'; work(); };
const segmenter = () => engine ||= (async () => {
  const {FilesetResolver, InteractiveSegmenter} = await import(VISION + '/vision_bundle.mjs');
  return InteractiveSegmenter.createFromOptions(await FilesetResolver.forVisionTasks(VISION + '/wasm'), {baseOptions: {modelAssetPath: MODEL, delegate: 'CPU'}, outputConfidenceMasks: true, outputCategoryMask: false});
})().catch(e => { engine = null; throw e; });
async function picture(blob) { // <img> respecte l'orientation des photos d'iPhone
  const u = URL.createObjectURL(blob);
  try { const i = new Image(); await new Promise((y, n) => { i.onload = y; i.onerror = () => n(Error('photo illisible')); i.src = u; }); const k = Math.min(1, 1000 / Math.max(i.naturalWidth, i.naturalHeight)), c = document.createElement('canvas');
    c.width = Math.round(i.naturalWidth * k); c.height = Math.round(i.naturalHeight * k); c.getContext('2d', {willReadFrequently: true}).drawImage(i, 0, 0, c.width, c.height); return c;
  } finally { URL.revokeObjectURL(u); }
}
// Garde les grands morceaux d'un seul tenant, efface les miettes.
function clean(m, w, h) {
  const lab = new Int32Array(m.length), size = [0], todo = new Int32Array(m.length);
  for (let i = 0; i < m.length; i++) if (m[i] > .4 && !lab[i]) {
    const n = size.length; let top = 0, c = 0; todo[top++] = i; lab[i] = n;
    while (top) { const p = todo[--top], x = p % w; c++; for (const q of [x ? p - 1 : -1, x < w - 1 ? p + 1 : -1, p - w, p + w]) if (q >= 0 && q < m.length && m[q] > .4 && !lab[q]) { lab[q] = n; todo[top++] = q; } }
    size.push(c);
  }
  const big = size.reduce((a, b) => Math.max(a, b), 0);
  for (let i = 0; i < m.length; i++) if (lab[i] && size[lab[i]] < big * .08) m[i] = 0;
}
// Finition : depuis l'extérieur, retire les restes dont la couleur est bien plus fréquente dans le fond que dans le vêtement.
function peel(m, d, w, h) {
  const fg = new Float32Array(4096), bg = new Float32Array(4096), bin = i => (d[i * 4] >> 4) << 8 | (d[i * 4 + 1] >> 4) << 4 | d[i * 4 + 2] >> 4; let f = 0, b = 0;
  for (let i = 0; i < m.length; i++) if (m[i] > .9) { fg[bin(i)]++; f++; } else if (m[i] < .1) { bg[bin(i)]++; b++; }
  if (f < 500 || b < 500) return;
  const todo = new Int32Array(m.length), out = new Uint8Array(m.length); let top = 0, area = 0, cut = 0;
  for (let i = 0; i < m.length; i++) if (m[i] <= .35) { out[i] = 1; todo[top++] = i; } else area++;
  const isBg = i => { const k = bin(i), B = bg[k] / b, F = fg[k] / f; return B > 1e-4 && F < B * .15; };
  // Fond uni (photo de boutique) : un voile de la couleur du fond, là où le modèle hésite, est retiré aussi.
  const rim = []; for (let x = 0; x < w; x += 3) rim.push(x, (h - 1) * w + x); for (let y = 0; y < h; y += 3) rim.push(y * w, y * w + w - 1);
  const med = c => rim.map(i => d[i * 4 + c]).sort((a, b) => a - b)[rim.length >> 1], M = [med(0), med(1), med(2)], gap = i => Math.hypot(d[i * 4] - M[0], d[i * 4 + 1] - M[1], d[i * 4 + 2] - M[2]);
  const flat = rim.filter(i => gap(i) < 18).length > rim.length * .8, veil = i => flat && m[i] < .85 && gap(i) < 40;
  // Vêtement clair sur fond clair : les couleurs ne départagent plus rien, on garderait des trous. Le premier masque suffit.
  const in_ = []; for (let i = 0; i < m.length; i += 11) if (m[i] > .9) in_.push(i);
  const mid = c => in_.map(i => d[i * 4 + c]).sort((a, b) => a - b)[in_.length >> 1]; if (in_.length && Math.hypot(mid(0) - M[0], mid(1) - M[1], mid(2) - M[2]) < 32) return;
  while (top) { const p = todo[--top], x = p % w; for (const q of [x ? p - 1 : -1, x < w - 1 ? p + 1 : -1, p - w, p + w]) if (q >= 0 && q < m.length && !out[q] && (isBg(q) || veil(q))) { out[q] = 1; cut++; todo[top++] = q; } }
  if (cut > area * .4) return; // trop retiré : le vêtement ressemble au fond, on garde le premier masque
  const o = m.slice(); for (let i = 0; i < m.length; i++) if (out[i]) o[i] = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const i = y * w + x; let t = 0, n = 0; for (let Y = Math.max(0, y - 1); Y <= Math.min(h - 1, y + 1); Y++) for (let X = Math.max(0, x - 1); X <= Math.min(w - 1, x + 1); X++) { t += o[Y * w + X]; n++; } m[i] = t / n; }
}
async function cutout(blob, point) {
  const c = await picture(blob), seg = await segmenter(), w = c.width, h = c.height;
  const at = ([x, y]) => { const r = seg.segment(c, {keypoint: {x, y}}), m = r.confidenceMasks[0].getAsFloat32Array().slice(); r.confidenceMasks.forEach(z => z.close());
    let area = 0, edge = 0; for (let i = 0; i < m.length; i++) area += m[i]; for (let x = 0; x < w; x++) edge += m[x] + m[m.length - 1 - x]; for (let y = 0; y < h; y++) edge += m[y * w] + m[y * w + w - 1];
    return {m, area: area / m.length, edge: edge / (2 * (w + h))}; };
  let m;
  if (point) m = at(point).m;
  else { // plusieurs points près du centre ; un masque collé aux bords de la photo est le fond, pas le vêtement
    const all = [[.5, .5], [.5, .3], [.5, .7], [.36, .5], [.64, .5]].map(at), good = all.filter(a => a.edge < .35 && a.area > .02);
    if (!good.length) throw Error('vêtement non repéré'); // un repère tombé à côté donne un masque différent : on suit la majorité
    const iou = (a, b) => { let n = 0, u = 0; for (let i = 0; i < a.length; i += 7) { const p = a[i] > .5, q = b[i] > .5; if (p && q) n++; if (p || q) u++; } return u ? n / u : 0; };
    const vote = g => good.reduce((t, o) => t + iou(g.m, o.m), 0) - g.edge * 2, ref = good.reduce((a, b) => vote(b) > vote(a) + 1e-6 ? b : a);
    m = ref.m.slice(); const same = good.filter(g => iou(g.m, ref.m) > .8); for (let i = 0; i < m.length; i++) { let t = 0; for (const g of same) t += g.m[i]; m[i] = t / same.length; }
  }
  const x = c.getContext('2d'), px = x.getImageData(0, 0, w, h);
  peel(m, px.data, w, h); clean(m, w, h);
  let l = w, t = h, r = -1, b = -1;
  for (let i = 0; i < m.length; i++) { const a = Math.max(0, Math.min(255, (m[i] - .35) * 255 / .3)); px.data[i * 4 + 3] = a; if (a > 40) { const X = i % w, Y = (i - X) / w; if (X < l) l = X; if (X > r) r = X; if (Y < t) t = Y; if (Y > b) b = Y; } }
  if (r - l < 10 || b - t < 10) throw Error('vêtement non repéré');
  x.putImageData(px, 0, 0); const o = document.createElement('canvas'); o.width = r - l + 1; o.height = b - t + 1; o.getContext('2d').drawImage(c, l, t, o.width, o.height, 0, 0, o.width, o.height);
  const png = await new Promise((ok, no) => o.toBlob(z => z ? ok(z) : no(Error('image')), 'image/png'));
  c.width = c.height = o.width = o.height = 0; return png; // libère la mémoire tout de suite (limite d'iOS)
}
async function make(p, point) {
  const v = docs[p], blob = await req((await opening).transaction('blobs').objectStore('blobs').get(v.photo)), out = await cutout(blob, point);
  if (!docs[p]) return; const old = docs[p].img, {id} = await assets.upload(out); delete state[p]; await put(p, {...docs[p], img: id}); if (old) await assets.delete(old); fire('vetements'); return id;
}
async function work() {
  if (busy) return; busy = true;
  while (wait.length) {
    const p = wait.shift(), v = docs[p]; if (!v?.photo || v.img) continue;
    try { const id = await make(p), im = document.getElementById('fImg'); if (id && document.getElementById('dlg')?.dataset.id === p.slice(10)) im.src = urls[id]; }
    catch (e) { console.warn('Détourage impossible', p, e); state[p] = e?.name === 'QuotaExceededError' ? 'Stockage du téléphone plein' : navigator.onLine ? 'Fond à enlever : touchez, puis « Refaire »' : 'Fond à enlever : il faut du réseau la première fois'; fire('vetements'); }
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
  // Refaire la découpe : la photo d'origine revient, on touche le vêtement.
  const im = $('fImg'), note = t => $('rt').textContent = t, P = () => 'vetements/' + $('dlg').dataset.id; let aim = false;
  new MutationObserver(() => { aim = false; im.classList.remove('aim'); note(''); $('redo').hidden = !docs[P()]?.photo; }).observe($('dlg'), {attributes: true, attributeFilter: ['open']});
  $('redo').onclick = () => { aim = true; im.classList.add('aim'); im.src = urls[docs[P()].photo]; note('Touchez le milieu du vêtement sur la photo.'); };
  im.onclick = async e => {
    if (!aim) return; const b = im.getBoundingClientRect(), k = Math.min(b.width / im.naturalWidth, b.height / im.naturalHeight), w = im.naturalWidth * k, h = im.naturalHeight * k;
    const x = (e.clientX - b.left - (b.width - w) / 2) / w, y = (e.clientY - b.top - (b.height - h) / 2) / h; if (x < 0 || y < 0 || x > 1 || y > 1) return;
    aim = false; note('Découpe en cours…'); const p = P();
    try { const id = await make(p, [x, y]); if (P() === p) { im.src = urls[id]; im.classList.remove('aim'); note('C’est fait. Touchez « Refaire » si le résultat ne va pas.'); } }
    catch (err) { aim = true; note('La découpe a échoué (' + String(err?.message || err).slice(0, 80) + '). Touchez un autre endroit du vêtement.'); }
  };
  $('inst').hidden = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true || !/iPhone|iPad|Android/.test(navigator.userAgent);
});
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');
}
