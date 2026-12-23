> **Paylaşım notu:** Bu bakım rehberi yerel kayıtların güvenli saklanmasını anlatır. Kişisel Gmail/Keychain kimlikleri ve Dot olay abonelikleri yedeğe veya konteynere dahil edilmez. Kendi kimlik kurulumunuzu ve olay doğrulamasını README ve DOT-BRIDGE rehberinden yapın.

# Yedekleme ve geri yükleme

**Ne korunur?** Soru, plan, hesap etiketi, koşular, tam yanıt, marka analizleri, Dot görevleri, yerel Mail işlem kayıtları ve ekran görüntüleri tek SQLite anlık görüntüsündedir. Uygulamanın parolası ve tarayıcı profili başka yerlerdedir: bu araçlar onları **okumaz ve yedeklemez**. Bir soruya ya da metin/görüntüye hassas bilgi girmişsen o içerik yedekte de vardır. Yedek şifreli değildir; ekipçe onaylanmış şifreli depolamada, yalnızca yetkili operatörün erişimiyle sakla.

Node.js 24.14+ ve sürümle dağıtılan güvenilir şema dosyaları (`server/schema.sql`, `server/schema-v5.sql`, `server/schema-v4.sql`, `server/schema-v3.sql`, `server/schema-v2.sql` ve `server/schema-v1.sql`) gerekir. Şema v4 ayrıca her işin yerel Mail devir kaydını (`submitting`, `submitted`, `unsent` veya `uncertain`), zamanlarını ve varsa güvenli hata kodunu saklar. Alıcı yapılandırması, Mail hesabı, parola ve yetki bilgisi bu tabloya yazılmaz; bunlar yedeğe de eklenmez. `submitted` sadece Mail’in isteği kabul ettiğidir; teslim, okunma veya sonuç kanıtı değildir. Şema v3, v2’deki kanıtlara ek olarak her tek seferlik Dot görevini durumu, gerçek sonuç bağlantısı veya engel nedeniyle birlikte korur. Bir görevin veya yedeğin varlığı tek başına sağlayıcıya sorunun gönderildiğini kanıtlamaz. Şema v2 ve sonrasında otomatik koşuların yanında **operatörün eklediği** tam yanıtı, gözlenen model/arama ve yakalama bilgilerini, marka isabetlerini ve orijinal PNG/JPEG baytlarını kayıpsız taşır. Bu veriler otomatik platform sorgusuyla karıştırılmaz. İçe aktarım etiketleri ve hash'ler kanıtın kaynağını bağımsız olarak doğrulamaz. Ek servis, paket, uzak bağlantı veya sağlayıcı oturumu kullanılmaz.

## Yedek al

Canlı SQLite veritabanını `cp` ile kopyalama: yeni kayıtlar henüz WAL dosyasında olabilir. Yedekleme aracı SQLite'ın online backup işleviyle tutarlı bir görüntü alır, **kopyayı** tek dosyalı hale getirir ve boşaltılmış sayfaları temizler. Uygulama çalışmaya devam edebilir. Büyük arşivlerde I/O yükü ve geçici alan gereksinimi olacağından sakin bir saat seç; yeni kopya ve sıkıştırma için yeterli disk alanı bırak.

Proje kökünde, host örneği:

```sh
umask 077
mkdir -p "$HOME/avm-backups"
SNAPSHOT="avm-$(date -u +%Y%m%dT%H%M%SZ)"
node deploy/backup.mjs --data-dir .data --output "$HOME/avm-backups/$SNAPSHOT"
```

`--data-dir` belirtilmezse `AVM_DATA_DIR`, o da yoksa proje içindeki `.data` kullanılır. `--output` **henüz var olmayan** bir dizin olmalı. Üst dizin önceden oluşturulmalı ve kullanıcı tarafından yazılabilir olmalı. Araç mevcut yedeğin üzerine yazmaz, eski yedekleri silmez.

Container örneği: Compose `monitor` hizmetinin kullandığı veri birimini kaynak olarak bağlar. Önce hostta özel bir `backups` dizini hazırla; konteynerin UID 1000 kullanıcısının yazabildiğini doğrula.

