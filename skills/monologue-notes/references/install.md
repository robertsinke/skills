# Installing and onboarding the Monologue CLI

## Preferred

Install pinned release `v0.3.0` from `MonologueInc/monologue-toolkit`. `EveryInc/monologue-toolkit` redirects to that repository. Download the archive and `checksums.txt` from the same release, verify the checksum, then install the binary. Do not pipe a remote install script into a shell.

```bash
TAG=v0.3.0
REPO=MonologueInc/monologue-toolkit
case "$(uname -s)" in
  Darwin) os=darwin ;;
  Linux) os=linux ;;
  *)
    echo "For Windows, download monologue_windows_amd64.zip or monologue_windows_arm64.zip and checksums.txt from https://github.com/${REPO}/releases/tag/${TAG}, verify the zip, and put monologue.exe on PATH." >&2
    exit 1
    ;;
esac
case "$(uname -m)" in
  x86_64|amd64) arch=amd64 ;;
  arm64|aarch64) arch=arm64 ;;
  *) echo "Unsupported architecture: $(uname -m)" >&2; exit 1 ;;
esac
asset="monologue_${os}_${arch}.tar.gz"
base="https://github.com/${REPO}/releases/download/${TAG}"
dir="$(mktemp -d)"
curl -fsSL -o "$dir/$asset" "$base/$asset"
curl -fsSL -o "$dir/checksums.txt" "$base/checksums.txt"
(
  cd "$dir"
  if command -v shasum >/dev/null 2>&1; then
    expected="$(awk -v f="$asset" '$2 == f { print $1 }' checksums.txt)"
    actual="$(shasum -a 256 "$asset" | awk '{ print $1 }')"
    [ -n "$expected" ] && [ "$actual" = "$expected" ] || { echo "Checksum verification failed for $asset" >&2; exit 1; }
  else
    grep "  ${asset}$" checksums.txt | sha256sum -c -
  fi
)
install_dir="${INSTALL_DIR:-$HOME/.local/bin}"
mkdir -p "$install_dir"
tar -xzf "$dir/$asset" -C "$dir"
install -m 755 "$dir/monologue" "$install_dir/monologue"
rm -rf "$dir"
```

Release `v0.3.0` publishes `checksums.txt` plus `monologue_<os>_<arch>.tar.gz`. The archive contains `monologue` and `README.md`. Put `$HOME/.local/bin` on `PATH` if the new binary is not found.

## Alternative

The Go module path is still `github.com/EveryInc/monologue-toolkit`. This build is not checksum-verified:

```bash
go install github.com/EveryInc/monologue-toolkit/cli/cmd/monologue@v0.3.0
```

## Onboarding

The user must run this command in their own interactive terminal:

```bash
monologue onboarding
```

The CLI stores credentials in your user config directory under `monologue/config.json`.

An agent must never ask for the token in chat or put it in a command, tool call,
log, or response. If onboarding is required, pause and wait for the user to
confirm that the interactive command completed. There is intentionally no
agent-driven or non-interactive onboarding flow.

For development against another environment, the user may override only the
base URL without exposing credentials:

```bash
export MONOLOGUE_API_BASE_URL="https://api.monologue.to"
```
