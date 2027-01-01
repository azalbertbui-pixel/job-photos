const $ = id => document.getElementById(id);
let password = '', jobs = [], editing = null;

const ask = (action, payload) => api(action, { ...payload, password });
const jobLink = job => new URL('./?j=' + job.id, location.href).href;
const folderLink = job => 'https://drive.google.com/drive/folders/' + job.folderId;

function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}

function drawQr(text, cell) {
  const code = makeQr(text), quiet = 4, canvas = el('canvas');
  canvas.width = canvas.height = (code.length + quiet * 2) * cell;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = '#000';
  code.forEach((row, y) => row.forEach((dark, x) => dark && ctx.fillRect((x + quiet) * cell, (y + quiet) * cell, cell, cell)));
  return canvas;
}

// The downloaded picture includes the job name, so codes don't get mixed up.
function labeledQr(job) {
  const qr = drawQr(jobLink(job), 20), out = el('canvas'), ctx = out.getContext('2d');
  out.width = qr.width; out.height = qr.height + 90;
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, out.width, out.height);
  ctx.drawImage(qr, 0, 0);
  ctx.fillStyle = '#000'; ctx.textAlign = 'center';
  let size = 52;
  const font = () => { ctx.font = `600 ${size}px system-ui, sans-serif`; };
  font();
  const width = ctx.measureText(job.name).width, room = out.width - 80;
  if (width > room) { size *= room / width; font(); }
  ctx.fillText(job.name, out.width / 2, qr.height + 20);
  return out;
}

// A finished job is filed under Archived. The script stores this as active: false,
// which also stops its QR code from accepting photos.
function render() {
  const active = jobs.filter(j => j.active), archived = jobs.filter(j => !j.active);
  $('activeTitle').textContent = `Active jobs (${active.length})`;
  $('jobs').replaceChildren(...(active.length ? active.map(activeCard)
    : [el('p', { className: 'muted', textContent: 'No active jobs. Create one above to get its QR code.' })]));
  $('archive').hidden = !archived.length;
  $('archiveTitle').textContent = `Archived jobs (${archived.length})`;
  $('archivedJobs').replaceChildren(...archived.map(archivedCard));
}

// Buttons for one job, which share a line for showing errors
function controls() {
  const error = el('p', { className: 'error', role: 'alert' });
  const button = (text, run, className = '') => {
    const b = el('button', { type: 'button', textContent: text, className });
    b.onclick = async () => {
      b.disabled = true; error.textContent = ''; $('listNote').textContent = '';
      try { await run(b); } catch (err) { error.textContent = err.message; }
      b.disabled = false;
    };
    return b;
  };
  return { error, button };
}

const folderLine = (text, job) => el('p', { className: 'small' }, text,
  el('a', { href: folderLink(job), target: '_blank', rel: 'noopener', textContent: job.folderName }));

function activeCard(job) {
  const { error, button } = controls();
  const qr = drawQr(jobLink(job), 6);
  qr.setAttribute('role', 'img');
  qr.setAttribute('aria-label', `QR code for ${job.name}`);

  return el('section', { className: 'panel job' }, qr, el('div', {},
    el('h3', { textContent: job.name }),
    folderLine('Accepting photos. Saves to ', job),
    el('div', { className: 'row' },
      button('Print sign', () => printSign(job)),
      button('Download QR', () => {
        el('a', { href: labeledQr(job).toDataURL('image/png'), download: `QR ${job.name.replace(/[^\w -]/g, '')}.png` }).click();
      }),
      button('Copy link', async b => {
        await navigator.clipboard.writeText(jobLink(job));
        b.textContent = 'Copied'; setTimeout(() => { b.textContent = 'Copy link'; }, 1500);
      }),
      button('Edit', () => edit(job)),
      button('Archive', () => setActive(job, false))),
    error));
}

function archivedCard(job) {
  const { error, button } = controls();
  return el('section', { className: 'panel archived' },
    el('div', {}, el('h3', { textContent: job.name }), folderLine('Photos in ', job)),
    el('div', { className: 'row' },
      button('Restore', () => setActive(job, true)),
      button('Remove', () => remove(job), 'danger')),
    error);
}

async function setActive(job, active) {
  const saved = await ask('setActive', { jobId: job.id, active });
  if (editing === job.id) edit(null);
  replaceJob(saved);
  $('listNote').textContent = active
    ? `${job.name} is active again. Its QR code works.`
    : `${job.name} is archived. Its QR code no longer accepts photos.`;
}

async function remove(job) {
  if (!confirm(`Remove "${job.name}"? Its QR code will stop working for good. Photos already in Drive stay there.`)) return;
  await ask('removeJob', { jobId: job.id });
  jobs = jobs.filter(j => j.id !== job.id);
  render();
}

function replaceJob(job) {
  const at = jobs.findIndex(j => j.id === job.id);
  if (at < 0) jobs.unshift(job); else jobs[at] = job;
  render();
}

async function printSign(job) {
  const img = $('sign').querySelector('img');
  $('sign').querySelector('h1').textContent = job.name;
  img.src = drawQr(jobLink(job), 20).toDataURL('image/png');
  await img.decode();
  document.body.classList.add('printing');
  print();
}
addEventListener('afterprint', () => document.body.classList.remove('printing'));

function edit(job) {
  editing = job ? job.id : null;
  $('formTitle').textContent = job ? 'Edit job' : 'New job';
  $('save').textContent = job ? 'Save changes' : 'Create job';
  $('cancel').hidden = !job;
  $('formError').textContent = '';
  $('name').value = job ? job.name : '';
  $('folder').value = job ? folderLink(job) : '';
  if (job) { $('jobForm').scrollIntoView(); $('name').focus({ preventScroll: true }); }
}
$('cancel').onclick = () => edit(null);

$('jobForm').onsubmit = async event => {
  event.preventDefault();
  $('formError').textContent = '';
  $('save').disabled = true;
  $('save').textContent = 'Checking folder…';
  try {
    replaceJob(await ask('saveJob', { jobId: editing, name: $('name').value, folderUrl: $('folder').value }));
    edit(null);
  } catch (err) {
    $('formError').textContent = err.message;
    $('save').textContent = editing ? 'Save changes' : 'Create job';
  }
  $('save').disabled = false;
};

$('login').onsubmit = async event => {
  event.preventDefault();
  const button = $('login').querySelector('button');
  button.disabled = true;
  $('loginError').textContent = '';
  password = $('password').value;
  try {
    jobs = await ask('listJobs');
    $('login').hidden = true;
    $('admin').hidden = false;
    $('password').value = '';
    render();
  } catch (err) {
    $('loginError').textContent = err.message;
  }
  button.disabled = false;
};
