#!/usr/bin/env bash
set -euo pipefail

action="$1"
root="$2"
stage="$3"
cd "$root"
[[ "$stage" == "$root"/.release.* && -d "$stage" ]]
files=(src node_modules package.json package-lock.json)
squash_migration=src/modules/squash/migrate-consolidation.cjs
squash_backup_ref="$stage/squash-backup.path"
squash_slug_migration=src/modules/squash/migrate-project-slugs.cjs
squash_slug_backup_ref="$stage/squash-slug-backup.path"

health() {
  [[ "$(curl -fsS --max-time 3 http://127.0.0.1:3001/healthz)" == OK ]]
}

restore_squash() {
  local script="$1" backup_ref="$2"
  if [[ -s "$backup_ref" ]]; then
    local backup migration
    backup="$(< "$backup_ref")"
    if [[ -s "$backup" ]]; then
      migration="$stage/$script"
      if [[ ! -f "$migration" ]]; then migration="$root/$script"; fi
      if ! NODE_PATH="$stage/node_modules:$root/node_modules" NODE_ENV=production node "$migration" --rollback "$backup"; then
        echo 'Squash data recovery requires inspection. The database backup and staged runtime were retained.' >&2
        return 1
      fi
    fi
  fi
}

restore() {
  echo 'Restoring previous backend files and PM2 process.' >&2
  pm2 stop crossworld_backend
  restore_squash "$squash_slug_migration" "$squash_slug_backup_ref" || return 1
  restore_squash "$squash_migration" "$squash_backup_ref" || return 1
  for file in "${files[@]}"; do
    if [[ -e "$stage/previous/$file" ]]; then
      if [[ -e "$file" ]]; then mv "$file" "$stage/failed-$file"; fi
      mv "$stage/previous/$file" "$file"
    fi
  done
  NODE_ENV=production pm2 restart crossworld_backend --update-env
  for i in $(seq 1 15); do
    if health; then
      pm2 save
      rm -rf -- "$stage"
      return
    fi
    sleep 2
  done
  echo 'The restored process failed its health check. The staging directory was retained.' >&2
  pm2 status
  return 1
}

case "$action" in
  activate)
    test -s .env
    pm2 describe crossworld_backend >/dev/null
    tar -xzf "$stage/backend-runtime.tgz" -C "$stage"
    node --check "$stage/src/app.js"
    NODE_ENV=production node -e '
      const stage = process.argv[1];
      require(stage + "/node_modules/dotenv").config({ quiet: true });
      require(stage + "/src/modules/squash/admission.js").verifyProductionAdmission();
    ' "$stage"
    node -e 'require.resolve("express", { paths: [process.argv[1]] })' "$stage"
    mkdir "$stage/previous"
    trap 'status=$?; if [[ "$status" != 0 ]]; then restore; fi; exit "$status"' EXIT
    # Stop first so the old process cannot read partially swapped dependencies.
    pm2 stop crossworld_backend
    # The conventional Squash release is the only deployment that needs this data cutover.
    if [[ -f "$stage/$squash_migration" ]] &&
      grep -Fxq 'ca3049b49f42f72664f9521d1d5f4f65a9a93e8b' src/release-revision.txt; then
      install -d -m 700 "$HOME/.squash-migration-backups"
      backup_dir="$(mktemp -d "$HOME/.squash-migration-backups/cutover.XXXXXXXX")"
      printf '%s\n' "$backup_dir/before.ejson" > "$squash_backup_ref"
      NODE_ENV=production node "$stage/$squash_migration" --apply "$backup_dir/before.ejson"
    fi
    if [[ -f "$stage/$squash_slug_migration" && ! -f "$squash_slug_migration" ]]; then
      install -d -m 700 "$HOME/.squash-migration-backups"
      backup_dir="$(mktemp -d "$HOME/.squash-migration-backups/project-slugs.XXXXXXXX")"
      printf '%s\n' "$backup_dir/before.ejson" > "$squash_slug_backup_ref"
      NODE_ENV=production node "$stage/$squash_slug_migration" --apply "$backup_dir/before.ejson"
    fi
    for file in "${files[@]}"; do
      mv "$file" "$stage/previous/$file"
      mv "$stage/$file" "$file"
    done
    NODE_ENV=production pm2 restart crossworld_backend --update-env
    for i in $(seq 1 15); do
      if health; then exit 0; fi
      sleep 2
    done
    pm2 status
    exit 1
    ;;
  finalize)
    pm2 save
    rm -rf -- "$stage" || echo 'The healthy release is active. Staging cleanup failed.' >&2
    ;;
  restore)
    restore
    ;;
  *)
    exit 2
    ;;
esac
