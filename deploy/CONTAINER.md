> **Paylaşım notu:** Bu bakım rehberi yerel kayıtların güvenli saklanmasını anlatır. Kişisel Gmail/Keychain kimlikleri ve Dot olay abonelikleri yedeğe veya konteynere dahil edilmez. Kendi kimlik kurulumunuzu ve olay doğrulamasını README ve DOT-BRIDGE rehberinden yapın.

# Docker Compose: özel gerçek kanıt paneli

Sunucuda tek bir uygulama çalışır. Kullanıcı, sağlayıcının kendi sohbetinde sorduğu sorunun yanıtını ve orijinal PNG/JPEG ekran görüntülerini panele aktarır. Konteyner sağlayıcıya sorgu göndermez; saatlik işçi, CAPTCHA geçişi veya otomatik oturum açma yoktur. Paneli kapalı Mac'ten bağımsız tutmak için **kendi kalıcı Linux sunucun** açık olmalıdır. Bu belgeler sunucu satın almaz veya dışarıya hizmet yayımlamaz.

## Kurulum

Gerekenler: çalışan Docker Engine ve Compose v2+, özel SSH erişimi, tek örneğe ayrılmış kalıcı yerel disk ve ilk imaj derlemesinde npm/Debian/Node imaj depolarına erişim. Compose örneğinin limitleri 2 CPU ve 1536 MiB RAM; hostun kendisi ve imaj derlemesi için de kaynak bırak. Fotoğraflar, yedekler ve geçici kopyalar büyür; diskte boşluk izle. Şu anki imaj Chromium'u da **içerir**, ancak normal panel Chromium **başlatmaz**, sağlayıcı oturumu kullanmaz. Kaynak arşivinde gerçek DB, hesap profili, parola, ekran görüntüsü veya `node_modules` bulunmaz.

Projeyi **sunucudaki** boş bir klasöre çıkar. Burada:

```sh
node deploy/init-secret.mjs             # ilk sefer; var olan dosyayı ezmez
docker compose config --quiet
docker compose build --pull monitor
docker compose up -d monitor
docker compose ps
docker compose port monitor 4317        # 127.0.0.1:4317
docker compose exec -T monitor id -u    # 1000
```

Parola varsayılan olarak `secrets/operator-password.txt` dosyasındadır; özel üst dizinin modu `0700` olmalı. Sağlanan yardımcı dosyayı burada `0444` olarak oluşturur: UID 1000 konteyner üzerinden okuyabilmeli. Özel dizinin izinlerini gevşetme. Hostta Node kullanmıyorsan kurumun gizli değer yöneticisinin sağladığı dosyanın **yalnız yolunu** `AVM_PASSWORD_FILE_ON_HOST` olarak ver. Parolayı Dockerfile, ortam değişkeni, URL, sohbet veya loga yazma.

İç sağlık ve kimlik doğrulamasını ayrı sınayabilirsin:

```sh
docker compose exec -T monitor node -e "fetch('http://127.0.0.1:4317/health').then(r=>r.text()).then(console.log)"
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:4317/
```

Konteyner içindeki sağlık yanıtı `{"ok":true,"mode":"cloud-evidence"}`; hosttaki kimliksiz panel isteği **401** olmalı. Health yalnız servis ve veri erişimidir, dış sağlayıcı doğrulaması değildir.

## Özel erişim

```sh
# Mac’te: yerel bağlantı noktasını uzak sunucunun loopback portuna taşır.
ssh -N -L 127.0.0.1:4317:127.0.0.1:4317 kullanici@sunucu
```

