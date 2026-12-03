// Core business logic for npm Registry and npm Downloads API lookups.
import type { FetchText } from './types.js';

export const REPO = 'npm-registry-package-analytics-mcp';
export const REGISTRY_BASE = 'https://registry.npmjs.org';
export const DOWNLOADS_BASE = 'https://api.npmjs.org/downloads';
export const BUNDLE_URL = `https://mcp.zovo.one/buy/bundle?src=worker.${REPO}`;
export const CHECK_URL = 'https://www.mcpstamp.com/check/';
export const SERVICES_URL = 'https://www.mcpstamp.com/services/#audit';
export const FREE_SERVERS_URL = 'https://www.mcpstamp.com/free-servers/';

export class InputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InputError';
  }
}

interface NpmVersionMeta {
  name?: string;
  version?: string;
  description?: string;
  license?: string | { type?: string };
  deprecated?: string;
  homepage?: string;
  repository?: string | { url?: string };
  engines?: Record<string, string>;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  dist?: { unpackedSize?: number; fileCount?: number; integrity?: string };
}

interface NpmPackument {
  name?: string;
  description?: string;
  'dist-tags'?: Record<string, string>;
  license?: string | { type?: string };
  homepage?: string;
  repository?: string | { url?: string };
  maintainers?: Array<{ name?: string; email?: string }>;
  keywords?: string[];
  time?: Record<string, string>;
  versions?: Record<string, NpmVersionMeta>;
}

interface NpmPointDownloads {
  downloads?: number;
  start?: string;
  end?: string;
  package?: string;
}

interface NpmRangeDownloads {
  start?: string;
  end?: string;
  package?: string;
  downloads?: Array<{ downloads: number; day: string }>;
}

interface NpmSearchResponse {
  total?: number;
  objects?: Array<{
    score?: { final?: number };
    searchScore?: number;
    downloads?: { weekly?: number; monthly?: number };
    dependents?: string | number;
    package?: {
      name?: string;
      version?: string;
      description?: string;
      date?: string;
      keywords?: string[];
      publisher?: { username?: string };
      links?: { npm?: string; homepage?: string; repository?: string };
    };
  }>;
}

export function normalizeNpmName(raw: string): string {
  const pkg = raw.trim();
  if (!pkg || pkg.length > 214 || /\s/.test(pkg) || !/^(@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]*$/i.test(pkg)) {
    throw new InputError(`Invalid npm package name "${raw}". Examples: "express", "zod", "@modelcontextprotocol/sdk".`);
  }
  return pkg;
}

function encodePackagePath(pkg: string): string {
  return pkg.startsWith('@') ? `@${encodeURIComponent(pkg.slice(1)).replace('%2F', '%2f')}` : encodeURIComponent(pkg);
}

function encodeDownloadsPkg(pkg: string): string {
  return pkg.startsWith('@') ? `@${pkg.slice(1).split('/').map(encodeURIComponent).join('/')}` : encodeURIComponent(pkg);
}

function extractLicense(lic?: string | { type?: string }): string | null {
  if (!lic) return null;
  if (typeof lic === 'string') return lic;
  return lic.type ?? null;
}

function extractRepoUrl(repo?: string | { url?: string }): string | null {
  if (!repo) return null;
  const raw = typeof repo === 'string' ? repo : repo.url ?? '';
  return raw ? raw.replace(/^git\+/, '').replace(/\.git$/, '') : null;
}

async function fetchJson<T>(fetchText: FetchText, url: string, cacheTtl = 1800): Promise<T> {
  const raw = await fetchText(url, { cacheTtl });
  try {
    return JSON.parse(raw) as T;
  } catch {
    throw new Error('upstream returned invalid JSON');
  }
}

