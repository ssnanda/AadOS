// Shared by the email readers (EmailViewer and the shared mailboxes) when they build the sandboxed iframe document.

// Pictures shrink to fit and keep their shape. An image sized only by its height attribute keeps that height;
// height:auto there would blow a 2x logo up to its natural size.
export const EMAIL_IMG_CSS = 'img{max-width:100%;object-fit:contain}img:not([height]),img[width],img[style*="width"]{height:auto}';

// Comments, tags (a quoted attribute may contain ">"), or a run of text.
const TOKEN = /<!--[\s\S]*?-->|<[a-z/!?](?:"[^"]*"|'[^']*'|[^'">])*>|<[^>]*>|[^<]+|</gi;
// Text is still HTML-escaped, so a URL may contain &amp; but ends at an escaped quote, bracket or space.
const URL_RE = /(?<![\w@/.-])(?:https?:\/\/|www\.)(?:(?!&(?:quot|apos|lt|gt|nbsp|#0*(?:34|39|60|62|160)|#x0*(?:22|27|3c|3e|a0));)[^\s<>"'\u200b-\u200d\ufeff])+/gi;
const SKIP = new Set(['a', 'style', 'script', 'title', 'textarea', 'button']);

// Punctuation after a URL belongs to the sentence; a closing bracket only when it was opened inside the URL.
function trimUrl(url: string): string {
  for (;;) {
    const last = url.slice(-1);
    if (/[.,:!?*]/.test(last) || (last === ';' && !/&[a-z0-9#]+;$/i.test(url))) url = url.slice(0, -1);
    else if (last === ')' && url.split(')').length > url.split('(').length) url = url.slice(0, -1);
    else if (last === ']' && url.split(']').length > url.split('[').length) url = url.slice(0, -1);
    else return url;
  }
}

/** Turns bare web addresses in email HTML into links, as Gmail does. Existing links and tags are left alone. */
export function linkify(html: string): string {
  let skip = ''; // the open element whose text must not be linked
  return html.replace(TOKEN, (token) => {
    if (token[0] === '<') {
      const tag = token.match(/^<(\/?)([a-z][a-z0-9]*)/i), name = tag?.[2].toLowerCase() || '';
      if (skip) { if (tag?.[1] && name === skip) skip = ''; }
      else if (tag && !tag[1] && SKIP.has(name)) skip = name;
      return token;
    }
    if (skip) return token;
    return token.replace(URL_RE, (match) => {
      const url = trimUrl(match);
      if (!/^(?:https?:\/\/|www\.)[^\s/]/i.test(url)) return match;
      return `<a href="${/^www\./i.test(url) ? 'https://' : ''}${url}" rel="noopener noreferrer">${url}</a>${match.slice(url.length)}`;
    });
  });
}
