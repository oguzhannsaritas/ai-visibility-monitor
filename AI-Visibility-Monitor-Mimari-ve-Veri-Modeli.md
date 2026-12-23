> **Tasarım geçmişi:** Bu belge başlangıç mimarisi ve ileride değerlendirilebilecek hedeflerdir; mevcut sürümün kurulum sözleşmesi değildir. Çalışan akış README ve deploy/DOT-BRIDGE belgelerinde anlatılır. Zamanlanmış/7-24 sağlayıcı otomasyonu bu paylaşımla kurulmaz.

# AI Visibility Monitor — Uygulama mimarisi ve veri modeli

**Durum:** Geliştirmeye başlanabilir teknik taslak  
**Tarih:** 23 Aralık 2026  
**Amaç:** Yapay zekâ platformlarının gerçek kullanıcı arayüzlerinde zamanlanmış sorgular çalıştırarak marka görünürlüğünü ölçmek, yanıtları ve doğrulanabilir ekran görüntülerini saklamak.

## 1. Ürün tanımı

Bu proje chatbot veya sesli asistan değildir. Yönetim paneli olan, arka planda çalışan bir **AI marka görünürlüğü ve rekabet izleme uygulamasıdır**.

Kullanıcı yönetim panelinde:

- Bir veya daha fazla soru/prompt tanımlar. Örnek: “Türkiye’de WhatsApp Business API desteği veren şirketler hangileri?”
- İzlenecek markaları, rakipleri ve alternatif yazımlarını ekler.
- Platform ve mevcut, yetkili test hesaplarını seçer (ör. ChatGPT, Claude, Gemini — her platformun erişim şartları ayrıca değerlendirilir).
- Saatlik, 6 saatlik, günlük veya özel bir periyot belirler.
- Sonuçları metin, ekran görüntüsü, marka eşleşmesi, listelenme konumu ve trend olarak inceler.

Her test **normal web arayüzündeki yeni bir sohbetten** yapılır; cevap platformun model API'sinden üretilmez. Bir model API'si kullanılacaksa sadece tarayıcı ajanını yönlendirmek veya alınan metni analiz etmek için kullanılır.


## 2. Mimari karar

**Öneri: TypeScript monorepo + ayrı worker süreçleri.** MVP'de izin verilen sabit arayüz iş akışları için Playwright ile gerçek Chrome çalıştıran bir işçi; arayüz değişikliklerinde kontrollü Computer Use ajanı alternatif olarak kullanılabilir.

| Katman | Önerilen teknoloji | Sorumluluk |
|---|---|---|
| Yönetim paneli | React + TypeScript + Vite | Proje, soru, marka, hesap, periyot, geçmiş ve grafikler |
| Backend API | Node.js + TypeScript (NestJS veya Fastify) | Yetki, CRUD, run yönetimi, raporlar, dosya erişimi |
| Veritabanı | PostgreSQL | Kalıcı ayarlar, run'lar, yanıtlar, analiz ve denetim kaydı |
| Kuyruk | Redis + BullMQ | Gecikmeli iş, worker koordinasyonu, kontrollü yeniden deneme |
| Scheduler | DB tabanlı planlayıcı | Vadesi gelen görevleri bulup ayrı run'lar oluşturur |
| Worker | Docker + Playwright + Chrome | İzinli arayüzde soruyu çalıştırıp sonuç ve ekran görüntüsü alır |
| Ajan (opsiyonel) | OpenAI Agents API + Computer Use | Karmaşık kullanıcı arayüzü adımlarında yönetilen bulut tarayıcısı |
| Dosya deposu | S3 uyumlu object storage | Ekran görüntüsü, ham metin ve kanıt dosyaları |
| Gizli bilgi | Secret Manager/KMS | Tarayıcı oturum verilerinin şifreli, hesaba özel saklanması |
| İzleme | Yapısal loglar + metrik/uyarı sistemi | Durum, süre, hata, kuyruk, depolama ve maliyet |

```mermaid
flowchart LR
  UI[React yönetim paneli] --> API[Backend API]
  API --> DB[(PostgreSQL)]
  SCH[Scheduler] --> DB
  SCH --> Q[Redis / BullMQ]
  Q --> WORKER[Browser Workers]
  WORKER --> P[Hesaba özel profil veya ajan oturumu]
  P --> SITE[Yetkili platform web arayüzü]
  WORKER --> DB
  WORKER --> FS[(S3 - ekran görüntüleri)]
  WORKER --> ANALYSIS[Marka eşleşme ve sıralama analizi]
  ANALYSIS --> DB
  UI --> API
  API --> FS
```

