# How do voice notes become text and back?

You can talk to cockpit instead of typing: send a voice note on Telegram or WhatsApp, or press the mic in a
chat. cockpit can also answer with a voice. All of it runs on this computer, for free; nothing goes to a
speech service in the cloud.

## 1. Three programs
- **whisper.cpp** turns speech into text. It is OpenAI's Whisper model rewritten in C++, fast enough on a
  normal CPU. It needs a model file: tiny, base (the default), small or medium; bigger hears better and is
  slower.
- **Windows' voices** turn text into speech: the same System.Speech voices Narrator can use, reached through
  Windows PowerShell.
- **ffmpeg** converts between audio formats.

`Toolbox` (`packages/voice/src/tools.ts`) finds each one: on PATH first, then in `<data>/voice`. What is
missing is downloaded there the first time it is needed: a pinned whisper.cpp release from GitHub, the model
from Hugging Face, a static ffmpeg build. Downloads go into a `.part` file that is renamed only when it is
complete, and the Gateways page shows how far they got.

## 2. Speech to text
A Telegram voice note is an OGG file with Opus audio; WhatsApp's is the same; the app's mic records WebM.
whisper wants plain 16 kHz mono WAV, so `transcribe` (`packages/voice/src/whisper.ts`):

1. writes the audio to a scratch folder,
2. runs ffmpeg: `-ar 16000 -ac 1 -c:a pcm_s16le speech.wav`,
3. runs `whisper-cli -m <model> -f speech.wav -l auto -nt -otxt` (language detected, no timestamps, text
   into a file),
4. reads the file, drops markers like `[BLANK_AUDIO]`, and deletes the scratch folder.

`VoiceService` (`apps/service/src/voice.ts`) runs one transcription at a time, because whisper uses every
core.

## 3. A voice note on Telegram or WhatsApp
The gateway downloads the note (Telegram's `getFile`, WhatsApp's media download) and `Gateway.voice`
(`apps/service/src/gateway.ts`) transcribes it, sends back a short "Heard: …" so you can see what it
understood, and then handles the text exactly as if you had typed it. So a spoken "1" answers an approval on
WhatsApp, and a spoken question goes to cockpit's agent.

## 4. Text to speech
`synthesize` (`packages/voice/src/speech.ts`) writes the text into a small JSON file and starts Windows
PowerShell with a script that loads System.Speech, picks your voice and speaks into a WAV file. The text
never appears on a command line, so quotes or `$` in an answer cannot break anything. Markdown is first
reduced to words (`speakable`): code blocks become "(code)", links keep their text.

Messengers play voice notes as OGG/Opus, so `toVoiceNote` runs ffmpeg once more: mono, 48 kHz, Opus at 32
kbit/s tuned for speech, about 4 KB per second.

## 5. Voice in and out of the app
- **Mic button** in the chat composer: the app records with the browser's `MediaRecorder`, sends the audio
  to the service (`voice_transcribe`), and puts the text into the message box for you to check and send.
- **Read aloud** under an answer: the service speaks it (`voice_speak`) and the app plays the audio.
- **Voice replies** on a gateway: with its switch on, an answer to your message also comes as a voice note.

## Try it
Gateways › Voice: pick a model, press **Download**, then **Test: speak, then transcribe**. cockpit speaks a
sentence with Windows' voice and whisper writes down what it heard. Then send a voice note from your phone.
