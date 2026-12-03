// Tool registry shared by the stdio and Cloudflare Worker entries.
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import {
  checkPackageDeprecations,
  getDownloadRange,
  getNpmPackage,
  getWeeklyDownloads,
  InputError,
  REPO,
  searchNpmPackages,
} from './core.js';
import type { FetchText } from './types.js';

export const VERSION = '1.0.0';

export const META = {
  alias: 'npm-registry-package-analytics',
  metaDescription:
    'Live npm Registry and npm Downloads API MCP server for package metadata, weekly download totals, daily download trends, package search, and deprecation checks.',
  intro:
    'Live npm package metadata, weekly and daily download analytics, registry search, and deprecation audits read directly from registry.npmjs.org and api.npmjs.org.',
};

export const TOOL_INFO = [
  {
    name: 'get_npm_package',
    blurb: 'Inspect npm package metadata including latest version, dist-tags, license, dependencies, maintainers, and Node engines.',
  },
  {
    name: 'get_weekly_downloads',
    blurb: 'Fetch point download counts for any npm package over the last day, last week, or last month.',
  },
  {
    name: 'get_download_range',
    blurb: 'Retrieve daily download time series with total, daily average, and peak day metrics for any npm package.',
  },
  {
    name: 'search_npm_packages',
    blurb: 'Search the npm registry by keyword to compare matching packages, versions, weekly downloads, and dependents.',
  },
  {
    name: 'check_package_deprecations',
    blurb: 'Audit an npm package across dist-tags and version history for deprecation warnings and messages.',
  },
];

const RO = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true } as const;

function ok(data: Record<string, unknown> & { summary: string }) {
  return {
    content: [{ type: 'text' as const, text: `${data.summary}\n\n${JSON.stringify(data, null, 2)}` }],
    structuredContent: data,
  };
}

function fail(e: unknown) {
  const msg = e instanceof Error ? e.message : String(e);
  return {
    isError: true,
    content: [{ type: 'text' as const, text: `${e instanceof InputError ? 'Error' : 'Upstream npm API error'}: ${msg}` }],
  };
}

const wrap = <A>(fn: (a: A) => Promise<Record<string, unknown> & { summary: string }>) => async (a: A) => {
  try {
    return ok(await fn(a));
  } catch (e) {
    return fail(e);
  }
};

export function createServer(fetchText: FetchText): McpServer {
  const server = new McpServer({ name: REPO, version: VERSION });

  server.registerTool(
    'get_npm_package',
    {
      title: 'Get npm package metadata',
      description:
        'Look up an npm package (scoped or unscoped) on registry.npmjs.org for its latest version, dist-tags, license, maintainers, Node engine requirements, direct dependencies, and unpacked size.',
      inputSchema: {
        package_name: z.string().min(1).describe('npm package name (e.g. "express", "zod", "@modelcontextprotocol/sdk").'),
      },
      annotations: { title: 'Get npm package metadata', ...RO },
    },
    wrap((a: any) => getNpmPackage(fetchText, a))
  );

  server.registerTool(
    'get_weekly_downloads',
    {
      title: 'Get npm download count',
      description:
        'Fetch total npm downloads for a package from api.npmjs.org over "last-week" (default), "last-day", or "last-month".',
      inputSchema: {
        package_name: z.string().min(1).describe('npm package name (e.g. "express", "react", "@types/node").'),
        period: z.enum(['last-day', 'last-week', 'last-month']).optional().describe('Download window. Default "last-week".'),
      },
      annotations: { title: 'Get npm download count', ...RO },
    },
    wrap((a: any) => getWeeklyDownloads(fetchText, a))
  );

  server.registerTool(
    'get_download_range',
    {
      title: 'Get daily npm download range',
      description:
        'Retrieve a day-by-day npm download series for a package with total downloads, daily average, and peak day.',
      inputSchema: {
        package_name: z.string().min(1).describe('npm package name (e.g. "express", "vite", "vitest").'),
        period: z
          .string()
          .optional()
          .describe('Range window: "last-week", "last-month" (default), or "YYYY-MM-DD:YYYY-MM-DD".'),
      },
      annotations: { title: 'Get daily npm download range', ...RO },
    },
    wrap((a: any) => getDownloadRange(fetchText, a))
  );

  server.registerTool(
    'search_npm_packages',
    {
      title: 'Search npm registry packages',
      description:
        'Search registry.npmjs.org by keyword and return matching packages with latest versions, descriptions, publishers, weekly downloads, and dependent counts.',
      inputSchema: {
        query: z.string().min(1).describe('Search query (e.g. "mcp server", "express", "schema validation").'),
        limit: z.number().int().min(1).max(50).optional().describe('Maximum packages to return (1 to 50). Default 10.'),
      },
      annotations: { title: 'Search npm registry packages', ...RO },
    },
    wrap((a: any) => searchNpmPackages(fetchText, a))
  );

  server.registerTool(
    'check_package_deprecations',
    {
      title: 'Check npm package deprecations',
      description:
        'Audit an npm package across its dist-tags and version history to see whether the latest release or older versions carry deprecation warnings.',
      inputSchema: {
        package_name: z.string().min(1).describe('npm package name (e.g. "request", "express", "lodash").'),
        limit: z.number().int().min(1).max(100).optional().describe('Maximum deprecated versions to list (1 to 100). Default 20.'),
      },
      annotations: { title: 'Check npm package deprecations', ...RO },
    },
    wrap((a: any) => checkPackageDeprecations(fetchText, a))
  );

  return server;
}
