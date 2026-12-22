// Sends a request to the Google script. Throws an Error with a .code.
// NETWORK and RETRY are worth trying again; every other code is final.
async function api(action, payload = {}, timeoutMs = 60000) {
  const fail = (code, message) => { throw Object.assign(new Error(message), { code }); };
  if (!window.API_URL) fail('NOT_SET_UP', 'The app is not connected to Google Drive yet. Add the script address to config.js.');

  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), timeoutMs);
  let text;
  try {
    // A plain-text body keeps this a "simple" request, which Apps Script requires.
    const res = await fetch(window.API_URL, {
      method: 'POST', body: JSON.stringify({ ...payload, action }), signal: abort.signal,
    });
    text = await res.text();
  } catch {
    fail('NETWORK', 'No connection. Check your signal and try again.');
  } finally {
    clearTimeout(timer);
  }
  let reply;
  try { reply = JSON.parse(text); } catch { fail('RETRY', 'Google did not accept the request. Try again in a moment.'); }
  if (!reply.ok) fail(reply.code, reply.error);
  return reply.data;
}
