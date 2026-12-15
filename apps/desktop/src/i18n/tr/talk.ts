/**
 * Turkish for the page of conversations between agents (`TalkPage.tsx`). A chat is a "sohbet"; what two
 * agents say to each other is a "konuşma" (TRANSLATING.md), so the two never read alike.
 */
export const TALK: Readonly<Record<string, string>> = {
  "On its way": "Yolda",
  Delivered: "İletildi",
  "Read as answer": "Yanıt olarak okundu",
  "Not delivered": "İletilmedi",
  "It reaches the receiver once its current turn ends.": "Alıcı mevcut turunu bitirince ona ulaşır.",
  "It reached the receiver.": "Alıcıya ulaştı.",
  "The sender waited for it and got it as its answer.": "Gönderen bunu bekledi ve yanıtı olarak aldı.",
  "The loop guard holds it until you decide.": "Döngü koruması siz karar verene kadar bunu bekletiyor.",
  "It never reached the receiver.": "Alıcıya hiç ulaşmadı.",
  "No conversation between agents yet.": "Henüz ajanlar arasında bir konuşma yok.",
  "No agent worked this week.": "Bu hafta çalışan bir ajan yok.",
  "Write to {handle}": "Yaz: {handle}",
  "receives only": "yalnızca alır",
  "At most {rate} messages a minute between two agents, and {quiet} without you; past that, Vidar holds the conversation until you decide.":
    "İki ajan arasında dakikada en fazla {rate} mesaj, siz araya girmeden en fazla {quiet} mesaj; bunu aşan konuşmayı Vidar siz karar verene kadar bekletir.",
  "Agents talk to each other here": "Ajanlar burada birbiriyle konuşur",
  "When one of your agents writes to another, their conversation shows here: every message, whether it arrived, and a place to write into it yourself.":
    "Ajanlarınızdan biri diğerine yazdığında konuşmaları burada görünür: her mesaj, ulaşıp ulaşmadığı ve konuşmaya kendiniz yazabileceğiniz bir alan.",
  "{count} on its way": "{count} yolda",
  "{count} on their way": "{count} yolda",
  "You let the conversation continue.": "Konuşmanın sürmesine izin verdiniz.",
  "You dropped the held messages.": "Bekletilen mesajları attınız.",
  "Vidar held this conversation: more than {count} messages in a minute.":
    "Vidar bu konuşmayı beklemeye aldı: bir dakikada {count} mesajdan fazla.",
  "Vidar held this conversation: {count} messages without you.":
    "Vidar bu konuşmayı beklemeye aldı: siz olmadan {count} mesaj.",
  "Vidar held this conversation.": "Vidar bu konuşmayı beklemeye aldı.",
  "More than {count} messages went between them in a minute.":
    "Bir dakikada aralarında {count} mesajdan fazlası gidip geldi.",
  "{count} messages went back and forth without you.": "Siz olmadan {count} mesaj gidip geldi.",
  "{count} held message waits for you; nothing more goes between them until you decide.":
    "Bekletilen {count} mesaj sizi bekliyor; siz karar verene kadar aralarında başka mesaj gitmez.",
  "{count} held messages wait for you; nothing more goes between them until you decide.":
    "Bekletilen {count} mesaj sizi bekliyor; siz karar verene kadar aralarında başka mesaj gitmez.",
  "Let it continue": "Devam etsin",
  "Drop the held messages": "Bekletilen mesajları at",
  "Write the first message to {handle}.": "İlk mesajı yazın: {handle}.",
  "Write as yourself to": "Kendi adınıza yazın:",
  "It reaches {handle} once its current turn ends": "Mevcut turu bitince ulaşır: {handle}",
  "{count} held": "{count} bekletilen",
};
