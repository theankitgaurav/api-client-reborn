import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { validateRelease, verifyMacDeveloperId, normalizeMacDeveloperId } from '../.github/scripts/validate-release.mjs';

const tag = 'v0.16.0';
const repository = 'test/api-client-reborn';
const arm = 'releases-arm.app.tar.gz';
const intel = 'releases-intel.app.tar.gz';

test('gives both macOS signing rehearsal jobs enough time for outer DMG notarization', () => {
  const workflow = readFileSync(new URL('../.github/workflows/macos-signing-rehearsal.yml', import.meta.url), 'utf8');
  const script = readFileSync(new URL('../.github/scripts/rehearse-macos-signing.sh', import.meta.url), 'utf8');
  assert.match(workflow, /^    timeout-minutes: 120$/m);
  assert.match(script, /--wait --timeout 60m --output-format json/);
});

test('checks the signed app against an Apple Developer ID requirement with an exact leaf common name', () => {
  const app = '/tmp/API Client Reborn.app';
  const identity = 'Developer ID Application: Example "Tools" (ABCD123456)';
  let verified = false;
  verifyMacDeveloperId(app, identity, (command, args) => {
    assert.equal(command, 'codesign');
    assert.deepEqual(args, [
      '--verify',
      '-R=anchor apple generic and certificate 1[field.1.2.840.113635.100.6.2.6] exists' +
        ' and certificate leaf[field.1.2.840.113635.100.6.1.13] exists' +
        ' and certificate leaf[subject.CN] = "Developer ID Application: Example \\"Tools\\" (ABCD123456)"',
      app,
    ]);
    verified = true;
  });
  assert.ok(verified);
});

test('macOS compiles the requirement for a signing identity with quotes', {
  skip: process.platform !== 'darwin',
}, () => {
  verifyMacDeveloperId('/tmp/API Client Reborn.app', 'Developer ID Application: Example "Tools" (ABCD123456)',
    (_, args) => execFileSync('/usr/bin/csreq', ['-r', args[1].slice(2)]));
});

test('macOS denies an otherwise valid ad-hoc signature for the rehearsal', {
  skip: process.platform !== 'darwin',
}, (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'acr-signing-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const binary = join(dir, 'example');
  copyFileSync('/usr/bin/true', binary);
  execFileSync('/usr/bin/codesign', ['--force', '--sign', '-', binary], { stdio: 'pipe' });
  execFileSync('/usr/bin/codesign', ['--verify', '--strict', binary], { stdio: 'pipe' });
  assert.throws(
    () => verifyMacDeveloperId(binary, 'Developer ID Application: Example (ABCD123456)'),
    /does not satisfy the configured Developer ID Application requirement/,
  );
});

test('rejects wrong signers without printing the configured identity', () => {
  const identity = 'Developer ID Application: Expected Signer (ABCD123456)';
  assert.throws(
    () => verifyMacDeveloperId('/tmp/API Client Reborn.app', identity, () => { throw new Error(identity); }),
    (error) => /does not satisfy the configured Developer ID Application requirement/.test(error.message) &&
      !error.message.includes(identity),
  );
});

test('rejects malformed signing identities before calling codesign', () => {
  for (const identity of ['-', 'Developer ID Installer: Example', 'Developer ID Application: Example\nInjected']) {
    assert.throws(
      () => verifyMacDeveloperId('/tmp/API Client Reborn.app', identity, () => assert.fail('codesign was called')),
      /must be a Developer ID Application common name/,
    );
  }
});
test('normalizes the configured identity before build and passes it explicitly to the verifier', () => {
  const identity = 'Developer ID Application: Example (ABCD123456)';
  assert.equal(normalizeMacDeveloperId('  ' + identity + '\r\n'), identity);
  assert.throws(() => normalizeMacDeveloperId('Developer ID Application: Example\nInjected'), /common name/);
  const script = readFileSync(new URL('../.github/scripts/rehearse-macos-signing.sh', import.meta.url), 'utf8');
  assert.match(script, /--verify-developer-id "\$app" "\$expected_identity"/);
  assert.ok(script.indexOf('--normalize-developer-id') < script.indexOf('build_macos_with_retry'));
});

