# Contributing

1. Fork, create a branch, and open a pull request to `main`.
2. Checks run: build, end-to-end tests, CodeQL security scan, and dependency review.
3. When they pass, the pull request merges automatically. No one needs to press a button.
4. Changes to the checks, tests, scripts or build files also need the owner's approval (see `.github/CODEOWNERS`).

First-time contributors may need the owner to approve the check run; this is GitHub's default.

Rules: add a test for new behaviour, keep dependencies few, never commit secrets,
and only contribute code you have the right to license under MIT. Do not copy code or
assets from commercial printing products.

## For the maintainer

Passing checks does not prove code is safe. **Read the diff since the last tag before releasing**,
because shop owners run what you tag:

```
git log -p v0.1.0..main
git tag v0.2.0
git push origin v0.2.0
```
