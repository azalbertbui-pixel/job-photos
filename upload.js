const $ = id => document.getElementById(id);
const jobId = new URLSearchParams(location.search).get('j') || '';
const photos = []; // everything shown in the list, oldest first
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

function addPhoto(photo) {
  photo.state ||= 'waiting';
  photo.tries = 0;
  photos.push(photo);
  render();
}

async function queuePhoto(details) {
  const photo = {
    ...details, jobId, created: Date.now(),
    photoId: [...crypto.getRandomValues(new Uint8Array(10))].map(b => b.toString(16).padStart(2, '0')).join(''),
  };
  // If the browser blocks storage (private mode), the photo still uploads from memory.
  await store('readwrite', s => s.put(photo)).catch(() => {});
  addPhoto(photo);
  pump();
}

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
    store('readwrite', s => s.delete(photoId)).catch(() => {});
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
}

function resume(photo) {
  clearTimeout(photo.timer);
  photo.state = 'waiting';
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

/* ---------- List ---------- */

const LABELS = {
  preparing: 'Preparing…', waiting: 'Waiting to upload', uploading: 'Uploading…',
  paused: 'No connection. Will retry.', done: 'Uploaded',
};

function render() {
  const count = state => photos.filter(p => p.state === state).length;
  const done = count('done'), failed = count('failed'), total = photos.length, left = total - done - failed;
  $('uploads').hidden = !total;
  let text = left ? `${done} of ${total} uploaded. Keep this page open.` : `${done} ${done === 1 ? 'photo' : 'photos'} uploaded.`;
  if (failed) text += ` ${failed} did not upload.`;
  if ($('summary').textContent !== text) $('summary').textContent = text;
  if (!$('camera').hidden && !$('shutter').disabled) $('cameraNote').textContent = total ? text : '';

  for (const photo of photos) {
    if (!photo.row) {
      photo.row = document.createElement('li');
      photo.img = document.createElement('img');
      photo.img.alt = '';
      photo.label = document.createElement('span');
      photo.retry = document.createElement('button');
      photo.retry.textContent = 'Retry';
      photo.retry.onclick = () => resume(photo);
      photo.row.append(photo.img, photo.label, photo.retry);
      $('photos').prepend(photo.row);
    }
    if (photo.thumb && !photo.img.src) photo.img.src = photo.thumb;
    photo.label.textContent = photo.state === 'failed' ? photo.error : LABELS[photo.state];
    photo.label.className = photo.state;
    photo.retry.hidden = !(photo.state === 'paused' || (photo.state === 'failed' && photo.blob));
  }
}

addEventListener('beforeunload', event => {
  if (photos.some(p => !['done', 'failed'].includes(p.state))) event.preventDefault();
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
    const placeholder = { state: 'preparing' };
    addPhoto(placeholder);
    preparing = preparing.then(async () => {
      try {
        const ready = await photoFromFile(file, person);
        photos.splice(photos.indexOf(placeholder), 1);
        placeholder.row.remove();
        await queuePhoto(ready);
      } catch (err) {
        placeholder.state = 'failed';
        placeholder.error = `${file.name}: ${err.message}`;
        render();
      }
    });
  }
};

/* ---------- In-app camera: frames go straight to the queue, never to the camera roll ---------- */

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
  $('openCamera').focus();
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
  try {
    await queuePhoto(await finishPhoto(frame, cameraPerson, new Date(), true));
  } catch (err) {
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
    // Finish anything left over from last time
    const left = await store('readonly', s => s.getAll()).catch(() => []);
    left.filter(p => p.jobId === jobId).sort((a, b) => a.created - b.created).forEach(addPhoto);
    pump();
  } catch (err) {
    const canRetry = err.code === 'NETWORK' || err.code === 'RETRY';
    showMessage(canRetry ? 'Could not open the job' : 'This link did not work', err.message, canRetry);
  }
})();
