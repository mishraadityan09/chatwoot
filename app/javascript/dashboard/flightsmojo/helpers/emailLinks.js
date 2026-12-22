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
//
// HTML emails (linkifyEmailDocument, 22 Dec 2026): some senders' mail
// programs leave a URL as plain text inside the HTML part (ticket #94274,
// Partner and Queries; 105 of the incoming mails of the 30 days to 21 Dec 2026
// in the prod copy). Same rules, but the whole document is kept: <head> with
// its <style>, <body> attributes and the doctype, so the email looks the same
// apart from the new links. An HTML email with nothing to link is untouched.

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

const parseIfLinkable = html => {
  if (!html || typeof html !== 'string' || !urlFinder().pretest(html)) {
    return null;
  }
  return new DOMParser().parseFromString(html, 'text/html');
};

// Wraps the URLs in the body's text nodes; returns whether anything changed.
const linkifyBody = doc => {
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

  return changed;
};

/**
 * Wraps the URLs found in the text of an HTML string in <a href> links.
 * @param {string} html - HTML of a plain-text email (sanitizeTextForRender output)
 * @returns {string} the same HTML with its URLs linked
 */
export const linkifyEmailHtml = html => {
  const doc = parseIfLinkable(html);
  return doc && linkifyBody(doc) ? doc.body.innerHTML : html;
};

/**
 * The same for the HTML part of an email, keeping the whole document.
 * @param {string} html - the email's HTML part, as it arrived
 * @returns {string} the document with its plain-text URLs linked, or the input
 *   itself when there is nothing to link
 */
export const linkifyEmailDocument = html => {
  const doc = parseIfLinkable(html);
  if (!doc || !linkifyBody(doc)) return html;

  const doctype = html.match(/^\s*<!doctype[^>]*>/i)?.[0].trim() ?? '';
  return doctype + doc.documentElement.outerHTML;
};
