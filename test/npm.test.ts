import { describe, expect, it } from 'vitest';
import {
  checkPackageDeprecations,
  getDownloadRange,
  getNpmPackage,
  getWeeklyDownloads,
  InputError,
  normalizeNpmName,
  searchNpmPackages,
} from '../src/core.js';
import worker, { normalizeProtocolVersion } from '../src/worker.js';
import { LATEST_PROTOCOL_VERSION } from '@modelcontextprotocol/sdk/types.js';
import type { FetchText } from '../src/types.js';

const MOCK_PACKUMENT = {
  name: 'express',
  description: 'Fast, unopinionated, minimalist web framework',
  'dist-tags': { latest: '5.3.0', legacy: '3.21.2' },
  license: 'MIT',
  homepage: 'https://expressjs.com/',
  repository: { url: 'git+https://github.com/expressjs/express.git' },
  maintainers: [{ name: 'ulisesgascon' }],
  time: {
    created: '2010-12-29T19:38:25.450Z',
    modified: '2026-12-01T12:00:00.000Z',
    '3.21.2': '2015-08-01T00:00:00.000Z',
    '5.3.0': '2026-11-15T00:00:00.000Z',
  },
  versions: {
    '3.21.2': {
      version: '3.21.2',
      deprecated: 'express 3.x is no longer maintained',
    },
    '5.3.0': {
      version: '5.3.0',
      license: 'MIT',
      engines: { node: '>= 18' },
      dependencies: { accepts: '^2.0.0', router: '^2.2.0' },
      dist: { unpackedSize: 224500 },
    },
  },
};

const mockFetch: FetchText = async (url) => {
  if (url.includes('/downloads/point/')) {
    return JSON.stringify({ downloads: 198912592, start: '2026-11-25', end: '2026-12-01', package: 'express' });
  }
  if (url.includes('/downloads/range/')) {
    return JSON.stringify({
      start: '2026-11-30',
      end: '2026-12-01',
      package: 'express',
      downloads: [
        { day: '2026-11-30', downloads: 25000000 },
        { day: '2026-12-01', downloads: 35000000 },
      ],
    });
  }
  if (url.includes('/-/v1/search')) {
    return JSON.stringify({
      total: 1,
      objects: [
        {
          searchScore: 2412.5,
          downloads: { weekly: 198912592, monthly: 872875102 },
          dependents: '109234',
          package: {
            name: 'express',
            version: '5.3.0',
            description: 'Fast web framework',
            publisher: { username: 'ulisesgascon' },
          },
        },
      ],
    });
  }
  return JSON.stringify(MOCK_PACKUMENT);
};

describe('npm-registry-package-analytics-mcp', () => {
  it('validates scoped and unscoped npm package names', () => {
    expect(normalizeNpmName('express')).toBe('express');
    expect(normalizeNpmName('@modelcontextprotocol/sdk')).toBe('@modelcontextprotocol/sdk');
    expect(() => normalizeNpmName('bad name')).toThrow(InputError);
  });

  it('fetches npm package metadata', async () => {
    const res = await getNpmPackage(mockFetch, { package_name: 'express' });
    expect(res.latest_version).toBe('5.3.0');
    expect(res.repository).toBe('https://github.com/expressjs/express');
    expect(res.total_versions).toBe(2);
  });

  it('fetches weekly downloads', async () => {
    const res = await getWeeklyDownloads(mockFetch, { package_name: 'express' });
    expect(res.downloads).toBe(198912592);
    expect(res.period).toBe('last-week');
  });

  it('computes totals, daily average, and peak day for download range', async () => {
    const res = await getDownloadRange(mockFetch, { package_name: 'express', period: 'last-week' });
    expect(res.total_downloads).toBe(60000000);
    expect(res.daily_average).toBe(30000000);
    expect(res.peak_day).toBe('2026-12-01');
  });

  it('rejects invalid download range periods', async () => {
    await expect(getDownloadRange(mockFetch, { package_name: 'express', period: 'bad-window' })).rejects.toThrow(InputError);
  });

  it('searches npm packages', async () => {
    const res = await searchNpmPackages(mockFetch, { query: 'express', limit: 5 });
    expect(res.packages[0].name).toBe('express');
    expect(res.packages[0].dependents).toBe(109234);
  });

  it('rejects blank search queries', async () => {
    await expect(searchNpmPackages(mockFetch, { query: '  ' })).rejects.toThrow(InputError);
  });

  it('detects deprecated dist-tags and versions', async () => {
    const res = await checkPackageDeprecations(mockFetch, { package_name: 'express' });
    expect(res.latest_is_deprecated).toBe(false);
    expect(res.deprecated_version_count).toBe(1);
    expect(res.deprecated_dist_tags[0].tag).toBe('legacy');
  });

  it('normalizes future MCP protocol versions', () => {
    const req = new Request('https://example.com/mcp', {
      method: 'POST',
      headers: { 'MCP-Protocol-Version': '2026-07-28' },
    });
    expect(normalizeProtocolVersion(req).headers.get('mcp-protocol-version')).toBe(LATEST_PROTOCOL_VERSION);
  });

  it('serves /health and rejects GET /mcp with 405', async () => {
    const h = await worker.fetch(new Request('https://example.com/health'));
    expect(h.status).toBe(200);
    const m = await worker.fetch(new Request('https://example.com/mcp'));
    expect(m.status).toBe(405);
  });

  it('handles MCP tools/list with readOnlyHint annotations', async () => {
    const listRes = await worker.fetch(
      new Request('https://example.com/mcp', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
          'MCP-Protocol-Version': '2026-07-28',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }),
      })
    );
    expect(listRes.status).toBe(200);
    const json = (await listRes.json()) as { result: { tools: Array<{ name: string; annotations?: { readOnlyHint?: boolean } }> } };
    expect(json.result.tools.map((t) => t.name)).toEqual([
      'get_npm_package',
      'get_weekly_downloads',
      'get_download_range',
      'search_npm_packages',
      'check_package_deprecations',
    ]);
    for (const t of json.result.tools) {
      expect(t.annotations?.readOnlyHint).toBe(true);
    }
  });
});
