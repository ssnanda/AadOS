const $ = (id) => document.getElementById(id);
chrome.storage.local.get(['aadosUrl', 'token']).then((v) => { $('url').value = v.aadosUrl || ''; $('token').value = v.token || ''; });
$('save').onclick = async () => {
  const url = $('url').value.trim().replace(/\/+$/, ''), token = $('token').value.trim();
  let origin;
  try { origin = new URL(url).origin; } catch { $('s').textContent = 'Enter a valid URL.'; return; }
  // Ask Chrome for access to the AadOS site only (needed to post the contact).
  const granted = await chrome.permissions.request({ origins: [`${origin}/*`] });
  if (!granted) { $('s').textContent = 'Permission for the AadOS site was not granted.'; return; }
  await chrome.storage.local.set({ aadosUrl: origin, token });
  $('s').textContent = 'Saved.';
};
