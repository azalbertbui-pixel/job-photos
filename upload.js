const $ = id => document.getElementById(id);
const jobId = new URLSearchParams(location.search).get('j') || '';
// Every photo on the page, oldest first. A photo's state goes:
// preparing > ready (can be removed) > waiting > uploading > done, or paused / failed
const photos = [];
const RETRY_SECONDS = [2, 5, 15, 30, 60];
const MAX_AT_ONCE = 2;

/* ---------- Waiting photos are kept on the phone until Drive has them ---------- */

const db = new Promise(resolve => {
  try {
    const open = indexedDB.open('job-photos', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('waiting', { keyPath: 'photoId' });
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => resolve(null);
  } catch { resolve(null); }
});

async function store(mode, run) {
  const database = await db;
  if (!database) throw new Error('No storage');
  return new Promise((resolve, reject) => {
    const tx = database.transaction('waiting', mode);
    const request = run(tx.objectStore('waiting'));
    tx.oncomplete = () => resolve(request.result);
    tx.onerror = tx.onabort = () => reject(tx.error);
  });
}

/* ---------- Upload queue ---------- */

const FIELDS = ['photoId', 'jobId', 'created', 'person', 'day', 'time', 'blob', 'thumb', 'sent'];
const newId = () => [...crypto.getRandomValues(new Uint8Array(10))].map(b => b.toString(16).padStart(2, '0')).join('');

// If the browser blocks storage (private mode), the photo still uploads from memory.
const keep = photo => store('readwrite', s => s.put(Object.fromEntries(FIELDS.map(f => [f, photo[f]])))).catch(() => {});
const forget = photo => store('readwrite', s => s.delete(photo.photoId)).catch(() => {});

function addPhoto(photo) {
  photo.tries = 0;
  photos.push(photo);
  render();
  return photo;
}

// The photo is stamped and can now be checked, removed or uploaded.
async function makeReady(photo, details) {
  Object.assign(photo, details, { jobId, created: Date.now(), photoId: newId(), sent: false, state: 'ready' });
  render();
  await keep(photo);
}

$('upload').onclick = () => {
  for (const photo of photos.filter(p => p.state === 'ready')) {
    photo.sent = true;
    photo.state = 'waiting';
    keep(photo);
  }
  clearUndo();
  render();
  pump();
};

function pump() {
  while (photos.filter(p => p.state === 'uploading').length < MAX_AT_ONCE) {
    const next = photos.find(p => p.state === 'waiting');
    if (!next) return;
    send(next);
  }
}

async function send(photo) {
  photo.state = 'uploading';
  render();
  try {
    const data = await toBase64(photo.blob);
    const { photoId, person, day, time } = photo;
    await api('upload', { jobId, photoId, person, day, time, data }, 180000);
    photo.state = 'done';
    photo.blob = null;
    forget(photo);
  } catch (err) {
    if (err.code && err.code !== 'NETWORK' && err.code !== 'RETRY') {
      photo.state = 'failed';
      photo.error = err.message;
    } else {
      photo.state = 'paused';
      const wait = RETRY_SECONDS[Math.min(photo.tries++, RETRY_SECONDS.length - 1)];
      photo.timer = setTimeout(() => resume(photo), wait * 1000);
    }
  }
  render();
  pump();
  announce();
}

function resume(photo) {
  clearTimeout(photo.timer);
  photo.state = 'waiting';
  photo.told = false;
  render();
  pump();
}
addEventListener('online', () => photos.filter(p => p.state === 'paused').forEach(resume));

function toBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result.split(',')[1]);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

/* ---------- Remove and undo ---------- */

let removed = null; // { photo, index } of the last removal, until Undo is no longer offered

function removePhoto(photo) {
  clearUndo();
  const index = photos.indexOf(photo);
  photos.splice(index, 1);
  photo.tile.remove();
  if (photo.photoId) {
    forget(photo);
    removed = { photo, index, timer: setTimeout(() => { clearUndo(); render(); }, 8000) };
  }
  render();
}

function clearUndo() {
  if (removed) clearTimeout(removed.timer);
  removed = null;
}

$('undo').onclick = () => {
  const { photo, index } = removed;
  clearUndo();
  photos.splice(index, 0, photo);
  keep(photo);
  render();
};

