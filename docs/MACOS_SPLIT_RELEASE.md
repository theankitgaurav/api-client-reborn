# macOS split release checks

v0.15.3 ships smaller Mac downloads ahead of the separate Developer ID signing and notarization launch. Apple silicon uses arm64; Intel uses x86_64. Tauri updater signing stays required and uses the existing production key.

## Before tagging

- Review and merge the release workflow diff. Confirm the version files, changelog, full CI, and both no-publish Mac previews.
- Tag the reviewed commit only. The tag workflow must create a **draft**, validate it, and stop. Do not publish while validation is failing.

## On the draft

1. Download the two draft DMGs using authenticated GitHub access. Check that both mount, install, and launch on their corresponding architectures. The release is still not notarized; confirm the known first-launch behavior matches the existing install instructions.
2. Download the draft `latest.json` and both matching `.app.tar.gz` and `.sig` files. The draft verifier checks the uploaded signature text and reads each archive's executable architecture. Keep the archives unchanged.
3. For pre-publication upgrade rehearsal, build the universal app from the `v0.15.2` tag with the production public updater key and only the endpoint overridden to a trusted HTTPS staging feed. Use a temporary Tauri config with `bundle.createUpdaterArtifacts` set to `false` and `plugins.updater.endpoints` set to the staging manifest URL; build `--target universal-apple-darwin --bundles app`. Serve copies of the draft archives and a copy of the draft manifest whose download URLs point at those copies. Do not embed GitHub tokens or change the signatures. The shipped v0.15.2 app cannot see a draft simply by checking the live update feed.
4. In disposable Mac user profiles, run the rehearsal app natively on Apple silicon and Intel. Trigger the in-app update, restart, confirm v0.15.3 and the native executable architecture, and make sure a test collection survives. A passing CI check of the archives is not a substitute for this install test.

## Publish after sign-off

Publish the validated draft intentionally, with the Apple silicon and Intel DMGs clearly labeled and the unsigned-install note intact. Check the public v0.15.3 updater manifest, both downloads, and the download page labels. Don't ship preview artifacts: they use disposable updater keys. Homebrew and the Developer ID signed/notarized installer follow separately.
