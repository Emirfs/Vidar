/** Turkish for the sidebar, the places of the app (`places.ts`), page intros, file drops and the language picker. */
export const PLACES: Readonly<Record<string, string>> = {
  unread: "okunmamış",
  held: "bekletilen",
  open: "açık",
  Work: "İşler",
  "All boxes": "Tüm kutular",
  "More places": "Diğer bölümler",
  Language: "Dil",
  "About this page": "Bu sayfa hakkında",
  "Got it": "Anladım",
  "What is this page for?": "Bu sayfa ne işe yarar?",
  "Hide the page's intro": "Sayfa tanıtımını gizle",
  "Pages of this place": "Bu bölümün sayfaları",

  "Drop to give the files to the agent; CAD files become designs":
    "Dosyaları ajana vermek için bırakın; CAD dosyaları tasarım olur",
  "Drop CAD files to bring them in as designs, Markdown to open it, a Claude export to import it":
    "CAD dosyalarını tasarım olarak almak, Markdown'ı açmak, Claude dışa aktarmasını içe aktarmak için bırakın",
  "{count} file brought in as a design.": "{count} dosya tasarım olarak alındı.",
  "{count} files brought in as designs.": "{count} dosya tasarım olarak alındı.",
  "{count} file could not be brought in.": "{count} dosya alınamadı.",
  "{count} files could not be brought in.": "{count} dosya alınamadı.",
  "{count} file was skipped: drop it on a conversation to give it to the agent.":
    "{count} dosya atlandı: ajana vermek için bir sohbetin üzerine bırakın.",
  "{count} files were skipped: drop them on a conversation to give them to the agent.":
    "{count} dosya atlandı: ajana vermek için bir sohbetin üzerine bırakın.",

  Inbox: "Gelen kutusu",
  "What waits for you: results, approvals, questions": "Sizi bekleyenler: sonuçlar, onaylar, sorular",
  "Everything that waits for you lands here: results of tasks and schedules, approvals and questions from agents, budget alerts. Open an item to act on it; archive it when you are done.":
    "Sizi bekleyen her şey buraya düşer: görevlerin ve zamanlanmış işlerin sonuçları, ajanlardan gelen onay istekleri ve sorular, bütçe uyarıları. Bir öğeyi açıp gereğini yapın; işiniz bitince arşivleyin.",
  Board: "Görev panosu",
  "Your tasks, from Backlog to Done": "Görevleriniz, bekleyenden bitene",
  "Your tasks in columns, from Backlog to Done. Drag a card to move it. Starting a task puts an agent on it; when the agent finishes, the card moves to Review for you to check.":
    "Görevleriniz sütunlarda, Bekleyen'den Bitti'ye. Bir kartı taşımak için sürükleyin. Bir görevi başlatınca bir ajan onun üzerinde çalışır; ajan bitirince kart sizin kontrol etmeniz için İncelemede sütununa geçer.",
  Notebook: "Not defteri",
  "Your private notes": "Size özel notlar",
  "Your own notes, written in Markdown. They save by themselves a moment after you stop typing, and they never reach agents or the team.":
    "Markdown ile yazılan kendi notlarınız. Yazmayı bıraktıktan kısa süre sonra kendiliğinden kaydedilir; ajanlara ya da ekibe asla gitmez.",
  Designs: "Tasarımlar",
  "3D parts and circuit boards": "3B parçalar ve devre kartları",
  "Real parts for circuit boards": "Devre kartları için gerçek parçalar",
  "Parts circuit boards use, with their footprint, pin names, photo and 3D model: brought in from JLCPCB/LCSC, Mouser, DigiKey or KiCad's footprint library, or given a model drawn in the CAD workspace.":
    "Devre kartlarının kullandığı parçalar; footprint'leri, bacak adları, fotoğrafları ve 3B modelleriyle: JLCPCB/LCSC, Mouser, DigiKey ya da KiCad'in footprint kütüphanesinden alınır ya da modeli CAD çalışma alanında çizilir.",
  "3D parts drawn with SolidCraft and circuit boards with their schematic, layout and 3D view, by you or by the agent. Open one to edit it by hand, pin comments on it or ask the agent to change it; every save is kept as a revision. Drop a STEP, IGES, STL or KiCad file onto the window to bring it in.":
    "Sizin ya da ajanın SolidCraft ile çizdiği 3B parçalar ve şeması, kart yerleşimi ve 3B görünümüyle devre kartları. Birini açıp elle düzenleyin, üzerine yorum iğneleyin ya da ajandan değiştirmesini isteyin; her kayıt bir revizyon olarak saklanır. Bir STEP, IGES, STL veya KiCad dosyasını içeri almak için pencereye sürükleyip bırakın.",
  Artifacts: "Ajan çıktıları",
  "Pages, images and documents agents made": "Ajanların hazırladığı sayfalar, görseller ve belgeler",
  "What agents made for you to look at: pages, images, documents, diagrams and code. Each opens beside the conversation it came from, with all its versions.":
    "Ajanların size göstermek için hazırladıkları: sayfalar, görseller, belgeler, diyagramlar ve kod. Her biri geldiği sohbetin yanında, tüm sürümleriyle açılır.",
  Memory: "Hafıza",
  "What agents remember about you": "Ajanların sizin hakkınızda hatırladıkları",
  "What agents remember about you and your work, across every chat. Read it, correct it or delete what is wrong. The team pool below holds what is shared with everyone.":
    "Ajanların tüm sohbetler boyunca sizin ve işiniz hakkında hatırladıkları. Okuyun, düzeltin ya da yanlış olanı silin. Aşağıdaki ekip havuzu herkesle paylaşılanları tutar.",
  Bots: "Botlar",
  "Named teammates that work for you": "Sizin için çalışan, adı olan ekip arkadaşları",
  "Your bots: agents with a name and a job that work in your place, each with its own chat, goal and settings. Turn one on or off, hand it work and see what it is doing and why.":
    "Botlarınız: sizin yerinize çalışan, adı ve görevi olan ajanlar; her birinin kendi sohbeti, hedefi ve ayarları var. Birini açıp kapatın, ona iş verin, ne yaptığını ve nedenini görün.",
  "Agent map": "Ajan haritası",
  "Every agent at work, live": "Çalışan tüm ajanlar, canlı",
  "A live map of every agent at work: conversations with their helpers on the left, device agents on the right, and the messages passing between them. Click a card to see its thinking, plan and decisions.":
    "Çalışan tüm ajanların canlı haritası: solda sohbetler ve yardımcıları, sağda kutu ajanları, aralarında da gidip gelen mesajlar. Düşüncesini, planını ve kararlarını görmek için bir karta tıklayın.",
  "Agent conversations": "Konuşmalar",
  "What your agents say to each other": "Ajanlarınızın birbirine söyledikleri",
  "Every message your agents send each other, a conversation per pair, with whether it reached the other one yet. Write into a conversation as yourself; when two agents write too fast or too long without you, Vidar holds it until you let it continue or drop what it held.":
    "Ajanlarınızın birbirine gönderdiği her mesaj, her ikili için bir konuşmada, karşı tarafa ulaşıp ulaşmadığıyla birlikte. Bir konuşmaya kendi adınıza yazın; iki ajan çok hızlı ya da sizsiz çok uzun yazışırsa Vidar konuşmayı, devam etmesine izin verene ya da bekletileni atana kadar bekletir.",
  Devices: "Cihazlar",
  "ESP boards: status and controls": "Kutularınız: durum ve kontroller",
  "Your ESP boards on the internet. See which are online and what they report; Watch opens a board live beside this page, and its ⋯ menu holds the details: commands, the screen, Wi-Fi, the camera, the arm and firmware updates.":
    "İnternete bağlı kutularınız (ESP kartları). Hangilerinin çevrimiçi olduğunu ve ne bildirdiklerini görün; İzle bir kutuyu bu sayfanın yanında canlı açar, ⋯ menüsünde ayrıntılar var: komutlar, ekran, Wi-Fi, kamera, kol ve yazılım güncellemeleri.",
  "Field overview": "Saha özeti",
  "The field at a glance, and reports": "Sahaya genel bakış ve raporlar",
  "The field at a glance: sites and devices, open incidents, maintenance and what each bot is doing, live, with the daily and weekly reports. Their settings are in Field records › Settings.":
    "Sahaya tek bakışta: noktalar ve kutular, açık arızalar, bakımlar ve her botun o an ne yaptığı, canlı; günlük ve haftalık raporlarla birlikte. Ayarları Saha kayıtları › Ayarlar altında.",
  "Field records": "Saha kayıtları",
  "Incidents, sites and maintenance": "Arızalar, noktalar ve bakımlar",
  "The field's records: incidents with their work orders and customer notices, sites with their devices, maintenance and stock, and the settings every check and report runs on. Bots work on the same records; you see and steer them here.":
    "Sahanın kayıtları: iş emirleri ve müşteri bildirimleriyle arızalar, kutularıyla noktalar, bakım ve stok, bir de her kontrolün ve raporun çalıştığı ayarlar. Botlar aynı kayıtlar üzerinde çalışır; siz burada görür ve yönlendirirsiniz.",
  "What happened today, and its summary": "Bugün olup bitenler ve özeti",
  "One day on one page: the summary on top, then everything it is written from: your conversations, commits, boxes, Jira, your pull requests and what the agents wrote to each other. The lead bot writes the summary; without one, Vidar counts what happened. Pick another day with the arrows or the date.":
    "Bir gün tek sayfada: üstte özet, altında özetin yazıldığı her şey: sohbetleriniz, commit'ler, kutular, Jira, pull request'leriniz ve ajanların birbirine yazdıkları. Özeti lider bot yazar; lider bot yoksa Vidar olanları sayar. Başka bir günü oklarla veya tarihten seçin.",
  Overview: "Genel bakış",
  "Today at a glance": "Bugün tek bakışta",
  "A summary of what is going on now: conversations at work, what waits for you and today's spend.":
    "Şu an olup bitenin özeti: çalışan sohbetler, sizi bekleyenler ve bugünkü harcama.",
  Runs: "Çalıştırmalar",
  "Every agent run": "Tüm ajan çalıştırmaları",
  "Every run an agent made, newest first, with its status, model and cost. Open one to read it step by step.":
    "Ajanların yaptığı tüm çalıştırmalar, en yenisi önce; durumu, modeli ve maliyetiyle. Adım adım okumak için birini açın.",
  Accounts: "Hesaplar",
  "Model accounts and logins": "Model hesapları ve oturumlar",
  "The model accounts agents use: subscriptions and API keys, their limits and logins. When a login expires, log in again here.":
    "Ajanların kullandığı model hesapları: abonelikler ve API anahtarları, limitleri ve oturumları. Bir oturumun süresi dolunca buradan yeniden giriş yapın.",
  Spend: "Harcama",
  "What agents cost": "Ajanların maliyeti",
  "What agents cost, by day, model and conversation, and the budgets that stop them.":
    "Ajanların gün, model ve sohbete göre maliyeti ve onları durduran bütçeler.",
  Schedules: "Zamanlanmış işler",
  "Agent work that runs on a timer": "Belirli saatlerde kendiliğinden çalışan işler",
  "Work an agent does on its own at set times, such as a morning summary. Results arrive in the Inbox.":
    "Bir ajanın belirlenen saatlerde kendi başına yaptığı işler, örneğin sabah özeti. Sonuçlar Gelen kutusuna düşer.",
  "Telegram & WhatsApp": "Telegram ve WhatsApp",
  "Talk to Vidar from your phone": "Telefonunuzdan Vidar ile konuşun",
  "Connect Telegram or WhatsApp to talk to your agents from your phone. Both are optional.":
    "Ajanlarınızla telefonunuzdan konuşmak için Telegram veya WhatsApp bağlayın. İkisi de isteğe bağlıdır.",
  Jira: "Jira",
  "Your Jira issues in Jira's own columns": "Jira kayıtlarınız, Jira'nın kendi sütunlarında",
  "The Jira issues assigned to you, in columns named after your projects' statuses. Drag a card to move the issue in Jira; open it to read it, answer what waits on it and give it to an agent: a new session, a bot or one of your chats.":
    "Size atanan Jira kayıtları, projelerinizin durumlarıyla adlandırılmış sütunlarda. Kaydı Jira'da taşımak için kartı sürükleyin; okumak, bekleyenleri yanıtlamak ve bir ajana vermek için açın: yeni bir oturum, bir bot ya da sohbetlerinizden biri.",
  "Mail accounts": "Posta hesapları",
  "Mailboxes your agents may use": "Ajanlarınızın kullanabileceği posta kutuları",
  "Connect Gmail or any IMAP mailbox so agents can read, sort and draft replies. Each bot uses only the accounts you give it, and sending always asks you first.":
    "Gmail'i ya da herhangi bir IMAP posta kutusunu bağlayın; ajanlar postaları okusun, sınıflandırsın ve yanıt taslağı yazsın. Her bot yalnızca ona verdiğiniz hesapları kullanır ve gönderme her zaman önce size sorar.",
  Projects: "Projeler",
  "Folders agents work in": "Ajanların çalıştığı klasörler",
  "The folders agents work in. Each project keeps its own settings, profiles and Git view.":
    "Ajanların çalıştığı klasörler. Her projenin kendi ayarları, profilleri ve Git görünümü vardır.",
  "Remote access": "Uzaktan erişim",
  "Use Vidar from another device": "Vidar'ı başka bir cihazdan kullanın",
  "Reach this Vidar from your phone or another computer, and pair those devices.":
    "Bu Vidar'a telefonunuzdan ya da başka bir bilgisayardan ulaşın ve o cihazları eşleştirin.",
  Team: "Ekip",
  "Who else uses this Vidar": "Bu Vidar'ı başka kimler kullanıyor",
  "The people who use this Vidar with you, and what each of them may do.":
    "Bu Vidar'ı sizinle birlikte kullanan kişiler ve her birinin neler yapabileceği.",
  Appearance: "Görünüm",
};
