import { describe, it, expect, vi, afterEach } from 'vitest';
import { slugify } from '../utils/slugify';
import { normalizeText, extractDomain } from '../utils/normalizeText';
import { isValidUrl, validateBlogSubmission, sanitizeInput } from '../utils/validation';
import { collectSubmitterContext, collectFullSubmitterContext } from '../utils/submitterContext';

describe('Utility: slugify', () => {
  it('converts mixed case text with symbols into clean lowercase slugs', () => {
    expect(slugify('Martin Fowler')).toBe('martin-fowler');
    expect(slugify("Gödel's Lost Letter and P=NP")).toBe('godels-lost-letter-and-pnp');
    expect(slugify('Dan Abramov (Overreacted)')).toBe('dan-abramov-overreacted');
  });

  it('handles leading and trailing punctuation and empty inputs gracefully', () => {
    expect(slugify('---hello world---')).toBe('hello-world');
    expect(slugify('')).toBe('');
    expect(slugify(null)).toBe('');
  });
});

describe('Utility: normalizeText & extractDomain', () => {
  it('normalizes whitespace and casing', () => {
    expect(normalizeText('  Deep   Learning  \n ')).toBe('deep learning');
  });

  it('extracts clean hostnames without www prefix', () => {
    expect(extractDomain('https://www.martinfowler.com/articles')).toBe('martinfowler.com');
    expect(extractDomain('http://overreacted.io/')).toBe('overreacted.io');
    expect(extractDomain('https://sub.domain.org/path?query=1')).toBe('sub.domain.org');
  });
});

describe('Utility: validation', () => {
  it('validates URLs correctly', () => {
    expect(isValidUrl('https://martinfowler.com')).toBe(true);
    expect(isValidUrl('http://example.org/feed.xml')).toBe(true);
    expect(isValidUrl('ftp://invalid.com')).toBe(false);
    expect(isValidUrl('not-a-url')).toBe(false);
    expect(isValidUrl('')).toBe(false);
  });

  it('sanitizes input against HTML injection', () => {
    expect(sanitizeInput('<script>alert("xss")</script>')).toBe('&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;');
  });

  it('detects duplicate blogs using normalized URLs', () => {
    const existing = [
      { id: '1', title: 'Existing', address: 'https://martinfowler.com/' }
    ];

    const result = validateBlogSubmission({
      title: 'Duplicate Blog',
      address: 'https://martinfowler.com',
      category: 'Engineering',
      tags: 'tech',
    }, existing);

    expect(result.isValid).toBe(false);
    expect(result.errors.address).toMatch(/already listed/i);
  });

  it('accepts valid new blog submissions', () => {
    const result = validateBlogSubmission({
      title: 'New Architecture Blog',
      address: 'https://newarch.io/',
      feed: 'https://newarch.io/feed.xml',
      category: 'Engineering',
      tags: 'architecture; distributed systems',
      email: 'editor@newarch.io'
    }, []);

    expect(result.isValid).toBe(true);
    expect(result.errors).toEqual({});
  });

  it('requires a valid submitter email address', () => {
    const missingEmail = validateBlogSubmission({
      title: 'New Architecture Blog',
      address: 'https://newarch.io/',
      category: 'Engineering',
      tags: 'architecture',
      email: '',
    }, []);
    expect(missingEmail.isValid).toBe(false);
    expect(missingEmail.errors.email).toMatch(/required/i);

    const invalidEmail = validateBlogSubmission({
      title: 'New Architecture Blog',
      address: 'https://newarch.io/',
      category: 'Engineering',
      tags: 'architecture',
      email: 'not-an-email',
    }, []);
    expect(invalidEmail.isValid).toBe(false);
    expect(invalidEmail.errors.email).toMatch(/valid email/i);
  });
});

describe('Utility: submitterContext', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('collects synchronous browser, display, locale, and capability metadata', () => {
    const ctx = collectSubmitterContext({ formStartedAt: Date.now() - 5000 });
    expect(ctx.userAgent).toBeTruthy();
    expect(ctx.submittedAtIso).toBeTruthy();
    expect(ctx.intl).toHaveProperty('locale');
    expect(ctx.capabilities).toHaveProperty('localStorage');
    expect(ctx.screen).toHaveProperty('availWidth');
    expect(ctx.outerWindow).toHaveProperty('width');
    expect(ctx.formDurationSeconds).toBeGreaterThanOrEqual(5);
  });

  it('falls back to ipwho.is when ipapi.co fails and still resolves IP and location', async () => {
    const fetchMock = vi.fn().mockImplementation((url) => {
      if (url === 'https://ipapi.co/json/') {
        return Promise.resolve({ ok: false });
      }
      if (url === 'https://ipwho.is/') {
        return Promise.resolve({
          ok: true,
          json: () =>
            Promise.resolve({
              success: true,
              ip: '198.51.100.9',
              city: 'San Francisco',
              region: 'California',
              region_code: 'CA',
              country: 'United States',
              country_code: 'US',
              postal: '94107',
              latitude: 37.7749,
              longitude: -122.4194,
              timezone: { id: 'America/Los_Angeles', utc: '-08:00' },
              connection: { isp: 'Cloudflare', asn: 13335 },
              currency: { code: 'USD' },
            }),
        });
      }
      return Promise.resolve({ ok: false });
    });
    vi.stubGlobal('fetch', fetchMock);

    const ctx = await collectFullSubmitterContext();
    expect(ctx.ip).toBe('198.51.100.9');
    expect(ctx.location).toMatchObject({
      source: 'ipwho.is',
      city: 'San Francisco',
      regionCode: 'CA',
      countryCode: 'US',
      isp: 'Cloudflare',
      asn: '13335',
    });
  });

  it('never throws if all GeoIP lookups fail', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('Network down')));

    const ctx = await collectFullSubmitterContext();
    expect(ctx.ip).toBeNull();
    expect(ctx.location).toBeNull();
    expect(ctx.userAgent).toBeTruthy();
  });
});
