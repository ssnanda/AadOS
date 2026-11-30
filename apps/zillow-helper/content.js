// Runs only on Zillow Rental Manager inquiry-contact pages. Waits for the page to render the contact, then sends
// name/phone/email to AadOS (via background.js). Reads only what the page shows you; changes nothing on Zillow.
(() => {
  const PHONE = /\(?\b\d{3}\)?[-.\s]\d{3}[-.\s]\d{4}\b/;
  const EMAIL = /[\w.+'-]+@[\w-]+(\.[\w-]+)+/g;
  const read = () => {
    const text = document.body ? document.body.innerText : '';
    const tel = document.querySelector('a[href^="tel:"]');
    const phone = (tel && tel.getAttribute('href').replace(/^tel:/, '')) || (text.match(PHONE) || [''])[0];
    const mail = document.querySelector('a[href^="mailto:"]');
    const email = (mail && mail.getAttribute('href').replace(/^mailto:/, '').split('?')[0]) || ((text.match(EMAIL) || []).find((e) => !/zillow|trulia|hotpads/i.test(e)) || '');
    // The name is the line after the "Contact" heading.
    const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
    const at = lines.findIndex((l) => /^contact$/i.test(l));
    const name = at >= 0 && lines[at + 1] && !PHONE.test(lines[at + 1]) ? lines[at + 1] : '';
    return { phone, email, name };
  };
  const badge = (msg, ok) => {
    const el = document.createElement('div');
    el.textContent = msg;
    el.style.cssText = `position:fixed;right:16px;bottom:16px;z-index:2147483647;padding:10px 14px;border-radius:10px;font:600 13px system-ui;color:#fff;background:${ok ? '#1e7a47' : '#a5414d'};box-shadow:0 6px 20px #0003`;
    document.body.appendChild(el);
    setTimeout(() => el.remove(), 6000);
  };
  let sent = false;
  const trySend = () => {
    if (sent) return true;
    const c = read();
    if (!c.phone && !c.email) return false;
    sent = true;
    chrome.runtime.sendMessage({ type: 'aados-contact', url: location.href, ...c }, (r) => {
      if (chrome.runtime.lastError) return badge('AadOS helper: ' + chrome.runtime.lastError.message, false);
      const aj = r && r.ok ? (r.ajopsUpdated ? ` · AJOps updated` : r.ajopsError ? ` · AJOps: ${r.ajopsError}` : '') : '';
      badge(r && r.ok ? (r.matched ? `Sent to AadOS ✓ (${r.matched} lead email${r.matched === 1 ? '' : 's'})${aj}` : 'AadOS: no matching lead email found') : 'AadOS: ' + ((r && r.error) || 'failed'), Boolean(r && r.ok && r.matched && !r.ajopsError));
    });
    return true;
  };
  if (trySend()) return;
  const obs = new MutationObserver(() => { if (trySend()) obs.disconnect(); });
  obs.observe(document.documentElement, { childList: true, subtree: true, characterData: true });
  setTimeout(() => obs.disconnect(), 20000);
})();
