/** Turkish for Settings › GitHub and a bot's GitHub work (ADR 0034); see `../tr.ts`. */
export const GITHUB: Readonly<Record<string, string>> = {
  GitHub: "GitHub",
  "Vidar's own app: reviews, triage and pull requests, never in your name":
    "Vidar'ın kendi uygulaması: inceleme, triyaj ve pull request'ler, asla sizin adınıza değil",
  "Vidar's own identity on GitHub": "Vidar'ın GitHub'daki kendi kimliği",
  "Make Vidar's GitHub App and install it on your repositories, so bots review pull requests, triage issues and contribute as the app, never in your name. Each bot works only on the repositories you give it.":
    "Vidar'ın GitHub uygulamasını oluşturup depolarınıza kurun; botlar pull request'leri incelesin, issue'ları ayıklasın ve katkıyı uygulama olarak yapsın, asla sizin adınıza değil. Her bot yalnızca ona verdiğiniz depolarda çalışır.",
  "Vidar's own identity on GitHub: bots review pull requests, triage issues and open pull requests as the app, never in your name. Each bot works only on the repositories you give it on its page.":
    "Vidar'ın GitHub'daki kendi kimliği: botlar pull request'leri inceler, issue'ları ayıklar ve pull request'leri uygulama olarak açar, asla sizin adınıza değil. Her bot yalnızca sayfasında ona verdiğiniz depolarda çalışır.",
  "Make Vidar's GitHub App": "Vidar'ın GitHub uygulamasını oluştur",
  "Vidar's GitHub App": "Vidar'ın GitHub uygulaması",
  "Your browser opens GitHub with the app filled in: it may read and write code, issues and pull requests, and read checks. Pick a name GitHub accepts (app names are unique on GitHub), create it, then install it on the repositories Vidar may work on.":
    "Tarayıcınız GitHub'ı uygulama bilgileri doldurulmuş olarak açar: kodu, issue'ları ve pull request'leri okuyup yazabilir, kontrolleri okuyabilir. GitHub'ın kabul ettiği bir ad seçin (uygulama adları GitHub'da benzersizdir), oluşturun, sonra Vidar'ın çalışabileceği depolara kurun.",
  "App name": "Uygulama adı",
  "Organisation (optional)": "Organizasyon (isteğe bağlı)",
  "Empty: your own account": "Boş: kendi hesabınız",
  "Make it on GitHub": "GitHub'da oluştur",
  "Use an app I made": "Kendi oluşturduğum uygulamayı kullan",
  "App ID": "Uygulama kimliği (App ID)",
  "Private key": "Özel anahtar",
  "Bots act on GitHub as {login}; people mention them as {mention}.":
    "Botlar GitHub'da {login} olarak çalışır; insanlar onları {mention} diye anar.",
  "It belongs to {owner}.": "{owner} hesabına ait.",
  "Install on repositories": "Depolara kur",
  "Open on GitHub": "GitHub'da aç",
  "Forget the app": "Uygulamayı unut",
  "Vidar forgets the app and deletes its key here. The app stays on GitHub until you delete it there.":
    "Vidar uygulamayı unutur ve anahtarını buradan siler. Uygulama siz GitHub'dan silene kadar orada kalır.",
  "Installed on": "Kurulu olduğu yerler",
  "Not installed anywhere yet. Install it on GitHub, then refresh.":
    "Henüz hiçbir yere kurulmadı. GitHub'da kurun, sonra yenileyin.",
  "every repository ({count})": "tüm depolar ({count})",
  "no repository": "depo yok",
  "Last looked at the bots' repositories {at}.": "Botların depolarına en son {at} tarihinde bakıldı.",
  "What wakes bots": "Botları ne uyandırır",
  "Vidar looks at each bot's repositories every few minutes, with no open port. New pull requests and issues wake the bots that watch for them; a mention wakes them only from the repository's owner, members and collaborators, and the logins below.":
    "Vidar her botun depolarına birkaç dakikada bir bakar, açık port gerekmez. Yeni pull request'ler ve issue'lar onları bekleyen botları uyandırır; bir anma ise yalnızca deponun sahibi, üyeleri ve katkıcılarından ve aşağıdaki kullanıcılardan gelirse uyandırır.",
  "Others whose mentions count": "Anmaları sayılan diğer kullanıcılar",
  "Set up the GitHub team": "GitHub ekibini kur",
  "The GitHub team works as Vidar's own app: a pull request reviewer (@reviewer), an issue triager (@triage) and a contributor (@contrib). They start off and ask before posting; give each its repositories on its page.":
    "GitHub ekibi Vidar'ın kendi uygulaması olarak çalışır: bir pull request inceleyici (@reviewer), bir issue ayıklayıcı (@triage) ve bir katkıcı (@contrib). Kapalı başlarlar ve paylaşmadan önce sorarlar; her birine depolarını kendi sayfasında verin.",
  "GitHub repositories it works on": "Çalıştığı GitHub depoları",
  "Vidar's GitHub App is not set up yet. Set it up in Settings › GitHub.":
    "Vidar'ın GitHub uygulaması henüz kurulmadı. Ayarlar › GitHub'dan kurun.",
  "The app is not installed on any repository yet. Install it from Settings › GitHub.":
    "Uygulama henüz hiçbir depoya kurulmadı. Ayarlar › GitHub'dan kurun.",
  "What wakes it on GitHub": "GitHub'da onu ne uyandırır",
  "A mention of {mention} from the repository's people": "Deponun insanlarından gelen bir {mention} anması",
  "A new pull request, or one marked ready for review":
    "Yeni bir pull request ya da incelemeye hazır işaretlenen bir tane",
  "A new issue": "Yeni bir issue",
  "Ask me before it posts (comments, reviews, labels, issues, pushes, pull requests, merges)":
    "Paylaşmadan önce bana sor (yorumlar, incelemeler, etiketler, issue'lar, push'lar, pull request'ler, merge'ler)",
  "It acts as {login}, never as you. Approving a pull request always waits for you; a merge still needs GitHub's branch protection and required checks to pass.":
    "{login} olarak çalışır, asla sizin olarak değil. Bir pull request'i onaylamak her zaman sizi bekler; bir merge için yine de GitHub'ın dal korumasından ve zorunlu kontrollerden geçmesi gerekir.",
};