let viewing = null;
function view(photo) {
  if (!photo.blob) return;
  viewing = photo;
  $('viewerImage').src = URL.createObjectURL(photo.blob);
  $('viewerRemove').hidden = !canRemove(photo);
  $('viewerClose').textContent = canRemove(photo) ? 'Keep photo' : 'Close';
  $('viewer').showModal();
}
$('viewerClose').onclick = () => $('viewer').close();
$('viewerRemove').onclick = () => {
  const photo = viewing;
  $('viewer').close();
  if (canRemove(photo)) removePhoto(photo);
};
$('viewer').onclose = () => {
  URL.revokeObjectURL($('viewerImage').src);
  $('viewerImage').removeAttribute('src');
  viewing = null;
  announce();
};

/* ---------- Photo tiles and progress ---------- */

const LABELS = {
  preparing: 'Preparing…', ready: '', waiting: 'Waiting…', uploading: 'Uploading…',
  paused: 'No signal, will retry', failed: 'Not sent', done: '✓ Uploaded',
};
const SENDING = ['waiting', 'uploading', 'paused'];
const canRemove = photo => ['ready', 'failed'].includes(photo.state);
const plural = n => `${n} ${n === 1 ? 'photo' : 'photos'}`;

function makeTile(photo) {
  const make = (tag, props) => Object.assign(document.createElement(tag), props);
  photo.tile = make('li', {});
  photo.open = make('button', { className: 'open', onclick: () => view(photo) });
  photo.img = make('img', { alt: '' });
  photo.open.append(photo.img);
  photo.label = make('span', {});
  photo.cross = make('button', { className: 'cross', textContent: '×', onclick: () => removePhoto(photo) });
  photo.retry = make('button', { className: 'retry', textContent: 'Retry', onclick: () => resume(photo) });
  photo.tile.append(photo.open, photo.label, photo.cross, photo.retry);
}

function render() {
  const current = photos.filter(p => !p.finished), finished = photos.filter(p => p.finished);
  const count = (...states) => current.filter(p => states.includes(p.state)).length;
  const ready = count('ready'), preparing = count('preparing'), sending = count(...SENDING), done = count('done');

  current.forEach((photo, i) => {
    if (!photo.tile) makeTile(photo);
    if ($('photos').children[i] !== photo.tile) $('photos').insertBefore(photo.tile, $('photos').children[i] || null);
    if (photo.thumb && !photo.img.src) photo.img.src = photo.thumb;
    photo.open.setAttribute('aria-label', `View photo ${i + 1}`);
    photo.open.disabled = !photo.blob;
    photo.cross.setAttribute('aria-label', `Remove photo ${i + 1}`);
    photo.cross.hidden = !canRemove(photo);
    photo.retry.hidden = !(photo.state === 'paused' || (photo.state === 'failed' && photo.blob));
    photo.label.textContent = LABELS[photo.state];
    photo.label.className = `state ${photo.state}`;
  });

  $('uploads').hidden = !current.length;
  $('uploadsTitle').textContent = sending ? 'Uploading your photos' : 'Check your photos';
  $('uploadsHelp').hidden = !ready;
  const problems = [...new Set(current.filter(p => p.state === 'failed').map(p => p.error))].join(' ');
  $('problems').hidden = !problems;
  $('problems').textContent = problems;

  $('removed').hidden = !removed;
  $('sending').hidden = !sending;
  if (sending) {
    const text = `${done} of ${done + sending} uploaded. Keep this page open.`;
    if ($('progressText').textContent !== text) $('progressText').textContent = text;
    $('progress').max = done + sending;
    $('progress').value = done;
  }
  $('upload').hidden = !ready && !preparing;
  $('upload').disabled = preparing > 0;
  $('upload').textContent = preparing ? `Preparing ${plural(preparing)}…` : `Upload ${sending ? `${ready} more` : plural(ready)}`;
  $('bar').hidden = !(ready || preparing || sending || removed);

  $('finished').hidden = !finished.length;
  $('finishedText').textContent = `✓ ${plural(finished.length)} uploaded.${current.length ? '' : ' You can close this page.'}`;

  if (!$('camera').hidden && !$('shutter').disabled) {
    $('cameraNote').textContent = ready + preparing ? `${plural(ready + preparing)} taken. Tap Done to check and upload.` : '';
  }
}