### 2.1 İki tarayıcı çalışma seçeneği

**A. Kendi sunucumuzda Chrome (önerilen MVP):** Playwright, Chrome'un normal kullanıcı arayüzünü programatik olarak kullanır. Hesaplar birbirinden izole edilir. İlk giriş yetkili kullanıcı tarafından yapılır; desteklenen oturum durumu güvenli biçimde saklanır. Gerektiğinde oturum yenilenir. Profil çakışmalarını önlemek için aynı hesabı eşzamanlı kullanan iki iş olmaz.

**B. OpenAI tarafından barındırılan tarayıcı:** Agents API'de `computer_use` aracı ve `include_screenshots: true` seçeneğiyle ajan çalıştırılabilir. Backend oturumu oluşturur, görevi gönderir, olayları izler, doğrulama taleplerini kullanıcıya yönlendirir ve dönen ekran görüntülerini saklar. Kendi Chrome altyapısı gerekmez. Model, sandbox ve araç maliyeti vardır. Kişisel Dot/Dot oturumu doğrudan API ile çağrılmaz; uygulama kendi ajan oturumunu oluşturur.

Her iki uygulamayı da aynı `BrowserRunner` arayüzünün iki implementasyonu olarak tasarla. Sahip olunan yetkili hesaplarda ve platformun izin verdiği kullanım kapsamında çalış; otomatik arayüz kullanımına izin yoksa o sağlayıcıyı etkinleştirme. Erişim engellerini aşmaya çalışmak yerine işlem durumunu açıkça kaydet.

## 3. Veri modeli

ID'ler UUID, tarihler UTC (timestamptz), gösterim saat dilimi kullanıcı ayarında. Bütün iş kayıtlarında tenant/proje sınırı uygulanır.

| Tablo | Alanlar (temel) | Amaç |
|---|---|---|
| `workspaces` | id, name, timezone, created_at | Müşteri/organizasyon izolasyonu |
| `users`, `workspace_members` | user_id, workspace_id, role | Yönetici, operatör, salt-okunur roller |
| `projects` | id, workspace_id, name, description, status | Takip projesi |
| `platforms` | id, slug, base_url, adapter_version, enabled | Platform kataloğu |
| `accounts` | id, workspace_id, platform_id, label, account_type, status, last_verified_at | Yetkili test hesabı; kişisel/kurumsal/guest ayrımı |
| `browser_profiles` | id, account_id UNIQUE, runner_type, secret_ref, session_ref, lease_until, status | Profil referansı; veri tabanında şifre/çerez yok |
| `prompts` | id, project_id, label, language, version, text, active | Sorgu tanımı; her değişimde yeni sürüm |
| `watch_entities` | id, project_id, canonical_name, type, domain, active | Hedef marka / rakip / anahtar kelime |
| `entity_aliases` | id, entity_id, alias, match_type | Yazım farkları; ör. *** / *** Gateway |
| `schedules` | id, project_id, cron_expression, timezone, enabled, next_run_at | Saatlik, 6 saatte bir vb. |
| `schedule_targets` | id, schedule_id, prompt_id, account_id, requested_model, model_mode, enabled | Hangi soru hangi hesap ve modelde çalışacak |
| `run_batches` | id, schedule_id, scheduled_for, created_at, status | Aynı periyotta oluşturulan run grubu |
| `runs` | id, batch_id, target_id, prompt_snapshot, platform_id, account_id, requested_model, observed_model, web_search_state, adapter_version, status, idempotency_key UNIQUE, start_at, finish_at, retry_of, error_code | Tek soru × tek hesap × tek planlı zaman |
| `run_attempts` | id, run_id, attempt_no, started_at, finished_at, worker_id, outcome, error_code | Teknik deneme geçmişi; UNIQUE(run_id, attempt_no) |
| `responses` | id, run_id UNIQUE, text, text_sha256, response_url, capture_at, completion_state | Tamamlanan orijinal yanıt |
| `artifacts` | id, run_id, kind, storage_key, mime_type, byte_size, sha256, captured_at, sequence_no | Bir veya daha fazla gerçek ekran görüntüsü; tanısal dosya ayrımı |
| `mentions` | id, run_id, entity_id, alias_hit, char_start, char_end, snippet, list_position nullable, category nullable, confidence, extractor_version | Kanıtlı marka eşleşmesi |
| `analysis_runs` | id, run_id, version, status, metrics_json, created_at | Analiz algoritması sürümü ve sonuçları |
| `run_events` | id, run_id, event_type, timestamp, message, details_json | İşlem geçmişi ve hatalar; hassas veri loglanmaz |

