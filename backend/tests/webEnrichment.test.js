import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { enrichCompanyFromWeb } from '../src/services/serperEnricher.js';

describe('Serper.dev + Website Auto-Read + EPR Category Enricher', () => {
  test('extracts official website, address, public email, and estimated EPR Category', async () => {
    const mockFetch = async (url) => {
      const target = String(url);
      if (target.includes('google.serper.dev/search')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            organic: [
              {
                title: 'Alpha Snacks on IndiaMART',
                link: 'https://www.indiamart.com/alpha-snacks',
                snippet: 'Manufacturer of laminated pouches and namkeen packets',
              },
              {
                title: 'Alpha Snacks Pvt Ltd - Official Website',
                link: 'https://alphasnacks.in',
                snippet: 'Leading FMCG brand in multilayer laminated pouches and snacks.',
              },
            ],
          }),
        };
      }
      if (target.includes('google.serper.dev/places')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            places: [
              {
                title: 'Alpha Snacks Pvt Ltd',
                address: 'Industrial Area Phase 2, Indore, Madhya Pradesh',
                category: 'Food products supplier',
                phoneNumber: '+91 98260 12345',
                website: 'https://alphasnacks.in',
              },
            ],
          }),
        };
      }
      if (target.startsWith('https://alphasnacks.in')) {
        return {
          ok: true,
          status: 200,
          headers: new Map([['content-type', 'text/html']]),
          text: async () =>
            '<html><body><h1>Alpha Snacks</h1><p>We manufacture namkeen, chips and snacks in multilayer laminated pouches. Contact sales@alphasnacks.in or +91 98260 12345.</p></body></html>',
        };
      }
      // Simulate Gemini unavailable so deterministic fallback is verified too
      return { ok: false, status: 503, json: async () => ({}) };
    };

    const result = await enrichCompanyFromWeb(
      { companyName: 'Alpha Snacks Pvt Ltd' },
      { fetchFn: mockFetch, apiKeyOverride: 'test-serper-key' },
    );

    assert.equal(result.website, 'https://alphasnacks.in');
    assert.equal(result.company_email, 'sales@alphasnacks.in');
    assert.equal(result.location, 'Industrial Area Phase 2, Indore, Madhya Pradesh');
    assert.equal(result.epr_profile.waste_stream, 'Plastic Waste (PWM)');
    assert.equal(result.epr_profile.plastic_category, 'Category III (MLP)');
    assert.equal(result.epr_profile.is_estimated, true);
  });
});