```sh
SNAPSHOT="avm-$(date -u +%Y%m%dT%H%M%SZ)"
docker compose run --rm --no-deps --entrypoint node \
  -v "$PWD/backups:/backups" monitor \
  deploy/backup.mjs --data-dir /var/lib/avm/data --output "/backups/$SNAPSHOT"
```

### Paketteki üç dosya

| Dosya | İçerik |
| --- | --- |
| `monitor.sqlite` | Yanıtların ve PNG/JPEG BLOB'larının yer aldığı doğrulanmış tam görüntü. |
| `manifest.json` | Zaman, sürüm, veri boyutu ve SHA-256 özeti, şema özeti, koşu/yanıt/görüntü sayıları ve envanter özeti. |
| `artifacts.ndjson` | Her görüntü için özetlenmiş kayıt referansları, sıra, boyut ve SHA-256. Yol, hesap etiketi, soru ve yanıt metni içermez. |

**Doğrulama:** Araç tanınan şemayı, SQLite bütünlüğünü ve dış anahtarları kontrol eder. Yanıt metinlerinin ve görüntü baytlarının özetlerini yeniden hesaplayıp veritabanındaki değerle karşılaştırır. Çıktıyı ancak işlem sıfır durum koduyla bittiyse yedek say. Yarım kalan dizini kullanma; yeni bir adla yeniden başlat. Güvenilir ayrı bir yerde saklanan makbuz/özet veya kurumun imza ve saklama sistemi olmadan, aynı paketteki SHA-256 değerleri **gönderenin kimliğini doğrulamaz**. Güvenilmeyen yedeği açma. Pakete başka dosya ekleme.

## Geri yükleme: önce yeni dizin, sonra kontrollü geçiş

1. **Eski birimi koru.** Hangi veri biriminin şu anda kullanıldığını not et, gerekirse güncel yedeğini al. Önce bir test ortamında geri yüklemeyi prova et. Uygulamayı ve tüm worker'ları bakım penceresinde normal biçimde durdur. `--offline` operatörün bunu yaptığını beyan eder; araç başka makinelerde çalışan süreçleri tespit edemez.
2. **Ayrı ve boş bir hedef hazırla.** Geri yükleme canlı dosyaya yazmaz. Yeni hedefin üst dizini var olmalı; dizin mevcutsa boş olmalıdır. Kullanıcıya ait rastgele bir dizini boşaltma. Sembolik bağlı dosyalar kabul edilmez.
3. **Sürüme göre doğrula.** Bu sürüm, v1–v6 yedeklerini açar. v5 tek seferlik Gmail self üstlenmelerini de taşır. Geri yükleme önce özgün şema sürümünü korur; eski veriler yeni uygulamada ilk açılışta eklemeli olarak v6’ya yükseltilir; eski işlere geriye dönük Mail kaydı eklenmez. v1/v2 arşivleri için v3 alanları aranmaz. v3 manifesti `dotJobCount` (Dot görevi) ile birlikte `operatorImportCount` (operatör aktarımı), `runCount` (otomatik koşu), toplam yanıt/görüntü sayılarını taşır. Sayılar farklı şeyleri ölçer; bitmemiş görev bir yanıt değildir. Görevin sorusu, anahtarı, engel nedeni ve hesap etiketi manifestte yer almaz. v2 ve v3 görsel envanterinde kaynak ve MIME tipi de bulunur. v4 manifestinde ayrıca `dotMailSubmissionCount` vardır: yalnız işlem rezervasyonlarını sayar, teslim edilen ileti sayısı değildir. Eski manifestlere bu alan eklenmez. Yeni sürüm yedeğini eski uygulamaya geri yükleme.  Araç yalnızca bilinen üç dosyayı kullanır. Geri yüklenecek baytları özel geçici dizine kopyalar; tüm özetleri, sabit uygulama şemasını, bütünlüğü ve envanteri tekrar kontrol eder. Şema, içerik veya sayaç farklıysa kurulum yapılmaz. Manifestten SQL, dosya yolu veya komut çalıştırılmaz. Doğrulanan dosya atomik olarak kurulur; mevcut bir dosyanın üstüne yazılmaz.
4. **Kontrollü aç.** Çıktı eski koşuları ve planların açık/kapalı durumunu olduğu gibi korur; ilk açılışta etkin planlar tekrar devreye girebilir. Dosya kurulumu servisi kendiliğinden başlatmaz. Yeni veriyi operatör olarak açtıktan sonra ilgili koşu, yanıt, ekran görüntüsü ve sonraki planlı zamanı kontrol et. Eski birimi silmeden sakla; geri dönmek için hizmeti tekrar durdurup eski veri dizinine yönelt.

