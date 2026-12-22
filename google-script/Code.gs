/**
 * Job Photos: Google Drive backend.
 * Paste this whole file into a project at https://script.google.com (see README.md).
 *
 * The admin password is NOT in this file. It lives in
 * Project Settings > Script Properties, under the name ADMIN_PASSWORD.
 */
const MAX_PHOTO_BYTES = 15 * 1024 * 1024;
const MIN_PASSWORD_LENGTH = 10;

const ACTIONS = {
  getJob: getJob_,
  upload: upload_,
  listJobs: listJobs_,
  saveJob: saveJob_,
  setActive: setActive_,
  removeJob: removeJob_,
};

function doGet() {
  return ContentService.createTextOutput('Job Photos backend is running.');
}

function doPost(e) {
  let result;
  try {
    const req = JSON.parse(e.postData.contents);
    if (!Object.prototype.hasOwnProperty.call(ACTIONS, req.action)) fail_('BAD_REQUEST', 'Unknown request.');
    result = { ok: true, data: ACTIONS[req.action](req) };
  } catch (err) {
    if (!err.code) console.error(err && err.stack || err);
    result = err.code
      ? { ok: false, code: err.code, error: err.message }
      : { ok: false, code: 'RETRY', error: 'Google Drive had a problem. Try again.' };
  }
  return ContentService.createTextOutput(JSON.stringify(result)).setMimeType(ContentService.MimeType.JSON);
}

/* ---------- Used by anyone with a job link ---------- */

function getJob_(req) {
  const job = loadJob_(req.jobId);
  return { name: job.name, active: job.active };
}

function upload_(req) {
  const job = loadJob_(req.jobId);
  if (!job.active) fail_('JOB_CLOSED', 'This job is no longer accepting photos.');

  const person = cleanName_(req.person);
  if (!person) fail_('BAD_PHOTO', 'A name is required.');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(req.day) || !/^\d{2}-\d{2}-\d{2}$/.test(req.time) ||
      !/^[a-z0-9]{12,40}$/.test(req.photoId)) {
    fail_('BAD_PHOTO', 'The photo details were not valid.');
  }
  if (typeof req.data !== 'string' || !req.data || req.data.length > MAX_PHOTO_BYTES * 4 / 3 + 4) {
    fail_('BAD_PHOTO', 'That photo is empty or too large.');
  }
  let bytes;
  try { bytes = Utilities.base64Decode(req.data); } catch (err) { fail_('BAD_PHOTO', 'That photo could not be read.'); }
  // Only real JPEGs are accepted, so the link cannot be used to drop other files in Drive.
  if ((bytes[0] & 255) !== 0xff || (bytes[1] & 255) !== 0xd8 || (bytes[2] & 255) !== 0xff) {
    fail_('BAD_PHOTO', 'That file is not a photo.');
  }

  const folder = dayFolder_(openFolder_(job.folderId), req.day);
  const fileName = req.day + '_' + req.time + '_' + person.replace(/\s+/g, '-') + '_' + req.photoId.slice(0, 12) + '.jpg';
  // A phone that lost signal may resend a photo that already arrived. Don't save it twice.
  if (!firstLive_(folder.getFilesByName(fileName))) {
    folder.createFile(Utilities.newBlob(bytes, 'image/jpeg', fileName));
  }
  return { saved: true };
}

/* ---------- Admin only ---------- */

function listJobs_(req) {
  requireAdmin_(req);
  const all = PropertiesService.getScriptProperties().getProperties();
  return Object.keys(all)
    .filter(function (key) { return key.indexOf('job_') === 0; })
    .map(function (key) { return JSON.parse(all[key]); })
    .sort(function (a, b) { return b.created - a.created; });
}

