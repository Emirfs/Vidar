# Translating the desktop app

The app's own text goes through `t` from `apps/desktop/src/i18n.tsx`. English is the source and the key:
`t("New chat")`. Turkish lines live in `apps/desktop/src/i18n/tr/<area>.ts`, one object per area, merged in
`tr.ts`. `apps/desktop/src/i18n.test.ts` fails when a marked text has no Turkish line, when the
placeholders differ, or when a line is no longer used.

## Marking text

- `t("English text")` where the text is shown; `t("Revision {n} of {total}", { n, total })` for values.
- `plural(count, "{count} file", "{count} files")` for counts (`{count}` is filled in).
- `msg("English text")` marks text defined ahead of rendering (a constant table, a label map); the place
  that shows it calls `t(value)`. Never call `t` at module level: it would run once, before the language
  is known.
- Only plain double-quoted string literals inside `t(…)`, `msg(…)` and `plural(…)`. No template literals,
  no concatenation, no variables as the first argument except a value that came from `msg`.
- Mixed JSX like `Click <strong>Save</strong> to keep it` becomes separate pieces or a sentence with the
  element outside it; keep the meaning, not the exact markup.
- Dates and numbers: pass `locale()` (from `i18n.tsx`) instead of `undefined` to `toLocaleString`,
  `toLocaleDateString`, `toLocaleTimeString` and `Intl` formatters.

What gets marked: everything a person reads on screen. That is JSX text, `title`, `aria-label`,
`placeholder` and `alt`, labels in option lists and menus, confirm and error texts the client writes,
notices, and empty states.

What stays as is:
- product and brand names (Vidar, SolidCraft, Jira, Telegram, WhatsApp, Git, GitHub, MQTT, ESP, STM, OpenAI, Claude, YOLO);
  a suffix after an apostrophe follows the name's last vowel: Vidar'ın, Vidar'a, Vidar'ı, Vidar'da, Vidar'dan;
- model names, file paths and anything inside `<code>`;
- protocol values, identifiers, CSS classes, test ids, keyboard combos (`Ctrl+K`);
- `console` logs;
- text that comes from the service (chat titles, error strings in acks).

## Turkish

Write natural, short Turkish the way a good Turkish app does:
- buttons and menu items in the plain imperative (`Kaydet`, `Sil`, `Yeniden dene`);
- explanations and questions addressed with "siz" (`Kaydetmek istiyor musunuz?`), never "sen" (`bağla` → `bağlayın`);
- plain words a non-developer understands over technical ones: `Kutu ekle`, not `ESP cihazı ekle`; `parola kasası`,
  not `kimlik bilgisi deposu`; `yeniden başlat`, not `resetle`; no English loanwords like `pane` in Turkish text;
- `…` stays `…`.

Use these words consistently:

| English | Turkish |
|---|---|
| chat, conversation | sohbet |
| conversation between agents (the Agent conversations page) | konuşma (the page: Konuşmalar); never sohbet, which is a chat |
| handle (the name agents write to) | kullanıcı adı |
| held (a message the loop guard keeps) / let it continue | bekletildi / devam etsin |
| run | çalıştırma |
| agent | ajan |
| helper | yardımcı |
| bot | bot |
| task | görev |
| Board | Görev panosu |
| Backlog / Todo / In progress / Review / Done | Bekleyen / Yapılacak / Sürüyor / İncelemede / Bitti |
| Inbox | Gelen kutusu |
| artifact | çıktı (page title: Ajan çıktıları) |
| design | tasarım |
| revision | revizyon |
| comment | yorum |
| pin | iğne / iğnele |
| notebook / note | not defteri / not |
| memory | hafıza |
| team pool | ekip havuzu |
| device (a paired phone or computer) | cihaz |
| box: an ESP device, and its place Boxes / All boxes | kutu: Kutular / Tüm kutular (never cihaz) |
| board (an ESP or STM board) | kart |
| reset (a board) | yeniden başlat |
| broker (MQTT) | bağlantı sunucusu |
| credential store | parola kasası |
| firmware | yazılım (firmware) on first use, then yazılım |
| field / site | saha / nokta |
| Work (the sidebar group) / More / Places (in Ctrl+K) | İşler / Daha fazla / Bölümler |
| Work done (a box's section) | Yapılan işler |
| online / offline | çevrimiçi / çevrimdışı |
| an agent's turn, in plain text | elindeki iş (`İşini bitirdi`, `Elindeki işi bitince ulaşır`) |
| Jira transition | durum değişikliği |
| pull request | pull request (kept in English) |
| check for updates | güncelleme var mı bak |
| incident | arıza |
| maintenance | bakım |
| rollout | dağıtım |
| report | rapor |
| escalation | yükseltme |
| quiet hours | sessiz saatler |
| schedule | zamanlanmış iş |
| approval / approve / deny | onay / onayla / reddet |
| question | soru |
| workspace | çalışma alanı |
| pane / tab / split | bölme / sekme / böl |
| profile | profil |
| account | hesap |
| spend / budget / cost / usage | harcama / bütçe / maliyet / kullanım |
| thinking | düşünme |
| engine | motor |
| folder / project | klasör / proje |
| settings / appearance / theme / shortcut | ayarlar / görünüm / tema / kısayol |
| quick action | hızlı eylem |
| remote access | uzaktan erişim |
| owner / member / viewer | sahip / üye / izleyici |
| Jira issue / an issue's brief / assignment | kayıt / özet / atama |
| share / shared with the team | paylaş / ekiple paylaşıldı |
| export / import, bring in | dışa aktar / içe aktar, içeri al |
| save / saved / cancel / delete / rename / close / open / search | kaydet / kaydedildi / iptal / sil / yeniden adlandır / kapat / aç / ara |
| loading / connecting / working / waiting / idle / failed | yükleniyor / bağlanıyor / çalışıyor / bekliyor / boşta / başarısız |
| send / reply / steer / queue / stop | gönder / yanıtla / yönlendir / sıra / durdur |
| compact / clear (a conversation) | özetle / temizle |
| log in again | yeniden giriş yap |

Names already in `tr/places.ts` (the sidebar's places) win over any other file; don't define them again.
