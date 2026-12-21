# Security Policy

## Official downloads

Official Nookdeck releases are distributed only through:

- [GitHub Releases](https://github.com/howznguyen/nookdeck/releases)
- [nookdeck.app](https://nookdeck.app) (official install scripts and release links)
- Homebrew tap: `howznguyen/nookdeck`

Do not trust binaries or installers downloaded from third-party mirrors.

### Verifying downloads

Every release publishes `SHA256SUMS` covering the CLI binaries, Linux packages, `Nookdeck.dmg`, `Nookdeck-Setup.exe`, and `Nookdeck.apk`, along with `Nookdeck.dmg.sha256` for the macOS disk image. The official install scripts and built-in updater verify SHA-256 checksums against `SHA256SUMS` automatically and abort on a mismatch.

To verify a downloaded file manually against `SHA256SUMS` or `Nookdeck.dmg.sha256`:

```sh
# macOS
shasum -a 256 Nookdeck.dmg
cat Nookdeck.dmg.sha256

# Linux
sha256sum -c --ignore-missing SHA256SUMS

# Windows (PowerShell)
Get-FileHash .\Nookdeck-Setup.exe -Algorithm SHA256
```

## Reporting a vulnerability

Do not report security vulnerabilities in public GitHub issues, pull requests, or discussions.

Use GitHub's private vulnerability reporting instead: on the repository page, open **Security**, then **Report a vulnerability** ([Security Advisories](https://github.com/howznguyen/nookdeck/security/advisories/new)). This aligns with [CONTRIBUTING.md](CONTRIBUTING.md#security).

Please include:

- The Nookdeck version (`nookdeck --version`) and operating system.
- Clear steps to reproduce the issue, or a minimal proof of concept.
- Potential impact and any suggested fix, if you have one.

We will acknowledge your report promptly and coordinate a fix and disclosure timeline with you.

## Code signing and privacy

- See [Code signing policy](README.md#code-signing-policy) for how releases are built and signed, team signing roles, and which binaries are covered.
- See [PRIVACY.md](PRIVACY.md) for every outbound connection, local file read, and optional install statistics.
- See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) for bundled third-party components and licenses.
