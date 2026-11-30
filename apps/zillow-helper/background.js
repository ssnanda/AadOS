// Posts the contact to AadOS with the helper token (Settings → AJOps → Zillow helper). The AadOS URL and token are
// kept in chrome.storage.local on this computer only.
chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
  if (!msg || msg.type !== 'aados-contact') return;
  (async () => {
    const { aadosUrl, token } = await chrome.storage.local.get(['aadosUrl', 'token']);
    if (!aadosUrl || !token) return reply({ ok: false, error: 'Set the AadOS URL and token in the extension options.' });
    try {
      const res = await fetch(`${aadosUrl}/emails/leads/browser`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify({ url: msg.url, name: msg.name, phone: msg.phone, email: msg.email }) });
      const body = await res.json().catch(() => ({}));
      reply(res.ok ? { ok: true, matched: body.matched || 0, ajopsUpdated: body.ajopsUpdated || 0, ajopsError: body.ajopsError || '' } : { ok: false, error: body.error || `HTTP ${res.status}` });
    } catch (e) { reply({ ok: false, error: String(e && e.message || e) }); }
  })();
  return true; // async reply
});
