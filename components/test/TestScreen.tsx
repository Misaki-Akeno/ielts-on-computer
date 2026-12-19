"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useTestStore, type Session } from "@/lib/store";
import { useCountdown, formatClock } from "@/lib/useTimer";
import { candidate, clockLabel, instructions, partInstructions, listeningTime, timeAlert } from "@/lib/exam";
import { useFullscreen } from "@/lib/useFullscreen";
import { answeredSet, navEntries } from "@/lib/progress";
import { buildEmergencyDraftBackup, triggerBackupDownload } from "@/lib/persistence";
import { getCachedAudioSrc } from "@/lib/audioCache";
import { GroupView } from "@/components/questions/GroupView";
import { AudioRunner, VolumeControl } from "./AudioRunner";
import { Modal } from "./Modal";
import { NavBar } from "./NavBar";
import { NotesPanel, NotesButton } from "./NotesPanel";
import { OptionsMenu } from "./OptionsMenu";
import { Passage } from "./Passage";
import { SplitPane } from "./SplitPane";
import { AnnotationPane } from "./AnnotationPane";

export function TestScreen() {
  const router = useRouter();
  const { hydrated, session, phase, resumeSavedSession } = useTestStore();

  useEffect(() => {
    if (!hydrated) return;
    if (phase === "finished") router.replace("/results");
    if (phase === "idle") router.replace("/");
    if (phase === "running" && session?.paused) {
      resumeSavedSession();
    }
  }, [hydrated, phase, router, session, resumeSavedSession]);

  if (!session || phase !== "running" || session.paused) return null;
  return <Exam session={session} />;
}

