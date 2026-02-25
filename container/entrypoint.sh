#!/bin/bash
set -e

# Configure git credentials for Gitea access
if [ -n "$GITEA_TOKEN" ] && [ -n "$GITEA_HOST" ]; then
  _user="${GITEA_USER:-nanoclaw-bot}"

  # Write credential store for git clone/push (0600, node:node)
  printf 'https://%s:%s@%s\n' "$_user" "$GITEA_TOKEN" "$GITEA_HOST" \
    > /home/node/.git-credentials
  chmod 600 /home/node/.git-credentials

  # Write token file for Gitea API calls (0600, node:node)
  printf '%s' "$GITEA_TOKEN" > /home/node/.gitea-token
  chmod 600 /home/node/.gitea-token

  git config --global credential.helper 'store --file /home/node/.git-credentials'
  git config --global user.name "${GITEA_GIT_NAME:-NanoClaw Agent}"
  git config --global user.email "${GITEA_GIT_EMAIL:-${_user}@${GITEA_HOST}}"

  # Clear token from environment — agent reads from files only
  unset GITEA_TOKEN
fi

# Compile agent-runner TypeScript
cd /app && npx tsc --outDir /tmp/dist 2>&1 >&2
ln -s /app/node_modules /tmp/dist/node_modules
chmod -R a-w /tmp/dist

# Read secrets from stdin (Docker mode) and launch agent
cat > /tmp/input.json
node /tmp/dist/index.js < /tmp/input.json