/** Creates a job, or edits one when jobId is given. The QR code stays the same after an edit. */
function saveJob_(req) {
  requireAdmin_(req);
  const name = String(req.name || '').trim().slice(0, 100);
  if (!name) fail_('BAD_REQUEST', 'Enter a job name.');
  const folderId = folderIdFrom_(req.folderUrl);
  const existing = req.jobId ? loadJob_(req.jobId) : null;

  const folder = openFolder_(folderId);
  if (!existing || existing.folderId !== folderId) checkCanWrite_(folder);

  const job = existing || { id: Utilities.getUuid().replace(/-/g, ''), active: true, created: Date.now() };
  job.name = name;
  job.folderId = folderId;
  job.folderName = folder.getName();
  storeJob_(job);
  return job;
}

function setActive_(req) {
  requireAdmin_(req);
  const job = loadJob_(req.jobId);
  job.active = req.active === true;
  storeJob_(job);
  return job;
}

/** Removes the job from the app. Photos already in Drive are never touched. */
function removeJob_(req) {
  requireAdmin_(req);
  const job = loadJob_(req.jobId);
  PropertiesService.getScriptProperties().deleteProperty('job_' + job.id);
  return { removed: true };
}

/* ---------- Helpers ---------- */

function fail_(code, message) {
  const err = new Error(message);
  err.code = code;
  throw err;
}

function requireAdmin_(req) {
  const expected = PropertiesService.getScriptProperties().getProperty('ADMIN_PASSWORD') || '';
  if (expected.length < MIN_PASSWORD_LENGTH) {
    fail_('NOT_SET_UP', 'Add an ADMIN_PASSWORD of at least ' + MIN_PASSWORD_LENGTH + ' characters in the script\'s Script Properties.');
  }
  if (typeof req.password !== 'string' || hash_(req.password) !== hash_(expected)) {
    Utilities.sleep(1500); // slows down guessing
    fail_('BAD_PASSWORD', 'That password is not right.');
  }
}

function hash_(text) {
  return Utilities.base64Encode(Utilities.computeDigest(
    Utilities.DigestAlgorithm.SHA_256, text, Utilities.Charset.UTF_8));
}

function loadJob_(id) {
  const raw = /^[a-f0-9]{32}$/.test(id) && PropertiesService.getScriptProperties().getProperty('job_' + id);
  if (!raw) fail_('NOT_FOUND', 'This job link is not valid.');
  return JSON.parse(raw);
}

function storeJob_(job) {
  PropertiesService.getScriptProperties().setProperty('job_' + job.id, JSON.stringify(job));
}

function cleanName_(value) {
  return String(value || '').replace(/[\u0000-\u001f\u007f\/\\:*?"<>|]/g, '').replace(/\s+/g, ' ').trim().slice(0, 40);
}

function folderIdFrom_(link) {
  const text = String(link || '').trim();
  const match = text.match(/\/folders\/([\w-]{10,})/) || text.match(/[?&]id=([\w-]{10,})/) || text.match(/^([\w-]{20,})$/);
  if (!match) fail_('BAD_FOLDER', 'That is not a Google Drive folder link. In Drive, open the folder and copy the address.');
  return match[1];
}

function openFolder_(folderId) {
  let folder;
  try {
    folder = DriveApp.getFolderById(folderId);
    if (!folder.isTrashed()) return folder;
  } catch (err) {
    console.error(err);
  }
  fail_('BAD_FOLDER', 'The Drive folder could not be opened. Share it as Editor with the Google account that runs the script.');
}

function checkCanWrite_(folder) {
  let file;
  try {
    file = folder.createFile('Upload test (safe to delete).txt', 'Checking that photos can be saved here.');
  } catch (err) {
    fail_('BAD_FOLDER', 'The folder opened, but photos cannot be saved there. Share it as Editor with the Google account that runs the script.');
  }
  try { file.setTrashed(true); } catch (err) { console.error(err); }
}

function firstLive_(iterator) {
  while (iterator.hasNext()) {
    const item = iterator.next();
    if (!item.isTrashed()) return item;
  }
  return null;
}

function dayFolder_(parent, day) {
  const found = firstLive_(parent.getFoldersByName(day));
  if (found) return found;
  // Two photos arriving together must not create two folders for the same day.
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    return firstLive_(parent.getFoldersByName(day)) || parent.createFolder(day);
  } finally {
    lock.releaseLock();
  }
}
