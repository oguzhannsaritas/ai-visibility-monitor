> **Paylaşım notu:** Bu bakım rehberi yerel kayıtların güvenli saklanmasını anlatır. Kişisel Gmail/Keychain kimlikleri ve Dot olay abonelikleri yedeğe veya konteynere dahil edilmez. Kendi kimlik kurulumunuzu ve olay doğrulamasını README ve DOT-BRIDGE rehberinden yapın.

# Docker olmadan: özel Linux sunucusu

Kendi kalıcı Linux sunucuna tek kullanıcılı **gerçek kanıt panelini** kurarsın. Platform sohbetini sen kullanırsın; sunucu sana ait soruyu, cevabı, orijinal PNG/JPEG’i ve analizi özel veritabanına kaydeder. Sağlayıcıya giriş yapmaz, saatte bir sorgu göndermez. Mac'i kapatınca sunucudaki panel ve kayıtlar kalır; SSH tünelini daha sonra yeniden açarsın. Geçici bir çalışma ortamına kurmak sürekli barındırma garantisi vermez.

## 1. Servisi çalıştır

Gerekenler: Node.js **24.14+**, npm, tek sunucuda kalıcı yerel disk (SQLite için paylaşımlı NFS disk değil), SSH ve root olmayan servis kullanıcısı. Normal panel için sunucuda Chrome veya Playwright tarayıcı kurulumu **gerekmez**. Kod arşivini boş bir klasöre çıkar. Proje klasöründe:

```sh
node -v && npm -v
npm ci --include=dev --ignore-scripts --no-audit --no-fund
npm run build
node deploy/init-secret.mjs          # ilk kurulum; var olan parolayı ezmez
export AVM_MODE=cloud NODE_ENV=production AVM_BIND_HOST=127.0.0.1 PORT=4317
export AVM_CLOUD_USER=operator AVM_PASSWORD_FILE="$PWD/secrets/operator-password.txt"
export AVM_DATA_DIR="$PWD/.data"
npm start
```

İlk başlatmada yeni veri dizini yaratılır. Parola, mevcut kullanıcı veritabanı, hesap oturumu veya gerçek ekran görüntüsü dağıtımla gelmez. Parola özel dizinde tutulur; kullandığın SSH kanalıyla güvenli şekilde parola yöneticine aktar. URL, sohbet, komut argümanı veya günlüğe yazma. İki ayrı servis örneğini aynı SQLite dosyasına bağlama.

Başka bir **sunucu terminalinde** kontrol et:

```sh
curl -fsS http://127.0.0.1:4317/health
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:4317/
```

Normal sonuçlar sırasıyla `{"ok":true,"mode":"cloud-evidence"}` ve kimliksiz istek için **401**. Bu, özel servisin ve veritabanının açıldığını doğrular; dış sitelerle entegrasyon veya veri toplandığı anlamına gelmez.

## 2. Kendi bilgisayarından bağlan

```sh
ssh -N -L 127.0.0.1:4317:127.0.0.1:4317 SSH_KULLANICISI@SUNUCU
```

Tünel açıkken [127.0.0.1:4317](http://127.0.0.1:4317) adresine git, tarayıcı sorunca özel sunucunun operatör bilgilerini gir. Yerel ve uzak portu eşleştir; Mac'te aynı portu kullanan yerel panel varsa önce kapat. Portu internete açma. Panelde **Soru sor** veya eldeki kanıt için **Gerçek sonuç ekle** ile [ilk gerçek kayıt akışını](../README.md#ilk-gerçek-kaydını-ekle) dene. Model ve arama bağlamını yalnız gözleyebildiğin kadarıyla kaydet. Gerçek veriyi yalnız yetkili olduğun kapsamda taşı.

## 3. Sürekli çalıştırma

1. [systemd örneğindeki](ai-visibility-monitor.service.example) kullanıcı, Node yolu ve dizinleri hosta uyarlayarak kaynağı + bağımlılıkları + `dist/web` derlemesini `/opt/ai-visibility-monitor` altına al. `server/schema.sql`, `server/schema-v3.sql`, `server/schema-v2.sql` ve `server/schema-v1.sql` birlikte olmalı. Örnekteki Chromium ortam değişkeni normal panel için kullanılmaz.
2. Hedefte ayrı, etkileşimsiz `avm` hesabı ve servis tarafından okunabilir `/etc/avm/operator-password.txt` dosyası sağla (ör. sahiplik `root:avm`, mod `0440`). Kaynak/derleme dizini servis için salt okunur, kalıcı veri ve servis çalışma dizinleri ise özel ve yazılabilir olmalı. Parola otomatik döndürülmez.
3. Yetkili yönetici örneği `/etc/systemd/system/ai-visibility-monitor.service` olarak kurar. Ön plandaki denemeyi kapattıktan sonra `systemctl daemon-reload`, `systemctl enable --now ai-visibility-monitor`, ardından `systemctl status ai-visibility-monitor` çalıştırır.
4. Yeni bir özel kayıt ekleyip görünür sonuç, metin ve görüntüyü doğrula. Servisi kontrollü yeniden başlattıktan sonra kaydı tekrar aç. Testten sonra ayrıca [yedek ve boş dizine geri yükleme](BACKUPS.md) denemesi yap. Kalıcı veri birimi ve hedef dışına özel, şifreli yedek yoksa makine kaybına karşı koruma kurulmuş değildir.

## Bakım ve QA

- Test pilotundan kalan veriler normal ekranda görünmez. Yalnız gerçekten gerekiyorsa uygulamayı kapat, ayrı bir doğrulanmış yedek al ve `node deploy/remove-fixture.mjs --data-dir /mutlak/veri` ile silinecek adetleri **önizle**. İnceledikten sonra aynı komuta `--apply` eklenebilir. Başlangıç sırasında temizlik çalışmaz.
- Normal panelin operatör akışı, siteye giriş yapmadan izole verilerle `npm run e2e:real:cloud` ile sınanabilir. Ayrı fixture tarayıcı testi geçici veri dizininde ve geçici test parolasıyla yapılır. Yalnız bunun için sandbox'ı çalışan Chrome/Chromium kurulu olmalı: `AVM_CHROME_PATH=/usr/bin/chromium npm run e2e:cloud`. Testin yerel sayfa/örnek yanıtı gerçek sağlayıcı sonucu değildir; üretim veritabanına yönlendirme.
- İsteğe bağlı `AVM_PROVIDER_REVIEW_FILE` bir yetki **kaydını** gösterebilir; geçerli bir kayıt dahi otomatik toplama adaptörü etkinleştirmez. İzin belgesi veya sırları kaynak arşivinde tutma.
