import { mkdtempSync, openSync, closeSync, readFileSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const requiredPlatforms = [
  'darwin-aarch64', 'darwin-aarch64-app',
  'darwin-x86_64', 'darwin-x86_64-app',
  'linux-x86_64', 'linux-x86_64-appimage',
  'windows-x86_64',
];

export function validateRelease(tag, repository, metadata, release, readSignature, readMacArchitecture, readMacSignature) {
  if (!release.isDraft || release.tagName !== tag) {
    throw new Error('Expected the matching draft release');
  }
  if (!tag.startsWith('v') || metadata.version !== tag.slice(1)) {
    throw new Error('Updater version does not match the release tag');
  }
  if (!metadata.platforms || typeof metadata.platforms !== 'object' || Array.isArray(metadata.platforms)) {
    throw new Error('Updater platforms are missing');
  }
  for (const platform of requiredPlatforms) {
    if (!metadata.platforms[platform]) throw new Error(`Missing platform: ${platform}`);
  }
  if (!metadata.platforms['windows-x86_64-msi'] && !metadata.platforms['windows-x86_64-nsis']) {
    throw new Error('Missing Windows installer platform');
  }
  const assets = new Map(release.assets.map((asset) => [asset.name, asset]));
  const prefix = `/${repository}/releases/download/${encodeURIComponent(tag)}/`;
  const platformAssets = new Map();
  for (const [platform, entry] of Object.entries(metadata.platforms)) {
    if (!entry || typeof entry.signature !== 'string' || !entry.signature.trim() || typeof entry.url !== 'string') {
      throw new Error(`Missing signature or URL for ${platform}`);
    }
    const url = new URL(entry.url);
    if (url.origin !== 'https://github.com' || !url.pathname.startsWith(prefix) || url.search || url.hash) {
      throw new Error(`Invalid release URL for ${platform}`);
    }
    const name = decodeURIComponent(url.pathname.slice(prefix.length));
    if (!name || name.includes('/') || name.includes('\\')) {
      throw new Error(`Invalid asset name for ${platform}`);
    }
    platformAssets.set(platform, name);
    const asset = assets.get(name);
    const signatureAsset = assets.get(`${name}.sig`);
    if (!asset || asset.state !== 'uploaded' || !asset.size ||
        !signatureAsset || signatureAsset.state !== 'uploaded' || !signatureAsset.size) {
      throw new Error(`Missing uploaded asset or signature for ${platform}`);
    }
    if (readSignature(`${name}.sig`) !== entry.signature) {
      throw new Error(`Signature does not match the uploaded signature for ${platform}`);
    }
  }

  const macTargets = [['aarch64', 'arm64'], ['x86_64', 'x86_64']];
  const macAssets = macTargets.map(([target, machArchitecture]) => {
    const platform = 'darwin-' + target;
    const name = platformAssets.get(platform);
    if (!name.endsWith('.app.tar.gz') || platformAssets.get(platform + '-app') !== name) {
      throw new Error('Expected matching macOS updater archive URLs for ' + platform);
    }
    return [name, machArchitecture];
  });
  if (macAssets[0][0] === macAssets[1][0]) {
    throw new Error('Apple silicon and Intel must use distinct updater archives');
  }
  for (const [name, expected] of macAssets) {
    const actual = readMacArchitecture(name);
    if (actual !== expected) throw new Error(name + ': expected only ' + expected + ', found ' + actual);
    if (readMacSignature) readMacSignature(name);
  }
}

// Inspect the actual executable rather than trusting the asset name. Stream one
// member to a temporary file; no paths from the archive are written to disk.
export function readMacArchiveArchitecture(archive) {
  const expectedMember = 'API Client Reborn.app/Contents/MacOS/api_client_reborn';
  const members = execFileSync('tar', ['-tzf', archive], { encoding: 'utf8' }).split('\n');
  const executable = members.filter((name) => name.replace(/^\.\//, '') === expectedMember);
  if (executable.length !== 1) throw new Error(archive + ': expected one app executable');
  const dir = mkdtempSync(join(tmpdir(), 'acr-updater-'));
  const binary = join(dir, 'executable');
  try {
    const fd = openSync(binary, 'wx');
    try {
      execFileSync('tar', ['-xOzf', archive, '--', executable[0]], { stdio: ['ignore', fd, 'inherit'] });
    } finally {
      closeSync(fd);
    }
    return execFileSync('lipo', ['-archs', binary], { encoding: 'utf8' }).trim();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export function verifyMacArchiveSignature(archive) {
  const appRoot = 'API Client Reborn.app';
  const members = execFileSync('tar', ['-tzf', archive], { encoding: 'utf8' })
    .split('\n')
    .map((name) => name.replace(/^\.\//, ''))
    .filter(Boolean);
  if (!members.length || members.some((name) => name !== appRoot && !name.startsWith(appRoot + '/')) ||
      members.some((name) => name.split('/').includes('..'))) {
    throw new Error(archive + ': unsafe or unexpected app archive paths');
  }
  const dir = mkdtempSync(join(tmpdir(), 'acr-signature-'));
  try {
    execFileSync('tar', ['-xzf', archive, '-C', dir]);
    execFileSync('codesign', ['--verify', '--deep', '--strict', join(dir, appRoot)], { stdio: 'pipe' });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [tag, repository, assetDir, releaseFile] = process.argv.slice(2);
  const metadata = JSON.parse(readFileSync(join(assetDir, 'latest.json'), 'utf8'));
  const release = JSON.parse(readFileSync(releaseFile, 'utf8'));
  validateRelease(tag, repository, metadata, release, (name) => readFileSync(join(assetDir, name), 'utf8'),
    (name) => readMacArchiveArchitecture(join(assetDir, name)),
    (name) => verifyMacArchiveSignature(join(assetDir, name)));
  console.log(`Validated updater metadata for ${tag}`);
}
