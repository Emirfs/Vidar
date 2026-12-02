/** Turkish for Settings › Mail accounts and a bot's mail accounts; see `../tr.ts`. */
export const MAIL: Readonly<Record<string, string>> = {
  "Gmail and other mailboxes your agents may read and organise":
    "Ajanlarınızın okuyup düzenleyebileceği Gmail ve diğer posta kutuları",
  "Mailboxes your agents may read and organise. Bots use only the accounts you tick on their page; sending always waits for your approval.":
    "Ajanlarınızın okuyup düzenleyebileceği posta kutuları. Botlar yalnızca kendi sayfalarında işaretlediğiniz hesapları kullanır; gönderme her zaman onayınızı bekler.",
  "Sign in again": "Yeniden giriş yap",
  "Last use failed": "Son kullanım başarısız",
  "Gmail (Google sign-in)": "Gmail (Google ile giriş)",
  "IMAP with an app password": "Uygulama şifresiyle IMAP",
  "Sign in to Gmail": "Gmail'e giriş yap",
  "Google client": "Google istemcisi",
  Set: "Ayarlı",
  "Gmail sign-in needs your own OAuth client: in Google Cloud Console make a project, turn on the Gmail API, set up the OAuth consent screen (External, published In production so sign-ins do not end after 7 days), then Credentials › Create OAuth client ID › Desktop app. Paste its client ID and secret here once; every Gmail account uses it.":
    "Gmail girişi için kendi OAuth istemciniz gerekir: Google Cloud Console'da bir proje açın, Gmail API'yi etkinleştirin, OAuth izin ekranını kurun (External; girişler 7 günde bir düşmesin diye In production olarak yayımlayın), sonra Credentials › Create OAuth client ID › Desktop app. İstemci kimliğini ve gizli anahtarını buraya bir kez yapıştırın; bütün Gmail hesapları onu kullanır.",
  "Client ID": "İstemci kimliği",
  "Client secret": "İstemci gizli anahtarı",
  "A secret is stored; type a new one to replace it":
    "Bir gizli anahtar kayıtlı; değiştirmek için yenisini yazın",
  "Kept in this computer's credential store and never shown again.":
    "Bu bilgisayarın kimlik deposunda saklanır ve bir daha gösterilmez.",
  "used by {bots}": "{bots} kullanıyor",
  Test: "Dene",
  "Remove {label}": "{label} hesabını kaldır",
  "Removing deletes the stored sign-in or password. Nothing in the mailbox changes.":
    "Kaldırmak kayıtlı girişi ya da şifreyi siler. Posta kutusunda hiçbir şey değişmez.",
  "For Gmail: turn on 2-Step Verification in your Google account, then make an app password at myaccount.google.com › Security › App passwords and paste it below. Other providers: fill in their IMAP and SMTP servers. Outlook.com and Microsoft 365 no longer take app passwords.":
    "Gmail için: Google hesabınızda 2 Adımlı Doğrulama'yı açın, sonra myaccount.google.com › Güvenlik › Uygulama şifreleri'nden bir uygulama şifresi oluşturup aşağıya yapıştırın. Diğer sağlayıcılar: IMAP ve SMTP sunucularını girin. Outlook.com ve Microsoft 365 artık uygulama şifresi kabul etmiyor.",
  "App password": "Uygulama şifresi",
  "Servers (Gmail's by default)": "Sunucular (varsayılan Gmail'inkiler)",
  "IMAP server and port": "IMAP sunucusu ve portu",
  "IMAP port": "IMAP portu",
  "SMTP server and port": "SMTP sunucusu ve portu",
  "SMTP port": "SMTP portu",
  "User name": "Kullanıcı adı",
  "The address, when empty": "Boşsa adresin kendisi",
  "Checking the servers…": "Sunucular deneniyor…",
  "Set the Google client first": "Önce Google istemcisini ayarlayın",
  "Add Gmail": "Gmail ekle",
  "Add with IMAP": "IMAP ile ekle",
  "Your browser opens Google's sign-in. Choose the account, then allow Vidar to read, compose, send and manage its mail. Vidar never deletes mail for good.":
    "Tarayıcınızda Google girişi açılır. Hesabı seçin, sonra Vidar'ın postaları okumasına, yazmasına, göndermesine ve düzenlemesine izin verin. Vidar postaları hiçbir zaman kalıcı olarak silmez.",
  "Sign in with Google": "Google ile giriş yap",
  "No mail account yet.": "Henüz posta hesabı yok.",
  "Mail accounts it may use": "Kullanabileceği posta hesapları",
  "No mail account yet. Add one in Settings › Mail accounts.":
    "Henüz posta hesabı yok. Ayarlar › Posta hesapları'ndan ekleyin.",
  "It reads, sorts and drafts in these mailboxes on its own; sending, and trash other than clear spam, wait for your approval.":
    "Bu posta kutularında kendi başına okur, sınıflandırır ve taslak yazar; gönderme ve açık spam dışındaki çöpe taşıma onayınızı bekler.",
};
