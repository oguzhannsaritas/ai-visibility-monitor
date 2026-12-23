# AI Visibility Monitor

Bu paylaşım **kaynak kodu** paketidir. Mevcut bir kullanıcının hesabını, parolasını, gerçek sonuçlarını veya çalışan Dot otomasyonunu içermez. Yeni kullanıcı kendi kimliklerini ve yetkilerini yapılandırır. Panel gerçek AI sohbetlerinin tam yanıtlarını, okunabilir orijinal ekran görüntülerini ve marka görünürlüğü analizini saklar. Bir sohbet botu veya cevap üreten model API entegrasyonu değildir.

## 1. Mac kurulumu

- macOS, Node.js 24.14+, npm, Apple Command Line Tools (Anahtar Zinciri yardımcı programı için). Bir terminalde bu klasöre geç. Klasörü paylaşılmayan, yalnız sana ait bir alana yerleştir.
- Bağımlılıkları kilit dosyasından kur: `npm ci --include=dev --ignore-scripts --no-audit --no-fund`.
- `npm run configure`: kendi bağlı Gmail adresini ve kendi Dotmail adresini ilgili istemlere gir. Graph owner isteğe bağlıdır; mevcut normal kurulumda Graph çalıştırılmaz. Bunlar **parola değildir**. Kimlik değerleri özel `.data/identity.json` dosyasına, 0600 izinleriyle yazılır; alanlar `gmailOwner`, `dotAddress`, `graphOwner` (isteğe bağlı). Dosyayı paylaşma. Yapılandırma bir adresi doğrulamaz, Dot hesabı yaratmaz ve dış dünyaya ileti göndermez.
- Gmail'i kullanmaya yetkili olduğundan ve kendi Dot'una Gmail bağlantısı verildiğinden emin ol. Google hesabında [iki adımlı doğrulama ve uygulama şifreleri](https://support.google.com/accounts/answer/185833) uygunsa yalnız bu uygulamaya özel bir şifre oluştur. Hesap korumasını gevşetme veya engeli aşma.
- `npm run gmail-self:connect -- "<KENDİ Gmail ADRESİN>"`. Yer tutucuyu gerçek adresinle değiştir. Yalnız kendi Mac'inde gizli terminal istemine uygulama şifresini gir; macOS Anahtar Zinciri'nde saklanır. Parolayı **sohbete, komut satırına, kod dosyasına veya ortam değişkenine yazma**. Bu adım e-posta göndermez.
- `npm run dev` ile başlat veya Başlat.command dosyasını aç. [Yerel panel](http://127.0.0.1:4317) yalnız loopback dinler. Pencereyi açık tut; Ctrl+C durdurur. Bağlantı sorunu varsa önce mevcut sunucunun doğru proje olduğuna bak, ilgisiz süreçleri kapatma.

## 2. Kendi Dot'unu bağla

[Dot köprüsü ve AI ajanı için eksiksiz görev talimatı](deploy/DOT-BRIDGE.md) içindeki sırayı uygula. Varsayılan kanal **Gmail → kendi Dotmail adresine bildirim** (`gmail-dot-notice`) olmalıdır. Kullanıcının Dot'u, dış göndericiden gelen kendi Dotmail bildirimini olay olarak almayı desteklemeli ve sahibi buna açıkça izin vermelidir. Gmail bağlayıcısında **o aynı bağlı hesaptaki doğrulanmış SENT kaydını** kontrol etmek gerekir. Dotmail adresi kullanıcının kendisine aittir; harici göndericiyi doğrulanmış Dot sahibi olarak varsayma. Bir Dot API anahtarı veya herkese açık webhook endpoint'i yoktur. Desteklenmeyen olay özelliği varsa köprü hazır değildir; manuel akışı seç.

## 3. Soru ve sonuç

Soru sor ekranında platform, hesap etiketi ve tam soruyu gir; taşıyıcı/alıcı özetini denetle. Gönder'e bilerek tıkla. Uygulama yalnız sabit rotada tek bir rastgele opak iş işareti yollar; soruyu ya da ekran görüntülerini postaya koymaz. Dot, doğrulanmış olaydan sonra yerel işi CLI ile alır ve atomik olarak üstlenir. Gmail 250 kabulü gerçek teslimi, okunmayı veya sonucu kanıtlamaz. Çift tıklama, kesinti, belirsiz yanıt veya engel otomatik tekrar gönderimi ya da başka taşıyıcıya geçiş oluşturmaz.

Kendi Dot'un gerçek bulut tarayıcısında, yetkili normal sohbet oturumu varsa sorguyu bir kez çalıştırır. Sağlayıcı model API'si, uydurma kaynak veya taklit ekran görüntüsü kabul edilmez. Tarayıcı erişimi veya sağlayıcının koşulları izin vermiyorsa engeli açıkça belirt. Mac ve panel sonuç yazılırken erişilebilir olmalıdır. Bu paket bir 7/24 sunucu, zamanlayıcı veya garanti edilen gözetimsiz ölçüm hizmeti değildir.

## 4. Elle aktarım: köprü mümkün değilse

Soru sor → resmi sohbeti kullanıcı kendisi açar, doğru hesapta soruyu sorar. Tam yanıt metnini kopyalar; gerçek konuşmadan okunabilir görüntüleri alır. Gerçek sonuç ekle akışında platform, hesap etiketi, soru, gözlenen model/arama bilgisi, tarih ve izinli tam yanıtı gir. Tahmin etme; bilinmeyen alanı bilinmiyor olarak kaydet. Yalnız gerekli konuşma görülsün; kullanıcıya ait başka sohbet, hesap detayı veya giriş bilgilerini görüntüleme. 1–4 orijinal PNG/JPEG; dosya başına en fazla 3 MiB, toplam 6 MiB. Veri doğrulaması başarısız olursa gerçek kaynağa geri dön; sahte görüntü kullanma. Geçmişte küçük görsele tıklayınca aynı panelde özgün piksellerle büyür; Escape kapatır.

## 5. Test, veri ve güvenlik

`npm run verify` tip denetimi, izole testler ve derleme yapar. Chrome kurulu ise `npm run e2e:gmail-notice` (önce build), `npm run e2e:real` ve panel testleri yerel geçici veritabanı ve sahte taşıyıcı kullanır; gerçek posta veya sağlayıcı oturumu değil. Normal panelde test kaydı bulunmaz; test fixture'ları izole kalır.

SQLite ve gerçek kanıtlar `.data/` içindedir; yalnız sahibi erişsin. Yedek/geri yükleme için [BACKUPS](deploy/BACKUPS.md), isteğe bağlı özel sunucu için [CONTAINER](deploy/CONTAINER.md) ve [NATIVE](deploy/NATIVE.md) belgelerini oku. Konteyner kurulumu Mac Keychain/Gmail bağlantısı veya Dot olay aboneliğini kendiliğinden taşımaz. Ağ portunu internete açma. [İlk mimari](AI-Visibility-Monitor-Mimari-ve-Veri-Modeli.md) bir tasarım belgesidir; hayata geçmeyen zamanlanmış toplayıcılar ve üretim hedeflerini mevcut işlev sanma.

Paylaşırken yalnız kod, kilit dosyası, doküman ve testleri dahil et; `.data`, `.env`, tarayıcı profili, Keychain çıktısı, token, yedek, gerçek DB/WAL/SHM, ekran görüntüsü, log, kullanıcı adresleri, bağlantı kimlikleri ve derleme bağımlılıklarını hariç tut.