export async function getNpmPackage(fetchText: FetchText, args: { package_name: string }) {
  const pkg = normalizeNpmName(args.package_name);
  const data = await fetchJson<NpmPackument>(fetchText, `${REGISTRY_BASE}/${encodePackagePath(pkg)}`, 1800);
  const distTags = data['dist-tags'] ?? {};
  const latestTag = distTags.latest ?? Object.keys(data.versions ?? {}).pop() ?? null;
  const latestMeta = latestTag && data.versions ? data.versions[latestTag] : undefined;
  const versionKeys = Object.keys(data.versions ?? {});
  const depKeys = Object.keys(latestMeta?.dependencies ?? {});
  return {
    summary: `${data.name ?? pkg}@${latestTag ?? 'unknown'} on npm (${versionKeys.length} versions, ${depKeys.length} direct dependencies, license ${extractLicense(latestMeta?.license ?? data.license) ?? 'unspecified'}).`,
    name: data.name ?? pkg,
    latest_version: latestTag,
    description: latestMeta?.description ?? data.description ?? null,
    license: extractLicense(latestMeta?.license ?? data.license),
    deprecated: latestMeta?.deprecated ?? null,
    dist_tags: distTags,
    total_versions: versionKeys.length,
    published_at: latestTag ? data.time?.[latestTag] ?? null : null,
    created_at: data.time?.created ?? null,
    modified_at: data.time?.modified ?? null,
    homepage: latestMeta?.homepage ?? data.homepage ?? null,
    repository: extractRepoUrl(latestMeta?.repository ?? data.repository),
    engines: latestMeta?.engines ?? {},
    dependencies: latestMeta?.dependencies ?? {},
    maintainers: (data.maintainers ?? []).map((m) => m.name).filter(Boolean),
    unpacked_size_bytes: latestMeta?.dist?.unpackedSize ?? null,
    npm_url: `https://www.npmjs.com/package/${pkg}`,
  };
}

export async function getWeeklyDownloads(
  fetchText: FetchText,
  args: { package_name: string; period?: 'last-day' | 'last-week' | 'last-month' }
) {
  const pkg = normalizeNpmName(args.package_name);
  const period = args.period ?? 'last-week';
  const data = await fetchJson<NpmPointDownloads>(
    fetchText,
    `${DOWNLOADS_BASE}/point/${period}/${encodeDownloadsPkg(pkg)}`,
    1800
  );
  const count = data.downloads ?? 0;
  return {
    summary: `${data.package ?? pkg} had ${count.toLocaleString('en-US')} npm downloads during ${period} (${data.start ?? ''} to ${data.end ?? ''}).`,
    package: data.package ?? pkg,
    period,
    downloads: count,
    start: data.start ?? null,
    end: data.end ?? null,
  };
}

export async function getDownloadRange(
  fetchText: FetchText,
  args: { package_name: string; period?: string }
) {
  const pkg = normalizeNpmName(args.package_name);
  const period = (args.period ?? 'last-month').trim();
  if (!/^(last-day|last-week|last-month|\d{4}-\d{2}-\d{2}:\d{4}-\d{2}-\d{2})$/.test(period)) {
    throw new InputError(`Invalid period "${period}". Use "last-week", "last-month", or "YYYY-MM-DD:YYYY-MM-DD".`);
  }
  const data = await fetchJson<NpmRangeDownloads>(
    fetchText,
    `${DOWNLOADS_BASE}/range/${period}/${encodeDownloadsPkg(pkg)}`,
    1800
  );
  const days = data.downloads ?? [];
  const total = days.reduce((acc, d) => acc + (d.downloads ?? 0), 0);
  const avg = days.length > 0 ? Math.round(total / days.length) : 0;
  const peak = days.reduce<{ day: string | null; downloads: number }>(
    (best, d) => (d.downloads > best.downloads ? { day: d.day, downloads: d.downloads } : best),
    { day: null, downloads: -1 }
  );
  return {
    summary: `${data.package ?? pkg} recorded ${total.toLocaleString('en-US')} downloads across ${days.length} days (avg ${avg.toLocaleString('en-US')}/day, peak ${peak.downloads >= 0 ? `${peak.downloads.toLocaleString('en-US')} on ${peak.day}` : 'n/a'}).`,
    package: data.package ?? pkg,
    start: data.start ?? null,
    end: data.end ?? null,
    days_count: days.length,
    total_downloads: total,
    daily_average: avg,
    peak_day: peak.day,
    peak_downloads: peak.downloads >= 0 ? peak.downloads : 0,
    daily: days,
  };
}

