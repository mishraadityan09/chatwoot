// FlightsMojo (FM-43): URLs in plain-text emails become clickable links.
//
// An email with no HTML part reaches the email bubble as text (run through
// `sanitizeTextForRender`, which only turns new lines into <br> and escapes
// stray < and >). vue-letter never adds links, so every URL in such an email
// showed as plain text. Most of them are supplier "task" mails in the
// IROP-Agency inbox (470 messages in the 9 Dec 2026 prod copy).
//
// This walks the text nodes and wraps each URL in an <a>. Rules:
// - only http(s), mailto and www. addresses. The URL finder (markdown-it's
//   linkify, the same one chat bubbles use) also matches bare words such as
//   "Ph.No" or "Mob.No" (.no is a country domain), so those are left out;
// - text already inside a link, or inside style/script, is not touched, and
//   neither is markup (e.g. an <img src="https://...">);
// - when nothing changes, the input string is returned as it is.
// vue-letter then sanitises the HTML, adds target="_blank" and
// rel="noopener noreferrer" to every link, and drops any other scheme.

import MarkdownIt from 'markdown-it';

const LINK_SCHEMAS = ['http:', 'https:', 'mailto:'];
const SKIP_PARENTS = 'a, style, script, textarea, title';

let finder;
const urlFinder = () => {
  if (!finder) {
    finder = new MarkdownIt().linkify;
    finder.set({ fuzzyEmail: false });
  }
  return finder;
};

const isWanted = match =>
  LINK_SCHEMAS.includes(match.schema.toLowerCase()) ||
  (match.schema === '' && /^www\./i.test(match.raw));

const linkMatches = text => (urlFinder().match(text) || []).filter(isWanted);

/**
 * Wraps the URLs found in the text of an HTML string in <a href> links.
 * @param {string} html - HTML of a plain-text email (sanitizeTextForRender output)
 * @returns {string} the same HTML with its URLs linked
 */
export const linkifyEmailHtml = html => {
  if (!html || typeof html !== 'string' || !urlFinder().pretest(html)) {
    return html;
  }

  const doc = new DOMParser().parseFromString(html, 'text/html');
  const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
  const textNodes = [];
  while (walker.nextNode()) textNodes.push(walker.currentNode);

  let changed = false;
  textNodes.forEach(node => {
    if (node.parentElement?.closest(SKIP_PARENTS)) return;
    const text = node.nodeValue;
    const matches = linkMatches(text);
    if (!matches.length) return;

    const fragment = doc.createDocumentFragment();
    let last = 0;
    matches.forEach(match => {
      fragment.append(text.slice(last, match.index));
      const link = doc.createElement('a');
      link.setAttribute('href', match.url);
      link.textContent = match.text;
      fragment.append(link);
      last = match.lastIndex;
    });
    fragment.append(text.slice(last));
    node.replaceWith(fragment);
    changed = true;
  });

  return changed ? doc.body.innerHTML : html;
};
