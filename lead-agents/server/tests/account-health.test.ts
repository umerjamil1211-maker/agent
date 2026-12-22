import { describe, expect, it } from 'vitest';
import { LinkedInError } from '../src/lib/linkedin-api.js';
import { MetaError } from '../src/lib/meta.js';
import { accountPlatform, accountProblem } from '../src/lib/social-accounts.js';

describe('accountProblem', () => {
  it('pauses on Meta sign-in, block, permission and rate-limit errors', () => {
    expect(accountProblem(new MetaError('Meta: token expired', 190))).toMatch(/expired/);
    expect(accountProblem(new MetaError('Meta: blocked', 368))).toMatch(/blocked/);
    expect(accountProblem(new MetaError('Meta: too many calls', 4))).toMatch(/rate limit/);
    expect(accountProblem(new MetaError('Meta: too many calls', 613))).toMatch(/rate limit/);
    expect(accountProblem(new MetaError('Meta: no permission', 200))).toMatch(/permission/);
  });

  it('pauses on LinkedIn 401, 403 and 429', () => {
    expect(accountProblem(new LinkedInError('LinkedIn: x', 401))).toMatch(/expired/);
    expect(accountProblem(new LinkedInError('LinkedIn: x', 403))).toMatch(/refused/);
    expect(accountProblem(new LinkedInError('LinkedIn: x', 429))).toMatch(/rate limit/);
  });

  it('pauses when the message says the account is restricted', () => {
    expect(accountProblem(new Error('Your account is temporarily blocked'))).toMatch(/restricted/);
  });

  it('does not pause on problems with the post itself', () => {
    expect(accountProblem(new MetaError('Meta: Invalid image URL', 100))).toBeNull();
    expect(accountProblem(new LinkedInError('LinkedIn: bad request', 400))).toBeNull();
    expect(accountProblem(new Error('Could not reach Meta: timeout'))).toBeNull();
  });
});

describe('accountPlatform', () => {
  it('maps post and inbox platforms to account platforms', () => {
    expect(accountPlatform('facebook')).toBe('facebook');
    expect(accountPlatform('instagram')).toBe('instagram');
    expect(accountPlatform('linkedin_page')).toBe('linkedin_page');
    expect(accountPlatform('linkedin')).toBe('linkedin');
  });
});