Kendi tarayıcında [127.0.0.1:4317](http://127.0.0.1:4317) adresini aç; istenince `operator` ve parolayı kullan. Mac'te 4317 doluysa önce yerel paneli kapat; tünelin iki tarafındaki port seçimi uygulama portuyla eşleşmeli. HTTP Basic bilgisini açık internetten taşıma, port eşlemesini `0.0.0.0` yapma. Sunucu tarafındaki portun yalnız loopback olduğu yukarıdaki komutla doğrulanabilir.

**İşlev testi:** Panelde **Soru sor** ile bir soru hazırla, normal sohbeti kendin açıp gönder. Yanıt tamamlanınca panele tam yanıtı ve iznin olan orijinal görüntüleri aktar. Ya da zaten elinde izinli kanıt varsa **Gerçek sonuç ekle**. Geçmişte metin ile görüntüyü aç, kanıt özetini ve marka isabetini denetle. Örnek kayıt veya E2E ekran görüntüsünü sağlayıcıdan alınan gerçek kanıt diye içeri aktarma.

## Kalıcılık, güncelleme ve geri dönüş

- `avm_data` adlı birim: SQLite, WAL/SHM, operatör kanıtlarının metinleri ve görüntü baytları. SQLite çalışırken sadece DB dosyasını kopyalama.
- `avm_profiles` normal akışta kullanılmayan ayrı birimdir. Buraya kişisel Chrome profili veya sağlayıcı çerezleri kopyalama. Hem veri hem profil dizini konteyner UID 1000 tarafından erişilebilir kalmalı; ana uygulamaya yedek bağlama.
- `docker compose stop` durdurur; `docker compose start` yeniden başlatır. `docker compose down` adlandırılmış birimleri korur. **`down -v` kullanma**: verileri siler. `restart: unless-stopped` host/daemon yeniden başlatılınca servisi geri getirebilir, elle durdurulmuş servis ayrıca başlatılmalıdır.
- Güncellemeden önce ayrı doğrulanmış yedek al; yeni sürümü build edip `docker compose up -d monitor` çalıştır. Paket kilidini ve yayın için onaylanan temel imaj digest'ini sakla. Yeniden başlatıp önceki bir kanıtı doğrula. Aynı SQLite dosyasına ikinci replika bağlama.

### Yedek

UID 1000 ve yetkili operatör tarafından erişilen **özel** yedek dizini hazırla. Normal host kullanıcısı UID 1000 ise örneğin `install -d -m 700 backups`. İmajın kendi bakım betikleri kullanılır; uygulama normal çalışırken de tutarlı online yedek alınabilir:

```sh
SNAPSHOT="avm-$(date -u +%Y%m%dT%H%M%SZ)"
docker compose run --rm --no-deps -v "$PWD/backups:/backups" monitor \
  node deploy/backup.mjs --data-dir /var/lib/avm/data --output "/backups/$SNAPSHOT"
```

Çıktı özel veridir; kaynak paketi olarak paylaşma. Yeni boş hedefe geri dönmek için servisi durdur, anlık görüntüyü salt okunur bağla ve `deploy/restore.mjs --from /backups/<adı> --to /var/lib/avm/data --offline` kullan. Mevcut veri biriminin üstüne yazma; **yeni/boş** birime yöneldiğini önce kontrol et. [Tam yedekleme ve geri yükleme rehberi](BACKUPS.md).

### Eski test verisini temizlemek gerekirse

Normal panel bunu zaten göstermez. Fiziksel temizlik için doğrulanmış yedek al ve servisi durdur. Önce sayılara bak:

```sh
docker compose stop monitor
docker compose run --rm --no-deps monitor node deploy/remove-fixture.mjs --data-dir /var/lib/avm/data
# Yalnız önizleme ve yedek kontrol edildiyse üstteki komuta --apply ekle.
docker compose start monitor
```

Araç yalnız doğrulanmış test kaynaklarını hedefler; karışık/belirsiz bağlantılar, elle eklenen gerçek kanıtlar ve kullanıcı tanımları korunur. Diskten adli düzeyde silme veya eski yedeklerin temizlenmesi anlamına gelmez.

## Güvenlik ve sınır

Konteyner root olmayan UID 1000, salt okunur kök dosya sistemi, bırakılmış Linux yetenekleri, `no-new-privileges`, geçici `/tmp`, CPU/RAM/PID limitleri ile çalışır. Bu bir ağ çıkış güvenlik duvarı değildir; gerekirse host ağ politikası eklenir. Giriş başarısızsa özel dosya ve birim sahiplerini kontrol et, uygulamayı root/privileged çalıştırma. Kapalı sağlayıcı adaptörlerini çalışır sanma: yeni entegrasyon için platform ve hesap kapsamındaki açık izin ile ayrı doğrulama gerekir. Otomatik tarayıcı **QA** testleri geçici ve ayrı test ortamında yürütülür; sonuçları bu sunucunun operatör verilerine eklenmez.