Host örneği:

```sh
node deploy/restore.mjs --from "$HOME/avm-backups/$SNAPSHOT" \
  --to "$HOME/avm-data-restored" --offline
# Kontrollerden sonra başlatılacak uygulamanın AVM_DATA_DIR değerini yeni dizine ayarla.
```

Container örneği: önce **kullanılmayan**, yeni bir birim adı seç. `docker volume create` var olan bir adı da döndürür; çıktısı tek başına yeni birim kanıtı değildir. Araç dolu hedefi ayrıca reddeder.

```sh
docker compose stop monitor
RESTORED="avm-restore-$(date -u +%Y%m%dT%H%M%SZ)"
docker volume create "$RESTORED"
docker run --rm --read-only --network none --cap-drop ALL \
  --security-opt no-new-privileges:true --user 1000:1000 --entrypoint node \
  -v "$PWD/backups:/backups:ro" -v "$RESTORED:/var/lib/avm/data" \
  ai-visibility-monitor:local deploy/restore.mjs \
  --from "/backups/$SNAPSHOT" --to /var/lib/avm/data --offline
```

UID 1000 yeni birime yazamıyorsa birim sahibini yetkili altyapı yöneticinle düzenle; herkese yazma izni verme. Geri yükleme başarılı olduğunda **asıl Compose dosyasının halen eski birimi kullandığını** unutma. Yeni `RESTORED` birimini hizmetin `/var/lib/avm/data` yoluna eşleyecek ayrı bir Compose override hazırla; `docker compose ... config` ile kontrol et, sonra hizmeti bu konfigürasyonla yeniden oluştur. Parola dosyasını onaylı gizli bilgi deposundan, bu paketten bağımsız olarak sağla. Prova yaparken gerçek sağlayıcı oturumları açma.

## Mail işlemlerinde geri dönüş sınırı

Geri yükleme yalnız seçilen anlık görüntünün durumunu getirir. Yedek alındıktan sonra Mail bir isteği kabul etmişse daha eski kopyada bu bilgi olmayabilir. Eski yedeğe dönmek gerçek dünyadaki gönderimi geri almaz. Böyle bir durumda otomatik tekrar gönderme; bağımsız, yetkili kayıtla durumu uzlaştırmadan eski bir işi yeniden başlatma. `submitting` ya da `uncertain` teslim edildi veya edilmedi anlamına gelmez. Eksik alıcı/hesap yapılandırmasını da kaynak arşivinden değil, yetkili özel ayarlardan sağla. Yedek doğrulama ve temizlik araçlarının hiçbiri e-posta göndermez.

## Otomatik test

```sh
node --disable-warning=ExperimentalWarning --test test/backup.test.ts
```

Testler v1/v2/v3 tarihsel çıktılarının yeniden açılmasını ve v4’ün dört ayrı Mail durumunun kayıpsız dönmesini doğrular. Test esnasında Mail’e veya posta kutusuna bağlanılmaz. Testler gerçek kullanıcı verisi yerine geçici dizinler ve sentetik örnekler kullanır. Önceki sürümlerden alınmış v1/v2 test yedekleri ile v3 görevleri, örnek yanıt ve görüntüler geri yüklenir; görevin durum/sonuç/engel ilişkileri de doğrulanır. WAL açıkken kaydedilen bir koşunun tam yanıtını ve PNG baytlarını geri yükledikten sonra karşılaştırır. Var olan hedefi, eksik bakım onayını, yanlış özeti, envanter değişikliğini, tutarsız sayacı ve uygulama dışı şemayı reddettiğini de sınar. Bu testlerin geçmesi, seçtiğin sunucuda disk kapasitesini veya yedekleme sıklığını doğrulamaz. Bu paket bir otomatik yedekleme takvimi kurmaz.
