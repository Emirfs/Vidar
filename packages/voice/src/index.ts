/**
 * Voice on this machine, free and offline: speech to text with whisper.cpp, text to speech with Windows'
 * own voices, and ffmpeg between the formats. Programs and models are found on PATH or downloaded into
 * cockpit's data folder on first use.
 */
export { type RunCommand, VoiceError } from "./command.ts";
export { listVoices, type SystemVoice, synthesize, toVoiceNote } from "./speech.ts";
export { type Progress, Toolbox, type ToolboxOptions, type WhisperModelSize } from "./tools.ts";
export { type TranscribeOptions, transcribe } from "./whisper.ts";
