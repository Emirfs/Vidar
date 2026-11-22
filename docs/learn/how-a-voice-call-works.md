# How does a voice call work?

Press **Call** in a chat and talk with cockpit's agent like on the phone: it hears you, works with all its
tools, asks before it changes anything, and answers aloud. Nothing goes to a paid service: whisper writes
down what you say and Windows speaks the answers, both on the computer that runs cockpit.

## 1. The microphone, in small pieces
`CallClient` (`apps/desktop/src/call.ts`) asks for the microphone with echo cancellation on and feeds it to
an AudioWorklet (`apps/desktop/public/call-worklet.js`), a small script on the browser's audio thread that
hands over blocks of 2048 samples (about 43 ms). For every block the app:

1. measures its loudness (RMS),
2. if you are talking, shrinks it from the browser's 48 kHz to 16 kHz (each new sample is the average of the
   three it replaces) and turns it into 16-bit numbers: whisper's input format,
3. every quarter second sends what it has: `call_audio` with the samples in base64, and `final: true` when
   you stop.

## 2. When are you talking?
- **Push to talk**: while the button is held.
- **Hands-free**: an energy detector. While you are quiet the app learns the room's noise level; when two
  blocks in a row are three times louder, you started (the last 8 blocks are sent too, so the first syllable
  is not cut off); 0.8 s of quiet ends it. While an answer plays, the bar is 2.5 times higher, so its echo
  does not count as you.

## 3. From sound to text
`CallSession` (`apps/service/src/calls.ts`) collects the pieces. At the end of what you said it wraps the
samples in a WAV header and hands them to whisper (see "How do voice notes become text and back?"). If you
talk for long, every 12 seconds of audio go to whisper while you keep talking, so most of the text is ready
when you stop. The call shows what it heard.

## 4. What the words do
The text is handled like a typed message, with one difference: the call knows what the chat is waiting for.

- An **approval** waits: "allow", "yes", "go ahead" allow it; "deny", "no", "stop" deny it; anything else
  gets "Say allow or deny." You can also tap the card.
- A **question** waits: naming one of its options picks it.
- The agent is **working**: talking stops its turn, and what you said goes in as soon as it has stopped.
- Otherwise it is the next message of the chat (`ChatManager.send`), with every tool and every approval as
  in the app.

## 5. The answer, sentence by sentence
While the agent writes, the service cuts its text after each finished sentence (never inside a code block),
reduces Markdown to words, and asks Windows' voice for each sentence (`VoiceService.wav`). Sentences are
spoken one after another and sent in order as `call_event` audio, only to the window that started the call.
The app decodes each one and schedules it right after the previous, so they play without gaps while later
sentences are still being written. Approvals and questions are read out too.

## 6. Talking over it (barge-in)
If you start talking while an answer plays, the app stops playback at once and sends `call_barge`. The
service bumps a counter, so sentences it was still speaking for that answer are dropped, and it says nothing
more of that answer. The next thing you say is answered aloud again.

## 7. Where it works
The browser needs HTTPS for the microphone, so on a phone open cockpit through Tailscale or the Cloudflare
tunnel (see "How does remote access stay safe?"). Speech to text must be downloaded first (Gateways › Voice).
The call ends when you hang up, when the window closes or disconnects, or when the chat is deleted.