test('retries only a busy DMG eject and stops after three attempts', () => {
  const helper = new URL('../.github/scripts/macos-bundle-retry.sh', import.meta.url).pathname;
  const body = [
    'set -euo pipefail',
    'source "$1"',
    'tmp="$(mktemp -d)"',
    'trap \'rm -rf "$tmp"\' EXIT',
    'cd "$tmp"',
    'npm() { local n=0; [[ ! -f count ]] || n="$(cat count)"; echo "$((n+1))" > count; if [[ "$2" == tauri && "$n" -ge "$SUCCESS_AFTER" ]]; then return 0; fi; echo "$FAILURE"; return 1; }',
    'hdiutil() { [[ "$1" == info ]]; }',
    'sleep() { :; }',
    'status=0; build_macos_with_retry bundle log --target test || status=$?',
    'echo "RESULT:$status:$(cat count)"',
  ].join('\n');
  const busy = 'hdiutil: couldn\'t eject "disk4" - Resource busy';
  for (const [failure, successAfter, result] of [
    [busy, '1', 'RESULT:0:2'],
    [busy, '9', 'RESULT:1:3'],
    ['unrelated failure', '9', 'RESULT:1:1'],
  ]) {
    const output = execFileSync('bash', ['-c', body, 'test', helper], {
      env: { ...process.env, FAILURE: failure, SUCCESS_AFTER: successAfter },
      encoding: 'utf8',
    });
    assert.match(output, new RegExp(result));
  }
});

const entry = (name) => ({
  url: 'https://github.com/' + repository + '/releases/download/' + tag + '/' + name,
  signature: 'signature for ' + name,
});

test('configures Tauri to sign the complete macOS bundle ad hoc', () => {
  const config = JSON.parse(readFileSync(new URL('../src-tauri/tauri.conf.json', import.meta.url)));
  assert.equal(config.bundle.macOS.signingIdentity, '-');
});

function fixture() {
  const platforms = {
    'darwin-aarch64': entry(arm),
    'darwin-aarch64-app': entry(arm),
    'darwin-x86_64': entry(intel),
    'darwin-x86_64-app': entry(intel),
    'linux-x86_64': entry('acr.AppImage'),
    'linux-x86_64-appimage': entry('acr.AppImage'),
    'windows-x86_64': entry('acr.msi'),
    'windows-x86_64-msi': entry('acr.msi'),
  };
  const assets = [arm, intel, 'acr.AppImage', 'acr.msi']
    .flatMap((name) => [name, name + '.sig'])
    .map((name) => ({ name, size: 10, state: 'uploaded' }));
  const release = { tagName: tag, isDraft: true, assets };
  const architectures = { [arm]: 'arm64', [intel]: 'x86_64' };
  const validate = (readMacSignature) => {
    validateRelease(tag, repository, { version: tag.slice(1), platforms }, release,
      (name) => 'signature for ' + name.slice(0, -4), (name) => architectures[name], readMacSignature);
  };
  return { platforms, release, architectures, validate, validateWithSignature: validate };
}

test('accepts two distinct Mac archives with the correct Mach-O architecture', () => {
  fixture().validate();
});

test('rejects Apple silicon and Intel routes pointing at the same archive', () => {
  const f = fixture();
  f.platforms['darwin-x86_64'] = f.platforms['darwin-x86_64-app'] = entry(arm);
  assert.throws(() => f.validate(), /distinct updater archives/);
});

test('rejects swapped archives even when the URL and signature agree', () => {
  const f = fixture();
  f.platforms['darwin-aarch64'] = f.platforms['darwin-aarch64-app'] = entry(intel);
  f.platforms['darwin-x86_64'] = f.platforms['darwin-x86_64-app'] = entry(arm);
  assert.throws(() => f.validate(), /expected only arm64, found x86_64/);
});

test('rejects disagreement between the legacy and installer-specific route', () => {
  const f = fixture();
  f.platforms['darwin-aarch64-app'] = entry(intel);
  assert.throws(() => f.validate(), /matching macOS updater archive URLs/);
});

test('rejects a universal binary packaged as a single-architecture update', () => {
  const f = fixture();
  f.architectures[arm] = 'x86_64 arm64';
  assert.throws(() => f.validate(), /expected only arm64, found x86_64 arm64/);
});

test('rejects a Mac archive whose complete app bundle is not validly signed', () => {
  const f = fixture();
  assert.throws(() => f.validateWithSignature(() => {
    throw new Error('invalid app bundle signature');
  }), /invalid app bundle signature/);
});

test('preserves the existing checks for non-Mac assets and their signatures', () => {
  const f = fixture();
  f.platforms['linux-x86_64'].signature = 'wrong';
  assert.throws(() => f.validate(), /Signature does not match.*linux-x86_64/);
});

test('rejects incomplete or inconsistent releases', () => {
  const cases = [
    ({ platforms }) => { delete platforms['darwin-aarch64-app']; },
    ({ platforms }) => { platforms['linux-x86_64'].url = 'https://github.com/test/api-client-reborn/releases/latest/download/acr.AppImage'; },
    ({ platforms }) => { platforms['windows-x86_64'].signature = ''; },
    ({ release }) => { release.assets.pop(); },
    ({ release }) => { release.isDraft = false; },
  ];
  for (const mutate of cases) {
    const f = fixture();
    mutate(f);
    assert.throws(() => f.validate());
  }
  const f = fixture();
  assert.throws(() => validateRelease(tag, repository, { version: '0.15.0', platforms: f.platforms }, f.release), /Updater version/);
});
