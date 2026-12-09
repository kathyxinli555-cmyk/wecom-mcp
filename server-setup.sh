#!/bin/sh
# Run once on the server as vendorops: sh ~/server-setup.sh
# Installs a gate so the wecom-mcp key can only run `wecom-cli message|smartsheet|contact ...`.
set -eu
mkdir -p ~/bin ~/.ssh
chmod 700 ~/.ssh

cat > ~/bin/wecom-mcp-gate.sh <<'GATE'
#!/bin/sh
# Forced command for the wecom-mcp SSH key. Subcommand words come from
# SSH_ORIGINAL_COMMAND (letters, digits, -, _ and spaces only); JSON payload comes on stdin.
set -f
cmd=${SSH_ORIGINAL_COMMAND:-}
case "$cmd" in
  ""|*[!a-z0-9_\ -]*) echo "wecom-mcp-gate: denied" >&2; exit 2 ;;
esac
set -- $cmd
case "$1" in
  message|smartsheet|contact) ;;
  *) echo "wecom-mcp-gate: denied" >&2; exit 2 ;;
esac
export WECOM_CLI_CONFIG_DIR=/home/vendorops/.config/wecom
payload=$(cat)
if [ -n "$payload" ]; then
  exec /home/vendorops/.local/bin/wecom-cli "$@" --json "$payload"
fi
exec /home/vendorops/.local/bin/wecom-cli "$@"
GATE
chmod 700 ~/bin/wecom-mcp-gate.sh

KEY='ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIChvFs/X4XMja04GD2HMqoKsnpisPgsUSRne36ePkgIL wecom-mcp'
touch ~/.ssh/authorized_keys
chmod 600 ~/.ssh/authorized_keys
grep -qF "$KEY" ~/.ssh/authorized_keys || \
  echo "restrict,command=\"/home/vendorops/bin/wecom-mcp-gate.sh\" $KEY" >> ~/.ssh/authorized_keys
echo "WECOM_MCP_SETUP_OK"
