import { useCallback } from 'react';
let audioContext = null;
let source = null;

export const useVoice = () => {
    const playOrStop = useCallback((data) => {
        if (source) {
            // 如果正在播放，停止播放
            source.stop();
            source.disconnect();
            source = null;
        } else {
            // 如果没在播放，开始播放。首次真正朗读时才创建 AudioContext，
            // 避免仅 import 模块就占用音频输出、阻止系统休眠。
            if (!audioContext) {
                /** @type {Window & { webkitAudioContext?: typeof AudioContext }} */
                const browser = window;
                const Audio = window.AudioContext || browser.webkitAudioContext;
                if (!Audio) throw new Error('Audio playback is not supported');
                audioContext = new Audio();
            }
            audioContext.decodeAudioData(new Uint8Array(data).buffer, (buffer) => {
                const playing = audioContext.createBufferSource();
                source = playing;
                playing.buffer = buffer;
                playing.connect(audioContext.destination);
                playing.onended = () => {
                    playing.disconnect();
                    if (source === playing) source = null;
                };
                playing.start();
            });
        }
    }, []);

    return playOrStop;
};
