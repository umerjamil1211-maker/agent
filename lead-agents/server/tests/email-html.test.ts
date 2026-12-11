import { describe, expect, it } from 'vitest';
import { emailHtml } from '../src/lib/mailer.js';

describe('emailHtml', () => {
  const logo = 'https://macwillpublishers.com/assets/img/resource/logo%20of%20Macwill%20Publishers%202.webp';

  it('puts the logo on top and keeps paragraphs, line breaks and links', () => {
    const html = emailHtml('Dear Dr Ali,\n\nYour paper <on x> & y.\nSee https://macwillpublishers.com.\n\nBest,\nMacWill', logo);
    expect(html.indexOf(`<img src="${logo}"`)).toBeLessThan(html.indexOf('Dear Dr Ali'));
    expect(html).toContain('Your paper &lt;on x&gt; &amp; y.<br>See <a href="https://macwillpublishers.com"');
    expect(html.match(/<p /g)).toHaveLength(3);
  });

  it('leaves the logo out when none is set', () => {
    expect(emailHtml('Hello', '')).not.toContain('<img');
  });
});