// Once nothing is left to send, say so. Waits until the camera or photo viewer is closed.
function announce() {
  const current = photos.filter(p => !p.finished);
  if (current.some(p => SENDING.includes(p.state))) return;
  if (!$('camera').hidden || $('viewer').open || $('result').open) return;
  const done = current.filter(p => p.state === 'done');
  const failed = current.filter(p => p.state === 'failed' && p.sent && !p.told);
  if (!done.length && !failed.length) return;

  const unsent = current.filter(p => ['ready', 'preparing'].includes(p.state)).length;
  const problem = current.filter(p => p.state === 'failed' && p.sent).length;
  $('resultMark').hidden = problem > 0;
  $('resultTitle').textContent = problem ? `${plural(problem)} did not upload`
    : unsent ? `${plural(done.length)} uploaded`
    : done.length === 1 ? 'Your photo is uploaded' : done.length === 2 ? 'Both photos are uploaded' : `All ${done.length} photos are uploaded`;
  $('resultText').textContent = problem
    ? `${done.length ? `${plural(done.length)} uploaded. ` : ''}${current.find(p => p.state === 'failed' && p.sent).error} You can retry or remove what is left.`
    : unsent ? `You still have ${plural(unsent)} to check and upload.`
    : 'You can close this page now.';
  $('resultClose').textContent = problem || unsent ? 'Check photos' : 'Add more photos';

  failed.forEach(p => { p.told = true; });
  for (const photo of done) {
    photo.finished = true;
    $('finishedPhotos').prepend(photo.tile);
  }
  render();
  $('result').showModal();
}
$('resultClose').onclick = () => {
  $('result').close();
  if (photos.some(p => !p.finished)) showPhotos(); else scrollTo(0, 0);
};
$('result').onclose = announce;

addEventListener('beforeunload', event => {
  if (photos.some(p => ['preparing', 'ready', ...SENDING].includes(p.state))) event.preventDefault();
});

/* ---------- Name ---------- */

const NAME_KEY = 'job-photos-name';
try { $('person').value = localStorage.getItem(NAME_KEY) || ''; } catch {}
$('person').oninput = () => {
  $('personHelp').className = 'muted small';
  $('personHelp').textContent = 'Your name, the date and the time are stamped on each photo.';
};

function personName() {
  const name = $('person').value.replace(/\s+/g, ' ').trim();
  if (!name) {
    $('personHelp').className = 'error small';
    $('personHelp').textContent = 'Enter your name first.';
    $('person').focus();
    return null;
  }
  try { localStorage.setItem(NAME_KEY, name); } catch {}
  return name;
}

/* ---------- Camera roll ---------- */

$('choose').onclick = () => personName() && $('library').click();

// One at a time, because several full-size photos in memory can crash a phone browser.
let preparing = Promise.resolve();
$('library').onchange = $('phoneCamera').onchange = event => {
  const files = [...event.target.files], person = personName();
  event.target.value = '';
  if (!person) return;
  for (const file of files) {
    const photo = addPhoto({ state: 'preparing' });
    preparing = preparing.then(async () => {
      try {
        await makeReady(photo, await photoFromFile(file, person));
      } catch (err) {
        photo.state = 'failed';
        photo.error = `${file.name}: ${err.message}`;
        render();
      }
    });
  }
  showPhotos();
};

function showPhotos() {
  if (!$('uploads').hidden) $('uploads').scrollIntoView({ block: 'start' });
}

/* ---------- In-app camera: frames go straight to the page, never to the camera roll ---------- */

let stream = null, cameraPerson = '', cameraRequest = 0;

