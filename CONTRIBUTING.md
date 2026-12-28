# Contributing to openflow

Thanks for helping with **openflow**, an AI-powered macOS dictation client.

This repository is the Mac client only. The backend lives elsewhere.

## Getting started

Building from source requires:

- macOS 26 or later on Apple Silicon
- Xcode
- `openflow.xcodeproj`

Open the project in Xcode, choose your signing team, and build the `openflow` scheme.

### Release asset tooling

Regenerating `release/dmg/background.png` requires Python 3.11 or later as `python3`. Install the pinned release dependencies, then run the compositor:

```sh
python3 -m venv .venv-release
. .venv-release/bin/activate
python -m pip install -r requirements-release.txt
python scripts/compose-dmg-background.py
```

## How to contribute

1. Search [existing issues](https://github.com/Willebrew/openflow/issues) before opening a new one.
2. Fork the repository and create a branch from `main`.
3. Make a focused change.
4. Open a pull request against [`Willebrew/openflow`](https://github.com/Willebrew/openflow) `main`.

## What makes a good pull request

- One concern per PR -- keep the diff focused and reviewable.
- Match the existing Swift style and project structure.
- Do not commit secrets, API keys, certificates, or local credentials.
- Describe what changed and why.

## Checks

- `bash scripts/ci-linux.sh` runs the portable gate: the production-readiness
  script plus shell/Node contract checks. The Swift contract checks inside it
  are macOS-only and skip on Linux.
- Unit tests live in the `openflowTests` target, wired into the shared
  `openflow` scheme: Product > Test in Xcode, or
  `xcodebuild -project openflow.xcodeproj -scheme openflow test`.
- `scripts/check-local-release-gate.sh` is the full macOS release gate.

## Issues

Search open and closed issues first. If you file a new one, include the macOS version, how you built or installed openflow, and steps to reproduce.

## License

By contributing, you agree your work is licensed under the MIT License. See [LICENSE](LICENSE).

## Conduct

Be kind and assume good intent. Harassment, personal attacks, and hostile behavior are not welcome.