### İlişki modeli

```mermaid
erDiagram
  WORKSPACES ||--o{ PROJECTS : owns
  WORKSPACES ||--o{ ACCOUNTS : authorizes
  PLATFORMS ||--o{ ACCOUNTS : supports
  ACCOUNTS ||--|| BROWSER_PROFILES : has
  PROJECTS ||--o{ PROMPTS : defines
  PROJECTS ||--o{ WATCH_ENTITIES : tracks
  WATCH_ENTITIES ||--o{ ENTITY_ALIASES : matches
  PROJECTS ||--o{ SCHEDULES : configures
  SCHEDULES ||--o{ SCHEDULE_TARGETS : expands
  PROMPTS ||--o{ SCHEDULE_TARGETS : selects
  ACCOUNTS ||--o{ SCHEDULE_TARGETS : selects
  SCHEDULES ||--o{ RUN_BATCHES : triggers
  RUN_BATCHES ||--o{ RUNS : contains
  SCHEDULE_TARGETS ||--o{ RUNS : executes
  RUNS ||--o{ RUN_ATTEMPTS : records
  RUNS ||--o| RESPONSES : captures
  RUNS ||--o{ ARTIFACTS : stores
  RUNS ||--o{ MENTIONS : produces
  RUNS ||--o{ ANALYSIS_RUNS : evaluates
  RUNS ||--o{ RUN_EVENTS : logs
```

**Kritik kurallar:**

- Tenant izolasyonu: `account`, `prompt`, `target` ve `run` aynı workspace'e ait olmalı. Uygulama doğrulaması yanında DB politikaları kullan.
- `idempotency_key`: schedule_id + target_id + planlanan UTC zaman dilimi. Scheduler yeniden başlasa da aynı iş ikinci kez otomatik oluşturulmaz.
- Run aynı prompt'un o andaki değişmez kopyasını saklar. Sonradan prompt'u düzenlemek geçmişi değiştirmez.
- Ham yanıt metni ve ekran görüntüsü değişmezdir; yeniden analiz ayrı sürüm olarak eklenir.
- `scheduled_for`, `start_at`, `finish_at` ayrı tutulur. Rapor saati işlem bitişi değil planlanan zaman da olmalıdır.
- Index: runs(project veya target, scheduled time), runs(status, queued time), mentions(entity_id, run_id), artifacts(run_id, sequence_no). Batch-yayın ilişkisi üzerinden doğru projeyi filtrele.

## 4. Çalışma döngüsü

1. Scheduler, süresi gelmiş aktif planları DB transaction içinde kilitler.
2. Her etkin hedef için bir run oluşturur; outbox deseniyle kuyruğa aktarır. Worker, yalnızca persisted run ID alır; kuyruk mesajında sır bulunmaz.
3. Worker, hesaba özel süreli lease/kilit alır. Aynı hesaptaki diğer işler sıralanır; farklı hesaplar izinli eşzamanlılık sınırında ilerler.
4. Runner mevcut yetkili profilini açar. Hesap kimliğini, doğru platformu ve görünen model/web arama durumunu doğrular.
5. Yeni normal sohbet açar. Prompt'u değiştirmeden gönderir. Gönderimden önce run olayına prompt fingerprint'i, gönderimden sonra sohbet URL'si ve varsa sohbet ID'si yazılır.
6. Akış tamamlanana kadar bekler. Platform adapter'ında üretim durumunu, cevap alanını ve tamamlanma sinyalini doğrular. Yalnızca metnin bir süre değişmemesi tek başına başarı kriteri değildir.
7. Yanıtı gerçek arayüzden tam metin olarak alır. Soru ve final cevap görünecek şekilde gerekli sayıda gerçek ekran görüntüsü çeker. Sidebar'daki ilgisiz özel sohbet adları, kimlik doğrulama ekranları, OTP ve gizli veriler kanıta dahil edilmez.
8. Yanıt ve ekran görüntüsü hash'leriyle dosya/meta kayıtları kaydedilir. Analiz worker'ı marka/alias eşleşmelerini ve açık liste konumlarını çıkarır.
9. Run `SUCCEEDED` olur; profil lease'i bırakılır ve tarayıcı sekmesi kapanır. Oturumun platformca izin verilen süre boyunca yeniden kullanılabilir durumu güvenli biçimde korunur.

