# Rehearse Developer ID signing (no release)

This workflow is manually run from reviewed `main`. It writes temporary Actions artifacts, not a GitHub Release, and does not use the production updater key. Tagged releases use the same signing checks with the existing production updater key. Rehearsal packages are not public release candidates.

## One-time GitHub and Apple setup

1. Create the Developer ID **Application** certificate as the Apple account holder; export its certificate and private key as a password-protected .p12 on your Mac. Use a dedicated App Store Connect **Team** API key for notarization; the issuer is required. Keep all private material off chat, issues, and Git.
2. Create a GitHub Actions environment named `macos-signing`, restrict it to the protected `main` branch for rehearsal, and require a reviewer if available. For the tagged release, add reviewed version tags as described below. Store scoped secrets `APPLE_CERTIFICATE` (base64 .p12), `APPLE_CERTIFICATE_PASSWORD`, `APPLE_API_KEY` (key ID), `APPLE_API_ISSUER`, and `APPLE_API_PRIVATE_KEY_BASE64` (base64 .p8). Set the environment variable (Actions configuration variable) `APPLE_SIGNING_IDENTITY` to the exact Developer ID Application common name from Keychain.
3. Dispatch **Rehearse macOS signing** on `main` after review. Both jobs must pass. The app in each DMG and updater archive must have the right Developer ID identity, a valid staple, an accepted Gatekeeper assessment, and only the expected architecture. The outer DMG must also be notarized and stapled.

## Before the real launch

The rehearsal checks each app's signing certificate against Apple's Developer ID Application chain and the exact configured common name. It trims surrounding whitespace from the GitHub variable. An identity check failure names the bundle being checked without printing the configured identity.

Each architecture job has a 120-minute limit, including up to 60 minutes for the outer DMG notarization. After a timeout fix reaches `main`, dispatch a new run so it uses the updated workflow and script. GitHub's rerun option uses the original commit.

- Review the production release workflow PR. Verify a rehearsal DMG using a normal browser download before merging. Allow reviewed version tags (`v*`) in the `macos-signing` environment in addition to protected `main`. Require an environment reviewer if supported. Do not allow unreviewed branches or change the Apple secrets. Protect version tags from unauthorized creation and update.
- Tag the reviewed main commit to create a versioned draft. The release workflow checks the commit is on main, uses the existing updater key and endpoint, and verifies signatures and staples before upload. It checks the uploaded DMGs and updater archives again. Do not publish based on the rehearsal alone.
- Download the candidate DMGs through a normal browser and launch on Apple silicon and Intel, without stripping quarantine or bypassing Gatekeeper.
- The shipped v0.15.4 cannot see a draft through its GitHub latest-release endpoint. Build a test-only v0.15.4 app with just the updater endpoint overridden to a private HTTPS staging feed. Keep the production public key. Serve the real candidate archives and original signatures; rewrite only the URLs in the private manifest. Test update, relaunch, architecture, and a retained test collection on both architectures. Test the unmodified public binary only after authorized publication.
- Verify the tap cask with the two final stapled DMGs and their checksums. Test fresh installation and upgrade. Update install instructions without redesigning the README or homepage. Publication remains manual.

Sources: [Developer ID](https://developer.apple.com/developer-id/) · [Tauri macOS signing](https://v2.tauri.app/distribute/sign/macos/) · [Apple notarization](https://developer.apple.com/documentation/security/customizing-the-notarization-workflow).
