/**
 * tts.js - Text-to-Speech Engine using Web Speech API
 */

class TTSEngine {
    constructor() {
        this.synth = window.speechSynthesis;
        this.voices = [];
        this.selectedVoice = null;
        this.isSupported = 'speechSynthesis' in window;

        if (this.isSupported) {
            this.voices = this.synth.getVoices();
            this.setVoice('Google UK English Female');

            this.synth.onvoiceschanged = () => {
                this.voices = this.synth.getVoices();
                this.setVoice('Google UK English Female');
            };
        } else {
            console.warn("Web Speech API is not supported in this browser.");
        }
    }

    /**
     * Finds and sets a voice by name or similar.
     * @param {string} voiceName 
     */
    setVoice(voiceName) {
        if (!this.isSupported) return;
        
        // Try to find exact match or similar
        this.selectedVoice = this.voices.find(v => v.name.includes(voiceName)) || 
                             this.voices.find(v => v.lang.startsWith('en-GB')) ||
                             this.voices.find(v => v.lang.startsWith('en-US')) ||
                             this.voices[0];
        
        if (this.selectedVoice) {
            console.log(`TTSEngine: Voice set to ${this.selectedVoice.name}`);
        }
    }

    /**
     * Speaks the text. If priority is "urgent", cancel any ongoing speech first.
     * @param {string} text 
     * @param {string} priority - "normal" or "urgent"
     */
    speak(text, priority = "normal") {
        if (!this.isSupported) {
            this.fallback(text);
            return;
        }

        if (!this.selectedVoice) {
            this.voices = this.synth.getVoices();
            this.setVoice('Google UK English Female');
        }

        if (priority === "urgent") {
            this.stop();
        }

        const utterance = new SpeechSynthesisUtterance(text);
        if (this.selectedVoice) {
            utterance.voice = this.selectedVoice;
        }
        
        utterance.rate = 0.9;
        utterance.pitch = 1.0;
        utterance.volume = 1.0;

        this.synth.speak(utterance);
    }

    /**
     * Immediately interrupts and speaks with a slightly faster rate.
     * @param {string} text 
     */
    speakUrgent(text) {
        if (!this.isSupported) {
            this.fallback(text);
            return;
        }

        if (!this.selectedVoice) {
            this.voices = this.synth.getVoices();
            this.setVoice('Google UK English Female');
        }

        this.stop();

        const utterance = new SpeechSynthesisUtterance(text);
        if (this.selectedVoice) {
            utterance.voice = this.selectedVoice;
        }

        utterance.rate = 1.1; // Slightly faster for urgency
        utterance.pitch = 1.0;
        utterance.volume = 1.0;

        this.synth.speak(utterance);
    }

    /**
     * Cancels all ongoing and queued speech.
     */
    stop() {
        if (this.isSupported) {
            this.synth.cancel();
        }
    }

    /**
     * Fallback for when Web Speech API is not available.
     * Displays the text visually in the narration div.
     * @param {string} text 
     */
    fallback(text) {
        const narrationDiv = document.getElementById('narration-text');
        if (narrationDiv) {
            narrationDiv.textContent = `[TTS Fallback]: ${text}`;
        }
        console.log("TTS Fallback:", text);
    }
}

//export
export const tts = new TTSEngine();