function Exam({ session }: { session: Session }) {
  const { test, practice, activePart, activeQuestion, audioPart, volume, responses, endsAt } = session;
  const navigate = useTestStore((s) => s.navigate);
  const submit = useTestStore((s) => s.submit);
  const setVolume = useTestStore((s) => s.setVolume);
  const recordPartTime = useTestStore((s) => s.recordPartTime);
  const syncRemainingTime = useTestStore((s) => s.syncRemainingTime);
  const storageError = useTestStore((s) => s.storageError);
  const sessionConflict = useTestStore((s) => s.sessionConflict);
  const retrySaveSession = useTestStore((s) => s.retrySaveSession);
  const forceTakeoverCloudSession = useTestStore((s) => s.forceTakeoverCloudSession);
  const dismissStorageError = useTestStore((s) => s.dismissStorageError);
  const { isFullscreen, supported, enter } = useFullscreen();
  const [dialog, setDialog] = useState<"help" | "finish" | "hide" | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const part = test.parts.find((p) => p.part === activePart) ?? test.parts[0];
  const reading = test.type === "reading";
  const isRedo = practice?.mode === "redo";
  const isMultiQuestionPractice = Boolean(practice && (isRedo || test.parts.length > 1));
  const playing = !practice && !reading && audioPart > 0;
  const entries = useMemo(() => navEntries(test), [test]);
  const unanswered = entries.length - answeredSet(test, responses).size;
  const time = useCountdown(endsAt, () => submit("time"));
  const remaining = playing
    ? listeningTime(
        session.durations,
        test.audio?.findIndex((track) => track.part === audioPart) ?? 0,
        session.position,
      )
    : time;

  // Track time spent per part/passage: save locally every 5s (zero network) and sync lightweight cloud state every 30s.
  useEffect(() => {
    let lastTick = Date.now();
    let sinceLocalPersist = 0;
    let sinceCloudSync = 0;

    const tick = () => {
      const now = Date.now();
      const delta = now - lastTick;
      lastTick = now;
      if (document.visibilityState === "visible" && delta > 0 && delta < 10_000) {
        recordPartTime(activePart, delta);
        sinceLocalPersist += delta;
        sinceCloudSync += delta;
        if (sinceCloudSync >= 30_000) {
          sinceCloudSync = 0;
          sinceLocalPersist = 0;
          syncRemainingTime(false, true);
        } else if (sinceLocalPersist >= 5000) {
          sinceLocalPersist = 0;
          syncRemainingTime(false, false);
        }
      }
    };

    const interval = window.setInterval(tick, 1000);
    const flush = () => {
      tick();
      syncRemainingTime(true, true);
    };
    const onVisibility = () => {
      if (document.visibilityState === "hidden") {
        flush();
      } else {
        lastTick = Date.now();
      }
    };

    window.addEventListener("pagehide", flush);
    window.addEventListener("beforeunload", flush);
    document.addEventListener("visibilitychange", onVisibility);

    return () => {
      window.clearInterval(interval);
      window.removeEventListener("pagehide", flush);
      window.removeEventListener("beforeunload", flush);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [activePart, recordPartTime, syncRemainingTime]);

  const clock = clockLabel(remaining);
  const partText = partInstructions(test, part);

  function goTo(n: number, targetPart: number) {
    navigate(targetPart, n);
    requestAnimationFrame(() => {
      const el = document.getElementById("q-" + n);
      if (!el) return;
      const wrapper = el.closest<HTMLElement>("[data-question]") ?? el;
      wrapper.scrollIntoView({ block: "center", inline: "nearest" });
      wrapper.querySelector<HTMLInputElement>("input[type=text]")?.focus({ preventScroll: true });
    });
  }
  function trackQuestion(e: React.SyntheticEvent) {
    if (e.type === "click" && !window.getSelection()?.isCollapsed) return;
    const row = (e.target as Element).closest<HTMLElement>("[data-question]");
    if (row?.hasAttribute("data-judgment")) return;
    if (row?.querySelector("#q-" + activeQuestion)) return;
    const n = Number(row?.dataset.question);
    if (n && n !== activeQuestion) navigate(activePart, n);
  }

  const questions = (
    <AnnotationPane key={activePart} area="questions" part={activePart} onNote={setNote}>
      <div className="question-list" onFocus={trackQuestion} onClick={trackQuestion}>
        {part.groups.map((group, i) => (
          <GroupView key={i} group={group} />
        ))}
      </div>
    </AnnotationPane>
  );
  const currentNote = session.notes.find((item) => item.part === activePart && item.id === note);

  const practiceTracks =
    practice && !reading
      ? (test.audio?.length === 1
          ? test.audio
          : test.audio?.filter((track) => track.part === activePart)) ?? []
      : [];

  return (
    <main className="exam">
      {/* Keep the native highlight selectors outside the CSS minifier. */}
      <style>{`::highlight(passage),::highlight(questions) { background-color:var(--highlight-bg); color:var(--highlight-fg) }
::highlight(passage-note),::highlight(questions-note) { text-decoration:underline 2px var(--note-underline) }`}</style>
      <header className="exam-header">
        <div className="exam-identity">
          {practice ? (
            <Link href={practice.returnTo}>
              {isRedo ? "‹ 返回成绩复盘" : "‹ Choose another question"}
            </Link>
          ) : (
            <span title={test.title}>
              <svg width="17" height="19" viewBox="0 0 18 20" aria-hidden>
                <circle cx="9" cy="6" r="4.5" fill="#e7d6c6" />
                <path d="M1 19Q1 11 9 11T17 19Z" fill="#c5d9b7" />
              </svg>
              {candidate}
            </span>
          )}
        </div>
        {practice ? (
          <button
            className="exam-action"
            disabled={!isRedo && unanswered > 0}
            onClick={() => (isRedo && unanswered > 0 ? setDialog("finish") : submit("manual"))}
          >
            {isRedo
              ? `提交错题重做 (${entries.length - unanswered}/${entries.length})`
              : `Check ${entries.length > 1 ? "answers" : "answer"}`}
          </button>
        ) : (
          <div
            role="timer"
            className="exam-clock"
            data-alert={reading && timeAlert(remaining)}
            data-urgent={remaining <= 60}
            title={formatClock(remaining)}
            aria-label={formatClock(remaining) + " remaining"}
          >
            <svg
              aria-hidden
              viewBox="0 0 24 24"
              width="20"
              height="20"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.5"
            >
              <circle cx="12" cy="13" r="8" />
              <path d="M12 8v5l4 1M2 7l5-5m10 0 5 5M6 19l-2 3m14-3 2 3" />
            </svg>
            <strong>{clock.value}</strong>
            <span>
              {clock.unit} {!reading && !playing ? "to check answers" : "left"}
            </span>
          </div>
        )}
        <div className="exam-tools">
          <NotesButton
            onClick={() =>
              setNote(
                currentNote ? null : (session.notes.find((item) => item.part === activePart)?.id ?? null),
              )
            }
          />

          <OptionsMenu />
          {!practice && (
            <>
              <button className="exam-tool" onClick={() => setDialog("help")}>
                Help{" "}
                <span className="help-badge" aria-hidden>
                  ?
                </span>
              </button>
              <button className="exam-tool hide-tool" onClick={() => setDialog("hide")}>
                Hide
              </button>
              {playing && <VolumeControl volume={volume} onChange={setVolume} />}
            </>
          )}
        </div>
      </header>

      {sessionConflict && (
        <div className="audio-problem" role="alert">
          <span>{sessionConflict}</span>
          <button
            type="button"
            className="exam-action"
            onClick={() => void forceTakeoverCloudSession()}
          >
            以当前设备覆盖云端
          </button>
          <button
            type="button"
            className="exam-tool"
            onClick={() => {
              triggerBackupDownload(buildEmergencyDraftBackup(session), "ielts-exam-draft");
            }}
          >
            导出本地草稿
          </button>
        </div>
      )}

      {storageError && (
        <div className="audio-problem" role="alert">
          <span>{storageError}</span>
          <button
            type="button"
            className="exam-tool"
            onClick={() => void retrySaveSession()}
          >
            重试保存
          </button>
          <button
            type="button"
            className="exam-action"
            onClick={() => {
              triggerBackupDownload(buildEmergencyDraftBackup(session), "ielts-exam-draft");
            }}
          >
            导出草稿
          </button>
          <button
            type="button"
            className="exam-tool"
            onClick={dismissStorageError}
          >
            忽略
          </button>
        </div>
      )}

      {(!practice || isMultiQuestionPractice) && (
        <div className="part-banner">
          <h1>
            {isRedo ? `错题重做 · ` : ""}
            {part.heading && !/^Reading Passage \d+$/i.test(part.heading)
              ? part.heading
              : "Part " + activePart}
          </h1>
          <p>
            {part.instructions &&
            !/^You should spend about .*Reading Passage \d+ below\.$/i.test(part.instructions) ? (
              part.instructions
            ) : (
              <>
                {partText.lead} <strong>{partText.range}</strong>.
              </>
            )}
          </p>
        </div>
      )}

      {practice && !reading && practiceTracks.length > 0 && (
        <section className="practice-audio">
          {practiceTracks.map((track) => (
            <audio
              key={track.url}
              controls
              preload="metadata"
              src={getCachedAudioSrc(track.url)}
            />
          ))}
        </section>
      )}
      {playing && <AudioRunner test={test} />}

      <div className="exam-workspace">
        {reading && part.passage ? (
          <SplitPane
            left={
              <AnnotationPane key={activePart} area="passage" part={activePart} onNote={setNote}>
                <Passage passage={part.passage} />
              </AnnotationPane>
            }
            right={questions}
            stackOnMobile={!!practice && !isRedo}
          />
        ) : (
          <div className="listening-pane">{questions}</div>
        )}
        <NotesPanel openId={currentNote?.id ?? null} onClose={() => setNote(null)} onSelect={setNote} />
      </div>

      {(!practice || isMultiQuestionPractice) && <NavBar test={test} onGoTo={goTo} />}
      {dialog === "help" && (
        <Modal
          title="Help"
          onClose={() => setDialog(null)}
          footer={
            <>
              {supported && !isFullscreen && (
                <button className="exam-tool" onClick={enter}>
                  Full screen
                </button>
              )}
              <button className="exam-tool" onClick={() => setDialog("finish")}>
                End practice test early
              </button>
            </>
          }
        >
          <h3 className="mb-2 font-bold">Test instructions</h3>
          <p className="whitespace-pre-line">{instructions(test)}</p>
          <h3 className="mb-2 mt-5 font-bold">Using the screen</h3>
          <ul className="list-disc space-y-2 pl-5">
            <li>
              Choose a number to go to a question. The current number is highlighted. Answered questions are
              shaded.
            </li>
            <li>Tick Review to circle a question number. Select the number to return to it.</li>
            <li>
              Select text and right-click to highlight or add notes. Right-click a mark to clear it. Clear all
              removes all marks in that pane.
            </li>
            <li>Open Settings to change text size or contrast.</li>
            {reading && <li>Drag the divider to resize the panes. Select a statement to see its options.</li>}
            <li>
              Hide covers the screen. The timer continues{!reading && " and the recording keeps playing"}.
            </li>
          </ul>
        </Modal>
      )}
      {dialog === "finish" && (
        <Modal
          title={isRedo ? "提交错题重做？" : "End practice test?"}
          onClose={() => setDialog(null)}
          footer={
            <>
              <button className="exam-tool" onClick={() => setDialog(null)}>
                Keep working
              </button>
              <button className="exam-action" onClick={() => submit("manual")}>
                Submit answers
              </button>
            </>
          }
        >
          {unanswered
            ? `${unanswered} of ${entries.length} questions unanswered.`
            : "All questions answered."}{" "}
          You cannot change your answers after submitting.
        </Modal>
      )}
      {dialog === "hide" && <HiddenScreen onResume={() => setDialog(null)} />}
    </main>
  );
}

function HiddenScreen({ onResume }: { onResume: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return (
    <dialog ref={ref} aria-label="Test hidden" className="hidden-screen" onCancel={onResume}>
      <p>Your test is hidden. The timer is still running.</p>
      <button className="exam-action" onClick={onResume}>
        Resume
      </button>
    </dialog>
  );
}
