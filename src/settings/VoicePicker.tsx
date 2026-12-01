import { useEffect, useRef, useState } from 'react';
import { VStack } from '@astryxdesign/core/Layout';
import { Text } from '@astryxdesign/core/Text';
import { RadioList, RadioListItem } from '@astryxdesign/core/RadioList';
import { IconButton } from '@astryxdesign/core/IconButton';
import { PlayIcon, StopIcon } from '@heroicons/react/24/solid';
import { request as api } from '../serverAccess';

type Voice = { name: string; label: string; locale: string; gender: string };

// Every Edge voice for the Voice language, each with a sample to hear before choosing it (server/board/speech.mjs).
export default function VoicePicker({ lang }: { lang: string }) {
    const [voices, setVoices] = useState<Voice[]>([]);
    const [voice, setVoice] = useState('');
    const [error, setError] = useState('');
    const [playing, setPlaying] = useState('');
    const [loading, setLoading] = useState('');
    const audio = useRef<HTMLAudioElement | null>(null);
    const list = useRef<HTMLElement | null>(null);
    const stop = () => {
        audio.current?.pause();
        audio.current = null;
        setPlaying('');
        setLoading('');
    };
    useEffect(() => {
        let live = true;
        setVoices([]);
        setError('');
        api(`/api/settings/voices?lang=${lang}`)
            .then((r: { voice: string; voices: Voice[] }) => {
                if (!live) return;
                setVoice(r.voice);
                setVoices(r.voices);
            })
            .catch((e: Error) => live && setError(e.message));
        return () => {
            live = false;
            stop();
        };
    }, [lang]);
    // The chosen voice shows in the list once it loads, without scrolling the page.
    useEffect(() => {
        const box = list.current?.querySelector('.settings-voices'),
            chosen = box?.querySelector('input:checked');
        if (box && chosen)
            box.scrollTop +=
                chosen.getBoundingClientRect().top - box.getBoundingClientRect().top - 8;
    }, [voices]);
    const play = (name: string) => {
        const was = playing || loading;
        stop();
        if (was === name) return;
        const sample = new Audio(`/api/settings/voice-sample?voice=${encodeURIComponent(name)}`);
        audio.current = sample;
        setLoading(name);
        setError('');
        const mine = () => audio.current === sample;
        sample.onplaying = () => mine() && (setLoading(''), setPlaying(name));
        sample.onended = () => mine() && stop();
        sample.onerror = () => {
            if (!mine()) return;
            stop();
            setError('Could not play that sample. Check your connection and try again.');
        };
        // A play the browser refuses ends quietly; a failed load reports through onerror.
        sample.play().catch((e: Error) => e.name === 'NotAllowedError' && mine() && stop());
    };
    return (
        <VStack gap={2}>
            {voices.length > 0 && (
                <VStack ref={list}>
                    <RadioList
                        label="Voice"
                        controlClassName="settings-voices"
                        value={voice}
                        onChange={(next) => {
                            const before = voice;
                            setVoice(next);
                            setError('');
                            api('/api/settings/voices', { lang, voice: next }).catch((e: Error) => {
                                setVoice(before);
                                setError(e.message);
                            });
                        }}
                    >
                        {voices.map((v) => (
                            <RadioListItem
                                key={v.name}
                                value={v.name}
                                label={v.label}
                                description={`${v.locale} · ${v.gender}`}
                                endContent={
                                    <IconButton
                                        variant="ghost"
                                        size="sm"
                                        label={
                                            playing === v.name
                                                ? `Stop ${v.label}`
                                                : `Play a sample of ${v.label}`
                                        }
                                        tooltip={playing === v.name ? 'Stop' : 'Play a sample'}
                                        icon={playing === v.name ? <StopIcon /> : <PlayIcon />}
                                        isLoading={loading === v.name}
                                        onClick={() => play(v.name)}
                                    />
                                }
                            />
                        ))}
                    </RadioList>
                </VStack>
            )}
            {error && (
                <Text type="supporting" role="alert">
                    {error}
                </Text>
            )}
            <Text type="supporting" color="secondary">
                {lang === 'en'
                    ? 'The tutor’s voice on a board and in videos. Press play to hear one first.'
                    : 'The tutor’s voice on a board. Press play to hear one first. Videos use the voice chosen for English.'}
            </Text>
        </VStack>
    );
}