export async function searchNpmPackages(
  fetchText: FetchText,
  args: { query: string; limit?: number }
) {
  const q = args.query.trim();
  if (!q) throw new InputError('query must not be empty.');
  const limit = Math.min(Math.max(args.limit ?? 10, 1), 50);
  const params = new URLSearchParams({ text: q, size: String(limit) });
  const data = await fetchJson<NpmSearchResponse>(
    fetchText,
    `${REGISTRY_BASE}/-/v1/search?${params.toString()}`,
    900
  );
  const results = (data.objects ?? []).map((o) => ({
    name: o.package?.name ?? '',
    version: o.package?.version ?? null,
    description: o.package?.description ?? null,
    publisher: o.package?.publisher?.username ?? null,
    weekly_downloads: o.downloads?.weekly ?? null,
    monthly_downloads: o.downloads?.monthly ?? null,
    dependents: o.dependents !== undefined ? Number(o.dependents) : null,
    search_score: o.searchScore ?? o.score?.final ?? null,
    npm_url: o.package?.links?.npm ?? (o.package?.name ? `https://www.npmjs.com/package/${o.package.name}` : null),
  }));
  return {
    summary: `Found ${data.total ?? results.length} npm packages matching "${q}" (showing ${results.length}).`,
    query: q,
    total: data.total ?? results.length,
    returned: results.length,
    packages: results,
  };
}

export async function checkPackageDeprecations(
  fetchText: FetchText,
  args: { package_name: string; limit?: number }
) {
  const pkg = normalizeNpmName(args.package_name);
  const limit = Math.min(Math.max(args.limit ?? 20, 1), 100);
  const data = await fetchJson<NpmPackument>(fetchText, `${REGISTRY_BASE}/${encodePackagePath(pkg)}`, 1800);
  const distTags = data['dist-tags'] ?? {};
  const versions = data.versions ?? {};
  const latestVersion = distTags.latest ?? null;
  const latestDeprecated = latestVersion ? versions[latestVersion]?.deprecated ?? null : null;

  const deprecatedVersions = Object.entries(versions)
    .filter(([, meta]) => Boolean(meta.deprecated))
    .map(([ver, meta]) => ({
      version: ver,
      deprecated_message: meta.deprecated ?? '',
      published_at: data.time?.[ver] ?? null,
    }))
    .sort((a, b) => (b.published_at ?? '').localeCompare(a.published_at ?? ''));

  const deprecatedTags = Object.entries(distTags)
    .map(([tag, ver]) => ({ tag, version: ver, deprecated_message: versions[ver]?.deprecated ?? null }))
    .filter((t) => Boolean(t.deprecated_message));

  return {
    summary: `${data.name ?? pkg}: latest (${latestVersion ?? 'unknown'}) is ${
      latestDeprecated ? 'DEPRECATED' : 'active'
    }; ${deprecatedVersions.length} of ${Object.keys(versions).length} total versions carry deprecation notices.`,
    package: data.name ?? pkg,
    latest_version: latestVersion,
    latest_is_deprecated: Boolean(latestDeprecated),
    latest_deprecation_message: latestDeprecated,
    total_versions: Object.keys(versions).length,
    deprecated_version_count: deprecatedVersions.length,
    deprecated_dist_tags: deprecatedTags,
    recent_deprecated_versions: deprecatedVersions.slice(0, limit),
  };
}