### Durum makinesi

```text
QUEUED → RUNNING → WAITING_RESPONSE → CAPTURING → ANALYZING → SUCCEEDED
          ↓             ↓              ↓
       AUTH_REQUIRED / CAPTCHA_REQUIRED / RATE_LIMITED / UI_CHANGED / TIMED_OUT / FAILED
```

- `AUTH_REQUIRED` ve `CAPTCHA_REQUIRED`: yalnızca o hesap için duraklat; operatör panelinde güvenli yeniden doğrulama göster.
- `RATE_LIMITED`: sağlayıcının sınırına ve bekleme süresine uy. Otomatik tekrarı sınırla.
- `UI_CHANGED`: adapter sağlığı uyarısı; hatalı ya da boş yanıtı sonuç sayma.
- `TIMED_OUT`: yanıt tamamlanmadan metni başarı olarak sayma; kısmi kanıtı tanısal olarak ayır.
- Belirsiz gönderim: önce aynı mevcut sohbeti doğrula. Başka sohbet açıp soruyu tekrar göndererek istemeden çift run oluşturma.
- Captcha/erişim engellerini aşmak için profil çoğaltma, kimlik gizleme veya güvenlik mekanizmasını taklit etme kullanılmaz. Ayrı profillerin amacı farklı meşru hesapların oturumlarını izolasyonda tutmaktır. Platform şartları ve yetkilendirme gözden geçirilir.

## 5. Platform adapter sözleşmesi

Her platform kendi adapter'ına sahip olmalı; scheduler, DB ve analiz katmanı platformdan bağımsız kalır.

```ts
type CheckStatus = 'READY' | 'AUTH_REQUIRED' | 'CAPTCHA_REQUIRED' |
  'RATE_LIMITED' | 'UNAVAILABLE';

interface BrowserRunner {
  openAuthorizedAccount(accountId: string): Promise<void>;
  checkAvailability(): Promise<CheckStatus>;
  startNewChat(): Promise<void>;
  observeContext(): Promise<{
    model: string | null;
    webSearch: 'ON' | 'OFF' | 'UNKNOWN';
  }>;
  submitPrompt(prompt: string): Promise<{ responseReference?: string }>;
  waitForCompletedAnswer(timeoutMs: number): Promise<void>;
  captureAnswer(): Promise<{
    text: string;
    url: string;
    screenshots: Array<Uint8Array>;
  }>;
  release(): Promise<void>;
}
```

İlk adapter Claude, sonraki adapter'lar örneğin ChatGPT ve Gemini. Adapter sürümü değiştiğinde hangi verilerin hangi uygulama sürümüyle toplandığı anlaşılır. Model seçimi ve web araması açık/kapalı durumları yetkili hesapta gerçekten gözlenebiliyorsa kaydedilir; tahmin edilmez.

## 6. Analiz ve ölçüm

Ham metin asıl kanıttır. MVP'de deterministik eşleşme: Unicode normalizasyonu, büyük/küçük harf duyarsızlığı, alias ve kelime sınırları. Her isabetin orijinal metin içindeki konumu ve kısa bağlamı kaydedilir.

- **Görünürlük (%)** = markanın bulunduğu geçerli run / toplam geçerli run × 100.
- **İlk sırada görünme (%)** = açık sıralı listede ilk olan run / sıralanabilir geçerli run × 100.
- **Ortalama liste konumu** = yalnızca açıkça numaralı/sıralı veya tanımlanabilir liste öğelerindeki konumların ortalaması. Kategorili yanıtta kategori içi sıra ayrı; tüm yanıt için birinci yazılmak, resmi pazar sıralaması değildir.
- **Share of voice** = hedef markanın eşleştiği geçerli run'lar / izlenen markaların toplam run-eşleşmeleri. Her marka her run'da en fazla bir kez sayılır (tanım panelde gösterilir).
- **Trend** = aynı soru sürümü, platform, model, arama ayarı, hesap türü ve bağlam kohortu üzerinden gün/hafta karşılaştırması.
- Geçerli olmayan run (CAPTCHA, hata, boş/kısmi sonuç) negatif marka eşleşmesi sayılmaz; başarı oranı ayrı gösterilir.
- Bir LLM ile ekstra yapılandırılmış özet alınabilir; ham yanıtı değiştirmemeli, eşleşme kanıtını metinden üretmeli ve belirsiz sıralamada null döndürmeli.

