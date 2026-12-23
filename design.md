# AI Visibility Monitor · sade çalışma ekranı

Amaç: kullanıcının bir soru gönderip gerçek yanıtı ve ekran görüntülerini kolayca bulması. Ürün yönlendirme ve geçmişi merkeze alır, teknik taşıyıcı ayarlarını ikincil açılan bölümlerde tutar.

- Tek uygulama kabuğu: solda çalışma gezinmesi, ana alan Soru sor; diğer sayfalar Geçmiş, Analiz, Ayarlar. Mobilde dört görünür kısa bağlantı. QA ekranı normal çalışma alanına karışmaz.
- Modern minimal, quiet utility; var olan forest OKLCH ailesi ve 4px token ölçeği; `web/src/tokens.css` renklerin tek kaynağıdır. Sistem yazı tipi korunur; yeni indirme/font/CDN gerektirmez. Açık/koyu sistem tercihi, renk karşılıkları aynı semantik tokenları paylaşır.
- Gönderim ve gerçek sonucu açma tek bir dolu aksiyondur. Elle aktarım, bağlantı/teşhis ve ileri ayrıntılar ikincil. Teknik kayıtlar ve veri aynen korunur. Gönderim onayı, alıcı açıklaması, yerel hata ve belirsiz durum görünür; kapalı ayrıntılar korumaları atlamaz.
- Normal form ve listeler doğal tarayıcı odak davranışı, 44px dokunma hedefleri, 320px ve üstünde taşmayan kolonlar. Hareket yalnız basma/açılma davranışını destekler; azaltılmış hareket tercihi saygı görür. Kanıt görseli gerçek piksel/URL, modal içinde açılır.
- Her görünüm aynı tasarım sistemini kullanır; sahte istatistik, test sonucu, süs veya pazarlama ekranı yoktur.
