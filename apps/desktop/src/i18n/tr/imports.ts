/** Turkish for bringing Claude conversations in (`ClaudeImportPage.tsx`, imported chats, ADR 0025). */
export const IMPORTS: Readonly<Record<string, string>> = {
  "Your conversations from Claude, brought into cockpit": "Claude'daki sohbetleriniz, cockpit'e taşınmış",
  "Bring your Claude conversations in": "Claude sohbetlerinizi içe aktarın",
  "Bring the conversations you had in Claude into cockpit, with their dates, artifacts and attached documents. They stay yours and can go on here with any model.":
    "Claude'da yaptığınız sohbetleri tarihleri, çıktıları ve ekli belgeleriyle cockpit'e taşıyın. Sohbetler yalnızca sizin olur ve burada istediğiniz modelle sürebilir.",
  "Import from Claude": "Claude'dan içe aktar",
  "Bring the conversations you had in Claude (claude.ai or Claude Desktop) into cockpit. In Claude, open Settings › Privacy › Export data; Claude e-mails you a link to a .zip. Pick that file here or drop it on the window.":
    "Claude'da (claude.ai ya da Claude Desktop) yaptığınız sohbetleri cockpit'e taşıyın. Claude'da Ayarlar › Gizlilik › Verileri dışa aktar'ı açın; Claude size bir .zip bağlantısı e-postayla gönderir. O dosyayı burada seçin ya da pencereye bırakın.",
  "Everything stays on this computer: the file goes only to your cockpit service. Imported chats are yours alone, are never sent to Telegram or WhatsApp, and are found by search and /recall. Your name and e-mail in the export are not read.":
    "Her şey bu bilgisayarda kalır: dosya yalnızca cockpit servisinize gider. İçe aktarılan sohbetler yalnızca sizindir, Telegram'a ya da WhatsApp'a hiç gönderilmez; arama ve /recall ile bulunur. Dışa aktarmadaki adınız ve e-postanız okunmaz.",
  "Claude export (.zip)": "Claude dışa aktarması (.zip)",
  "{name} is not a Claude export: pick the .zip Claude sent, or its conversations.json.":
    "{name} bir Claude dışa aktarması değil: Claude'un gönderdiği .zip dosyasını ya da içindeki conversations.json'ı seçin.",
  "Reading {name}… {percent}%": "{name} okunuyor… %{percent}",
  "Everything in this export is already here.": "Bu dışa aktarmadaki her şey zaten burada.",
  "Go on with": "Şununla devam et",
  "Also keep my Claude project (instructions and documents) as a private note":
    "Claude projemi de (talimatlar ve belgeler) özel bir not olarak sakla",
  "Also keep my {count} Claude projects (instructions and documents) as private notes":
    "{count} Claude projemi de (talimatlar ve belgeler) özel notlar olarak sakla",
  "Import {count} conversation": "{count} sohbeti içe aktar",
  "Import {count} conversations": "{count} sohbeti içe aktar",
  "Importing {name}…": "{name} içe aktarılıyor…",
  "{count} conversation imported. It is in your conversations, by its date in Claude.":
    "{count} sohbet içe aktarıldı. Sohbetleriniz arasında, Claude'daki tarihiyle duruyor.",
  "{count} conversations imported. They are in your conversations, by their dates in Claude.":
    "{count} sohbet içe aktarıldı. Sohbetleriniz arasında, Claude'daki tarihleriyle duruyor.",
  "Search imported conversations": "İçe aktarılan sohbetlerde ara",
  "What did you talk about?": "Ne konuşmuştunuz?",
  "{count} conversation": "{count} sohbet",
  "{count} conversations": "{count} sohbet",
  "{count} new": "{count} yeni",
  "{count} with newer messages": "{count} tanesinde yeni mesaj var",
  "{count} already here": "{count} tanesi zaten burada",
  "{count} message": "{count} mesaj",
  "{count} messages": "{count} mesaj",
  "{count} artifact version": "{count} çıktı sürümü",
  "{count} artifact versions": "{count} çıktı sürümü",
  "{count} attached document": "{count} ekli belge",
  "{count} attached documents": "{count} ekli belge",
  "{count} uploaded file is not in the export (Claude leaves files out)":
    "Yüklenen {count} dosya dışa aktarmada yok (Claude dosyaları dahil etmiyor)",
  "{count} uploaded files are not in the export (Claude leaves files out)":
    "Yüklenen {count} dosya dışa aktarmada yok (Claude dosyaları dahil etmiyor)",
  "{count} empty conversation left out": "{count} boş sohbet atlandı",
  "{count} empty conversations left out": "{count} boş sohbet atlandı",
  "{count} problem": "{count} sorun",
  "{count} problems": "{count} sorun",

  "Imported from Claude": "Claude'dan içe aktarıldı",
  "Said in imported conversations": "İçe aktarılan sohbetlerde geçenler",
  "Imported from Claude on {date}. The earlier answers are Claude's; what you send now goes to {model}. Files you uploaded to Claude are not in its export.":
    "{date} tarihinde Claude'dan içe aktarıldı. Önceki yanıtlar Claude'a ait; bundan sonra yazdıklarınız {model} modeline gider. Claude'a yüklediğiniz dosyalar dışa aktarmada yer almıyor.",
  "Drop your Claude export to import it": "İçe aktarmak için Claude dışa aktarmanızı bırakın",

  "Imported from Claude Code": "Claude Code'dan içe aktarıldı",
  "Imported from Claude Code on {date}. The earlier answers and tool calls are Claude Code's; what you send now goes to {model}, in the same folder.":
    "{date} tarihinde Claude Code'dan içe aktarıldı. Önceki yanıtlar ve araç çağrıları Claude Code'a ait; bundan sonra yazdıklarınız aynı klasörde {model} modeline gider.",
  "Claude Code on this computer": "Bu bilgisayardaki Claude Code",
  "Bring in the sessions Claude Code keeps in your .claude folder and the memories its agent wrote. Nothing needs exporting: the cockpit service reads the folder itself. Each session becomes a chat in the folder it worked in; reading again later only brings what changed.":
    "Claude Code'un .claude klasörünüzde tuttuğu oturumları ve ajanının yazdığı hafızaları getirin. Dışa aktarma gerekmez: cockpit servisi klasörü kendisi okur. Her oturum, çalıştığı klasörde bir sohbet olur; daha sonra yeniden okumak yalnızca değişenleri getirir.",
  "Look at Claude Code's sessions": "Claude Code oturumlarına bak",
  "Look again": "Yeniden bak",
  "Reading Claude Code's folder…": "Claude Code klasörü okunuyor…",
  "Importing Claude Code's sessions…": "Claude Code oturumları içe aktarılıyor…",
  "Everything Claude Code keeps is already here.": "Claude Code'un tuttuğu her şey zaten burada.",
  "Also keep Claude Code's memory as a memory card":
    "Claude Code'un hafızasını da bir hafıza kartı olarak sakla",
  "Also keep Claude Code's {count} memories as memory cards":
    "Claude Code'un {count} hafızasını da hafıza kartları olarak sakla",
  "Import {count} session": "{count} oturumu içe aktar",
  "Import {count} sessions": "{count} oturumu içe aktar",
  "Import the memories": "Hafızaları içe aktar",
  "{count} session imported. It is in your conversations, by its date in Claude Code.":
    "{count} oturum içe aktarıldı. Sohbetleriniz arasında, Claude Code'daki tarihiyle duruyor.",
  "{count} sessions imported. They are in your conversations, by their dates in Claude Code.":
    "{count} oturum içe aktarıldı. Sohbetleriniz arasında, Claude Code'daki tarihleriyle duruyor.",
  "{count} memory card kept.": "{count} hafıza kartı saklandı.",
  "{count} memory cards kept.": "{count} hafıza kartı saklandı.",
  "{count} session": "{count} oturum",
  "{count} sessions": "{count} oturum",
  "in {count} folder": "{count} klasörde",
  "in {count} folders": "{count} klasörde",
  "{count} tool call": "{count} araç çağrısı",
  "{count} tool calls": "{count} araç çağrısı",
  "{count} memory file": "{count} hafıza dosyası",
  "{count} memory files": "{count} hafıza dosyası",
  "{count} new or changed": "{count} yeni ya da değişmiş",
  "{count} empty session left out": "{count} boş oturum atlandı",
  "{count} empty sessions left out": "{count} boş oturum atlandı",
  "Follow Claude Code live: new sessions, messages and memories come in by themselves":
    "Claude Code'u canlı takip et: yeni oturumlar, mesajlar ve hafızalar kendiliğinden gelsin",
  "Followed live. Chats from Claude Code go on here with {model}.":
    "Canlı takip ediliyor. Claude Code'dan gelen sohbetler burada {model} ile sürer.",
};
