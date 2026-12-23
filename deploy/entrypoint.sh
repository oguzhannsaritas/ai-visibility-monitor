#!/bin/sh
set -eu
umask 077
fail() { printf '%s\n' "AVM: $*" >&2; exit 1; }

[ "$(id -u)" -ne 0 ] || fail "Uygulama root olarak çalıştırılamaz."
[ "${AVM_MODE:-}" = cloud ] || fail "Konteyner AVM_MODE=cloud gerektirir."
[ "${AVM_BIND_HOST:-}" = 0.0.0.0 ] || fail "Compose yayınını yalnızca host loopback'e bağlayın; iç bind 0.0.0.0 olmalı."
[ -n "${AVM_CLOUD_USER:-}" ] || fail "İşletim hesabı tanımlı değil."
[ -f "${AVM_PASSWORD_FILE:-}" ] && [ -r "${AVM_PASSWORD_FILE:-}" ] && [ -s "${AVM_PASSWORD_FILE:-}" ] \
  || fail "Parola dosyası eksik/boş veya konteyner kullanıcısı dosyayı okuyamıyor."
[ -d "$AVM_DATA_DIR" ] && [ -w "$AVM_DATA_DIR" ] || fail "Kalıcı veri dizini yazılabilir olmalı."
[ -d "$AVM_PROFILE_DIR" ] && [ -w "$AVM_PROFILE_DIR" ] || fail "Ayrı profil birimi yazılabilir olmalı."
[ -x "$AVM_CHROME_PATH" ] || fail "Chromium bulunamadı."
mkdir -p "$HOME" "$XDG_CONFIG_HOME" "$XDG_CACHE_HOME" "$XDG_RUNTIME_DIR"
chmod 700 "$HOME" "$XDG_RUNTIME_DIR"
exec "$@"
