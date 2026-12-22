// FlightsMojo (FM-43): note for anyone (or any AI agent) changing this file —
// the cases below come from real plain-text supplier mails (IROP-Agency inbox,
// e.g. ticket #89714 in the 9 Dec 2026 prod copy). "Ph.No" / "Mob.No" must
// never become links: the URL finder reads ".No" as Norway's domain.
// HTML emails (linkifyEmailDocument): ticket #94274 in the 21 Dec 2026 copy is
// an HTML mail whose URL is plain text; the document's <head>/<style> must
// survive, and an HTML mail with nothing to link must come back unchanged.
import { sanitizeTextForRender } from '@chatwoot/utils';
import { linkifyEmailHtml, linkifyEmailDocument } from '../emailLinks';

const links = html => {
  const div = document.createElement('div');
  div.innerHTML = html;
  return [...div.querySelectorAll('a')].map(a => ({
    href: a.getAttribute('href'),
    text: a.textContent,
  }));
};

describe('linkifyEmailHtml', () => {
  it('links an https URL in a plain-text supplier mail', () => {
    const html = sanitizeTextForRender(
      'Please check:\nhttps://www.goflysmart.com/trip/task-detail?tsk=0121&cnf=O\nThanks'
    );
    expect(links(linkifyEmailHtml(html))).toEqual([
      {
        href: 'https://www.goflysmart.com/trip/task-detail?tsk=0121&cnf=O',
        text: 'https://www.goflysmart.com/trip/task-detail?tsk=0121&cnf=O',
      },
    ]);
  });

  it('keeps the text and line breaks around the link', () => {
    const result = linkifyEmailHtml(
      sanitizeTextForRender('Line one\nSee https://a.com/x.\nLine three')
    );
    const div = document.createElement('div');
    div.innerHTML = result;
    expect(div.textContent).toBe('Line oneSee https://a.com/x.Line three');
    expect(div.querySelectorAll('br')).toHaveLength(2);
    expect(links(result)).toEqual([
      { href: 'https://a.com/x', text: 'https://a.com/x' },
    ]);
  });

  it('links http, www. and mailto addresses', () => {
    const result = linkifyEmailHtml(
      'http://a.com and www.goindigo.in or mailto:care@flightsmojo.in'
    );
    expect(links(result).map(l => l.href)).toEqual([
      'http://a.com',
      'http://www.goindigo.in',
      'mailto:care@flightsmojo.in',
    ]);
  });

  it('does not link words that only look like domains', () => {
    const html = 'Ph.No 98100 12345, Mob.No, flightsmojo.com, file.pdf';
    expect(linkifyEmailHtml(html)).toBe(html);
  });

  it('does not link bare email addresses', () => {
    const html = 'Write to care@flightsmojo.in';
    expect(linkifyEmailHtml(html)).toBe(html);
  });

  it('does not link other schemes', () => {
    // eslint-disable-next-line no-script-url -- checks that it is NOT linked
    const html = 'javascript:alert(1) ftp://a.com/f //b.com/x';
    expect(links(linkifyEmailHtml(html))).toEqual([]);
  });

  it('leaves existing links and markup alone', () => {
    const html =
      '<a href="https://a.com">https://a.com</a><img src="https://b.com/i.png">';
    expect(linkifyEmailHtml(html)).toBe(html);
  });

  it('links a URL written between angle brackets', () => {
    const result = linkifyEmailHtml(
      sanitizeTextForRender('Link: <https://a.com/b>')
    );
    expect(links(result)).toEqual([
      { href: 'https://a.com/b', text: 'https://a.com/b' },
    ]);
    expect(result).toContain('&lt;');
  });

  it('keeps escaped text escaped', () => {
    const result = linkifyEmailHtml(
      sanitizeTextForRender('if x < 5 and y > 2 see https://a.com')
    );
    expect(result).toContain('x &lt; 5 and y &gt; 2');
    expect(links(result)).toHaveLength(1);
  });

  it('returns the input when there is nothing to link', () => {
    expect(linkifyEmailHtml('Hello<br>World')).toBe('Hello<br>World');
    expect(linkifyEmailHtml('')).toBe('');
    expect(linkifyEmailHtml(null)).toBe(null);
  });
});

describe('linkifyEmailDocument', () => {
  const parse = html => new DOMParser().parseFromString(html, 'text/html');

  it('links a URL left as text in an HTML email', () => {
    const html =
      '<html><head></head><body><p>Please see https://help.skyscanner.net/hc/en-gb for details.</p></body></html>';
    expect(links(linkifyEmailDocument(html))).toEqual([
      {
        href: 'https://help.skyscanner.net/hc/en-gb',
        text: 'https://help.skyscanner.net/hc/en-gb',
      },
    ]);
  });

  it('keeps the doctype, head styles and body attributes', () => {
    const html =
      '<!DOCTYPE html><html><head><meta charset="utf-8"><style>p { color: red; }</style></head>' +
      '<body bgcolor="#ffffff"><p>Go to www.goindigo.in</p></body></html>';
    const result = linkifyEmailDocument(html);
    const doc = parse(result);
    expect(result.startsWith('<!DOCTYPE html><html>')).toBe(true);
    expect(doc.head.querySelector('style').textContent).toBe(
      'p { color: red; }'
    );
    expect(doc.head.querySelector('meta[charset="utf-8"]')).not.toBeNull();
    expect(doc.body.getAttribute('bgcolor')).toBe('#ffffff');
    expect(links(doc.body.innerHTML)).toEqual([
      { href: 'http://www.goindigo.in', text: 'www.goindigo.in' },
    ]);
  });

  it('keeps a style block at the start of an HTML fragment', () => {
    const result = linkifyEmailDocument(
      '<style>.x { color: red; }</style><div class="x">See https://a.com/b</div>'
    );
    expect(parse(result).querySelector('style').textContent).toBe(
      '.x { color: red; }'
    );
    expect(links(result)).toEqual([
      { href: 'https://a.com/b', text: 'https://a.com/b' },
    ]);
  });

  it('leaves the sender’s links, images and styles alone', () => {
    const html =
      '<html><head><style>a { background: url(https://c.com/bg.png); }</style></head><body>' +
      '<a href="https://a.com/x">https://a.com/x</a><img src="https://b.com/i.png">' +
      '<p>and https://d.com/y</p></body></html>';
    const result = linkifyEmailDocument(html);
    expect(links(parse(result).body.innerHTML)).toEqual([
      { href: 'https://a.com/x', text: 'https://a.com/x' },
      { href: 'https://d.com/y', text: 'https://d.com/y' },
    ]);
    expect(parse(result).querySelector('img').getAttribute('src')).toBe(
      'https://b.com/i.png'
    );
    expect(parse(result).querySelector('style').textContent).toContain(
      'url(https://c.com/bg.png)'
    );
  });

  it('returns an HTML email with nothing to link exactly as it came', () => {
    const html =
      '<html><head><style>p{margin:0}</style></head><body><a href="https://a.com">Book</a><p>Ph.No 98100</p></body></html>';
    expect(linkifyEmailDocument(html)).toBe(html);
    expect(linkifyEmailDocument('')).toBe('');
    expect(linkifyEmailDocument(undefined)).toBe(undefined);
  });
});