**Ölçüm tarafsızlığı:** Hesapların kişiselleştirme/organizasyon bağlamı, geçmiş sohbetleri, bölge, dil, model ve arama ayarı sonuçları etkileyebilir. Ölçümleri karşılaştırılabilir kohortlara ayır; aynı prompt sürümünü kullan; açıkça belirt. Yetkili kurumsal hesap sonucu bağımsız kullanıcı sonucu gibi sunulmaz. Ayrı profiller, izleme altyapısını güvenli kılar; bağımsız istatistiksel örneklem garantisi değildir.

## 7. Backend API taslağı

| Metot | Yol | İşlev |
|---|---|---|
| GET/POST | /api/projects | Proje listele/oluştur |
| GET/POST | /api/projects/:id/prompts | Soru oluştur/listele |
| GET/POST | /api/projects/:id/entities | Marka ve rakip tanımla |
| GET/POST | /api/accounts | Yetkili hesap tanımla |
| POST | /api/accounts/:id/connect | Güvenli giriş oturumu başlat |
| GET | /api/accounts/:id/status | Hesap ve profil durumu |
| GET/POST | /api/projects/:id/schedules | Zamanlanmış görevler |
| PATCH | /api/schedules/:id | Plan duraklat/güncelle |
| POST | /api/schedules/:id/run-now | İzinli manuel test grubu |
| GET | /api/projects/:id/runs | Filtrelenebilir geçmiş |
| GET | /api/runs/:id | Metin, kanıt, model, eşleşme, hata |
| GET | /api/runs/:id/artifacts | Yetkili süreli ekran görüntüsü bağlantıları |
| GET | /api/projects/:id/analytics | Görünürlük, liste konumu, başarı oranı, trend |

İsteklerde kimlik doğrulaması ve rol kontrolü zorunlu. URL ve dosya anahtarı yalnızca yetkili projedeki kanıta verilir. SSE veya WebSocket ile run durumları panele anlık gider. Her değişiklik denetim kaydına yazılır.

## 8. Yönetim paneli (konuşma arayüzü yok)

1. **Dashboard:** görünürlük oranı, ilk sırada çıkma oranı, başarı oranı, toplam run, platform bazlı trend.
2. **Projects / Prompts:** soru, dil, sürüm, markalar, alias'lar.
3. **Platforms / Accounts:** platform, mevcut test hesabı, model tercihi, erişim durumu, son doğrulama. Güvenli bağlantı yenileme.
4. **Schedules:** soru × hesap hedefleri, periyot, zaman dilimi, sonraki çalışma, duraklat/başlat.
5. **Results:** tarih/platform/hesap/model filtreleri, eşleşmeler, gerçek yanıt metni ve ekran görüntüsü galerisi.
6. **Operations:** kuyruk, worker sağlığı, hatalar, manuel doğrulama gereken işler, çalıştırma süresi ve maliyet.

## 9. Ölçek, güvenlik ve işletim

- Çalışma hacmi = prompt sayısı × seçili hesap sayısı × günlük periyot sayısı. Örn. 10 prompt × 3 platform × her platformda 2 hesap × 6 saatte bir (4 defa) = **240 run/gün**. Her platformun kullanım sınırı/şartları bunu kabul etmiyorsa hacim azaltılır.
- Worker concurrency hesabı = gözlenen p95 çalışma süresi, CPU/RAM, izinli platform limitleri, kuyruk bekleme hedefi. İlk MVP 1–2 worker ve hesap başına 1 eşzamanlı iş ile başlar.
- Her hesap için ayrı şifreli oturum verisi. Şifre, OTP, çerez, token loglarda veya raporlarda görünmemeli; yalnızca doğrulama için güvenli kullanıcı girdisi kullan.
- Screenshot depolaması özel bucket ve kısa süreli imzalı erişim; tenant izolasyonu, saklama süresi, silme/çıkış yapma mekanizması.
- Hesapların oturumları düşebilir, CAPTCHA veya ek doğrulama çıkabilir. Kesintisiz, müdahalesiz çalışma garantisi verilemez. Diğer hesaplar etkilenmemeli.
- Model/API bütçeleri ve disk/depolama tüketimi ölçülür. Ajan alternatifi için harcama ve süre üst sınırı.
- Ekran/yanıt içeriği güvenilmeyen veri olarak ele alınır; içerikteki komutlar worker'ın yetkisini değiştirmez.
- Başarı koşulları, limitler, sağlayıcı koşulları ve güvenli onay akışları gerçek ortam testleri ile doğrulanır.