async function startCamera() {
  const request = ++cameraRequest;
  $('shutter').disabled = true;
  $('cameraNote').textContent = 'Starting camera…';
  try {
    if (!navigator.mediaDevices) throw new Error('unsupported');
    const opened = await navigator.mediaDevices.getUserMedia({
      audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 3840 }, height: { ideal: 2160 } },
    });
    // The person may have tapped Done while the permission question was showing.
    if (request !== cameraRequest) return opened.getTracks().forEach(t => t.stop());
    stream = opened;
    $('video').srcObject = stream;
    await $('video').play();
    const track = stream.getVideoTracks()[0];
    $('torch').hidden = !(track.getCapabilities && track.getCapabilities().torch);
    $('torch').setAttribute('aria-pressed', 'false');
    $('shutter').disabled = false;
    $('cameraNote').textContent = '';
    render();
  } catch (err) {
    if (request !== cameraRequest) return;
    stopCamera();
    const note = $('cameraNote');
    note.textContent = err.name === 'NotAllowedError'
      ? 'Camera access is blocked. Allow it in your browser settings, or use your phone\'s camera app, which may also save to the camera roll.'
      : 'The in-app camera is not available here. Your phone\'s camera app works too, but may also save to the camera roll.';
    const link = document.createElement('button');
    link.textContent = 'Use phone camera';
    link.onclick = () => { closeCamera(); $('phoneCamera').click(); };
    note.append(document.createElement('br'), link);
  }
}

function stopCamera() {
  cameraRequest++;
  if (stream) stream.getTracks().forEach(t => t.stop());
  stream = null;
  $('video').srcObject = null;
  $('shutter').disabled = true;
  $('torch').hidden = true;
}

function closeCamera() {
  stopCamera();
  $('camera').hidden = true;
  $('openCamera').focus({ preventScroll: true });
  if (photos.some(p => ['ready', 'preparing'].includes(p.state))) showPhotos();
  announce();
}

$('openCamera').onclick = () => {
  cameraPerson = personName();
  if (!cameraPerson) return;
  $('camera').hidden = false;
  $('closeCamera').focus();
  startCamera();
};
$('closeCamera').onclick = closeCamera;
addEventListener('keydown', e => { if (e.key === 'Escape' && !$('camera').hidden) closeCamera(); });

$('shutter').onclick = async () => {
  const video = $('video');
  if (!video.videoWidth) return;
  const frame = drawScaled(video, video.videoWidth, video.videoHeight);
  $('camera').classList.add('flash');
  setTimeout(() => $('camera').classList.remove('flash'), 120);
  // Listed straight away, so Upload waits for it even if Done is tapped at once
  const photo = addPhoto({ state: 'preparing' });
  try {
    await makeReady(photo, await finishPhoto(frame, cameraPerson, new Date(), true));
  } catch (err) {
    photo.state = 'failed';
    photo.error = err.message;
    render();
    $('cameraNote').textContent = err.message;
  }
};

$('torch').onclick = async () => {
  const on = $('torch').getAttribute('aria-pressed') !== 'true';
  try {
    await stream.getVideoTracks()[0].applyConstraints({ advanced: [{ torch: on }] });
    $('torch').setAttribute('aria-pressed', on);
    $('torch').textContent = on ? 'Light off' : 'Light';
  } catch { $('torch').hidden = true; }
};

// Phones cut the camera when the screen locks, so restart it on return.
document.addEventListener('visibilitychange', () => {
  if ($('camera').hidden) return;
  if (document.hidden) stopCamera(); else startCamera();
});

/* ---------- Open the job ---------- */

function showMessage(title, text, canRetry) {
  $('messageTitle').textContent = title;
  $('messageText').textContent = text;
  $('reload').hidden = !canRetry;
}
$('reload').onclick = () => location.reload();

(async () => {
  if (!jobId) return showMessage('Scan a job QR code', 'Each job has its own code. Scan the one for your job to add photos.');
  try {
    const job = await api('getJob', { jobId });
    if (!job.active) return showMessage(job.name, 'This job is no longer accepting photos.');
    document.title = `${job.name} photos`;
    $('jobName').textContent = job.name;
    $('message').hidden = true;
    $('app').hidden = false;
    // Bring back anything left over from last time. Photos already sent off carry on uploading.
    const left = await store('readonly', s => s.getAll()).catch(() => []);
    left.filter(p => p.jobId === jobId).sort((a, b) => a.created - b.created).forEach(p => addPhoto({ ...p, state: p.sent === false ? 'ready' : 'waiting' }));
    pump();
  } catch (err) {
    const canRetry = err.code === 'NETWORK' || err.code === 'RETRY';
    showMessage(canRetry ? 'Could not open the job' : 'This link did not work', err.message, canRetry);
  }
})();
