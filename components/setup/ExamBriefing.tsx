"use client";

import { useEffect, useRef, useState } from "react";
import { VolumeControl } from "@/components/test/AudioRunner";
import { OptionsMenu } from "@/components/test/OptionsMenu";
import { candidate, instructions } from "@/lib/exam";
import type { Test } from "@/lib/schema";

export function ExamBriefing({
  test,
  duration,
  onBack,
  onStart,
}: {
  test: Test;
  duration: string;
  onBack: () => void;
  onStart: (volume: number) => void;
}) {
  const [confirmed, setConfirmed] = useState(false);
  const [soundCheck, setSoundCheck] = useState(test.type === "listening");
  const [played, setPlayed] = useState(false);
  const [volume, setVolume] = useState(0.8);
  const [error, setError] = useState(false);
  const context = useRef<AudioContext | null>(null);
  const gain = useRef<GainNode | null>(null);
  useEffect(
    () => () => {
      void context.current?.close();
    },
    [],
  );

  async function playSound() {
    try {
      const ctx = (context.current ??= new AudioContext());
      await ctx.resume();
      gain.current?.disconnect();
      const output = (gain.current = ctx.createGain());
      output.gain.value = volume;
      output.connect(ctx.destination);
      for (const [i, frequency] of [440, 554, 659, 554].entries()) {
        const tone = ctx.createOscillator();
        const envelope = ctx.createGain();
        const t = ctx.currentTime + i * 0.48;
        tone.frequency.value = frequency;
        envelope.gain.setValueAtTime(0, t);
        envelope.gain.linearRampToValueAtTime(0.12, t + 0.03);
        envelope.gain.exponentialRampToValueAtTime(0.0001, t + 0.45);
        tone.connect(envelope).connect(output);
        tone.start(t);
        tone.stop(t + 0.46);
      }
      setPlayed(true);
      setError(false);
    } catch {
      setError(true);
    }
  }

  return (
    <main className="exam briefing">
      <header className="exam-header">
        <button className="exam-tool" onClick={onBack}>
          ‹ Back
        </button>
        <div className="exam-tools">
          {confirmed && test.type === "listening" && (
            <VolumeControl
              volume={volume}
              onChange={(value) => {
                setVolume(value);
                if (gain.current) gain.current.gain.value = value;
              }}
            />
          )}
          <OptionsMenu />
        </div>
      </header>
      <section className="briefing-content">
        <p className="text-sm text-muted">{test.title}</p>
        <h1>
          {!confirmed ? "Check your details" : soundCheck ? "Sound check" : "Instructions to candidates"}
        </h1>
        {!confirmed ? (
          <>
            <dl className="exam-details">
              <dt>Candidate</dt>
              <dd>{candidate}</dd>
              <dt>Test</dt>
              <dd>IELTS Academic</dd>
              <dt>Section</dt>
              <dd>{test.type === "reading" ? "Reading" : "Listening"}</dd>
              <dt>Time allowed</dt>
              <dd>{duration}</dd>
            </dl>
            <p>Check the test and section. Use Settings to adjust the text size and contrast.</p>
            <button className="exam-action" onClick={() => setConfirmed(true)}>
              My details are correct
            </button>
          </>
        ) : soundCheck ? (
          <>
            <p>
              Put on your headphones and select Play Sound. Adjust the volume using the control at the top
              right.
            </p>
            <button className="exam-tool" onClick={playSound}>
              Play Sound
            </button>
            {error && <p role="alert">Check your audio output and try again.</p>}
            <p>When you can hear the tones clearly, select Continue.</p>
            <button
              className="exam-action"
              disabled={!played || !volume}
              onClick={() => {
                gain.current?.disconnect();
                setSoundCheck(false);
              }}
            >
              Continue
            </button>
          </>
        ) : (
          <>
            <p>
              <strong>Time allowed</strong> &nbsp;{duration}
            </p>
            <p className="whitespace-pre-line">{instructions(test)}</p>
            <button
              className="exam-action"
              disabled={test.type === "listening" && !volume}
              onClick={() => onStart(volume)}
            >
              Start Test
            </button>
          </>
        )}
      </section>
    </main>
  );
}