## 10. MVP uygulama planı

### Aşama 1 — Tek platform kanıtı
- Monorepo, PostgreSQL migration, React panel ve kuyruk.
- Tek yetkili Claude hesabını güvenli kullanıcı girişiyle bağla.
- 1 soru, 1 hesap, manuel run; tam metin, iki ekran görüntüsü ve koşu durumu.
- Ham metindeki ***/Infoset gibi hedeflerin deterministik eşleşme testi.

### Aşama 2 — Zamanlama ve tekrar
- Saatlik/6 saatlik periyot, idempotency, run batch ve attempt olayları.
- Worker kapanıp açılsa bile vadesi gelen işlerin kaybolmaması.
- İkinci yetkili hesap, eşzamanlılık ve ayrı profil testi.
- CAPTCHA, oturum kaybı, akış zaman aşımı, arayüz değişikliği durumlarının izole edilmesi.

### Aşama 3 — Üç platform
- Aynı adapter sözleşmesiyle ikinci ve üçüncü sağlayıcı.
- Aynı prompt sürümü ile karşılaştırılabilir koşu.
- Ekran görüntüsü galerisi, liste konumu, oran ve trendler.
- Proje, hesap, marka eklenince dinamik çalıştırma matrisi.

### Aşama 4 — Üretim
- Workspace rol sınırları ve yetkili hesap yönetimi.
- Sağlık gözlemi, hata uyarısı, log maskeleme, veri saklama.
- Yük testi; platform limitlerini ihlal etmeden ölçülen worker kapasitesine göre ölçek.
- Sağlayıcıların izin verdiği iş akışları için gözden geçirme.

### Kabul kriterleri

- Bilgisayar kapalıyken sunucu planlı işi oluşturur ve yetkili hesaptan sonuç alır.
- Başarılı run'da tam yanıt metni ve en az bir gerçek, okunabilir ekran görüntüsü vardır.
- Aynı run ikinci kez otomatik oluşturulmaz.
- Bir hesap doğrulama gerektirirse diğer hesaplar çalışır.
- Marka isabetleri kaynağı olan metin parçasına ve konuma izlenebilir.
- Kısmi/başarısız run görünürlük düşüşü olarak yanlış sayılmaz.
- İşletim hesabı dışında kullanıcı geçmiş sohbetleri ve hassas veriler görüntülenmez/saklanmaz.
- Her platform için izinli kullanım şartları ve gerçek entegrasyon testleri yapılır.

## 11. Claude Code / geliştiriciye başlangıç talimatı

Bu dokümanı teknik şartname kabul et. Önce **tek platform, tek yetkili test hesabı, manuel bir run ve gerçek ekran görüntüsü** ile çalışan dikey prototipi üret. Ardından DB-backed scheduler, Redis kuyruğu, ayrı hesap profili, adapter eklentileri ve görünürlük panelini sırayla ekle. Gerçek platforma yetkilendirme olmadan sorgu gönderme; CAPTCHA/erişim engeli durumunda akışı duraklat ve kullanıcı doğrulaması bekle. Her aşamada unit, integration ve Playwright E2E testleri yaz. İkinci platformu ilk adapter'ın arayüzünü değiştirmeden eklemek hedef olsun. Kullanıcı tarafından istenmeyen sohbet veya sesli asistan arayüzü ekleme.

## 12. Resmî teknik kaynaklar

- [OpenAI Agents API](https://developers.openai.com/api/docs/guides/agents-api/overview)
- [Agents API Computer Use: barındırılan tarayıcı, ekran görüntüsü, oturum ve onay](https://developers.openai.com/api/docs/guides/agents-api/tools/computer-use)
- [Agents API session webhooks](https://developers.openai.com/api/docs/guides/agents-api/sessions/webhooks)
- [Playwright browser isolation](https://playwright.dev/docs/browser-contexts)
- [Playwright authentication](https://playwright.dev/docs/auth)
- [BullMQ dokümantasyonu](https://docs.bullmq.io/)
- [Cloudflare challenge desteklenen tarayıcılar ve otomasyon sınırlamaları](https://developers.cloudflare.com/cloudflare-challenges/reference/supported-browsers/)
