"use client";

import { useEffect, useRef, useState } from "react";

// He nods at 90 beats a minute in the loop. Other songs speed that up or slow it down.
const NOD = 90;
const BEAT = 60 / NOD;

// When the opening ends in the first song, and when the name has finished forming.
const OPENING_END = 20;
const NAME_READY = 17.2;

// Jaan Pehchan Ho is counted at half time, or he'd shake his head off.
const songs = [
  { file: "big-dawgs-e06539819c21", title: "Big Dawgs", artist: "Hanumankind & Kalmi", bpm: 90 },
  { file: "elephant-8ba6a02db720", title: "Elephant", artist: "Tame Impala", bpm: 123 },
  { file: "jaan-pehchan-ho-a10b63d4abe0", title: "Jaan Pehchan Ho", artist: "Mohammed Rafi", bpm: 94.5 },
  { file: "aruarian-dance-d2bd0776b559", title: "Aruarian Dance", artist: "Nujabes", bpm: 99.24 },
  { file: "voodoo-child-3d7ce584c271", title: "Voodoo Child", artist: "Jimi Hendrix", bpm: 87 },
];

// Screens with enough pixels to show more than 1080p.
const LARGE = "(min-height: 1100px), (min-width: 1200px) and (min-resolution: 1.5dppx)";

type Scene = "door" | "opening" | "home";

export function Stage({ children }: { children: React.ReactNode }) {
  const [scene, setScene] = useState<Scene>("door");
  const [film, setFilm] = useState<"still" | "opening" | "loop">("still");
  const [song, setSong] = useState(0);
  const [muted, setMuted] = useState(false);
  const audio = useRef<HTMLAudioElement>(null);
  const door = useRef<HTMLVideoElement>(null);
  const opening = useRef<HTMLVideoElement>(null);
  const loop = useRef<HTMLVideoElement>(null);

  function startLoop() {
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    void loop.current?.play();
  }

  function open() {
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return skip();
    setTimeout(() => door.current?.pause(), 900);
    setScene("opening");
    setFilm("opening");
    void opening.current?.play();
    // Without the song the film still plays.
    audio.current?.play().catch(() => {});
  }

  function skip() {
    door.current?.pause();
    setScene("home");
    setFilm("still");
    opening.current?.pause();
    startLoop();
    if (!audio.current) return;
    audio.current.currentTime = OPENING_END;
    audio.current.play().catch(() => {});
  }

  function nextSong() {
    const next = (song + 1) % songs.length;
    setSong(next);
    if (!audio.current) return;
    audio.current.src = `/audio/${songs[next].file}.m4a`;
    audio.current.play().catch(() => {});
  }

  // The song leads and the film follows, so the headphones land on the drop
  // and every nod lands on a beat. Changing the speed can make a video stutter,
  // so it only changes once the two are audibly apart.
  useEffect(() => {
    if (scene === "door") return;
    const timer = setInterval(() => {
      const video = film === "loop" ? loop.current : opening.current;
      const track = audio.current;
      if (!video || !track || video.paused) return;
      const setRate = (rate: number) => {
        if (Math.abs(video.playbackRate - rate) > 0.001) video.playbackRate = rate;
      };
      const tempo = film === "loop" ? songs[song].bpm / NOD : 1;
      if (track.paused || track.readyState < 3) {
        setRate(tempo);
        return;
      }
      let behind = track.currentTime * tempo - video.currentTime;
      if (film === "loop") behind -= Math.round(behind / BEAT) * BEAT;
      else if (Math.abs(behind) > 0.25) {
        video.currentTime = track.currentTime;
        return;
      }
      const correcting = Math.abs(video.playbackRate - tempo) > 0.001;
      if (Math.abs(behind) < (correcting ? 0.01 : 0.04)) setRate(tempo);
      else if (!correcting || Math.sign(behind) !== Math.sign(video.playbackRate - tempo)) {
        setRate(tempo * (1 + Math.sign(behind) * 0.04));
      }
    }, 200);
    return () => clearInterval(timer);
  }, [scene, film, song]);

  const { title, artist } = songs[song];

  return (
    <main className="stage" data-scene={scene} data-film={film}>
      <h1 className="sr-only">Earbleed</h1>

      <div className="film" aria-hidden>
        <picture>
          <source media="(max-aspect-ratio: 1/1)" srcSet="/film/tall.webp" />
          <img src="/film/wide.webp" alt="" />
        </picture>
        <video
          ref={opening}
          className="opening"
          muted
          playsInline
          preload="auto"
          onTimeUpdate={(event) => {
            if (event.currentTarget.currentTime >= NAME_READY) setScene("home");
          }}
          onWaiting={() => audio.current?.pause()}
          onPlaying={() => audio.current?.play().catch(() => {})}
          onEnded={startLoop}
        >
          <source media="(max-aspect-ratio: 1/1)" src="/film/tall-opening.mp4" type="video/mp4" />
          <source media={LARGE} src="/film/wide-opening-1440.mp4" type="video/mp4" />
          <source src="/film/wide-opening.mp4" type="video/mp4" />
        </video>
        <video
          ref={loop}
          className="loop"
          muted
          loop
          playsInline
          preload="auto"
          onPlaying={() => setFilm("loop")}
        >
          <source media="(max-aspect-ratio: 1/1)" src="/film/tall-loop.mp4" type="video/mp4" />
          <source media={LARGE} src="/film/wide-loop-1440.mp4" type="video/mp4" />
          <source src="/film/wide-loop.mp4" type="video/mp4" />
        </video>
      </div>

      <button type="button" className="door" onClick={open}>
        <video ref={door} autoPlay muted loop playsInline poster="/film/door.webp" aria-hidden>
          <source src="/film/door.mp4" type="video/mp4" />
        </video>
        <span>Open it. If you dare.</span>
      </button>

      {scene !== "home" && (
        <button type="button" className="skip" onClick={skip}>
          Skip to download
        </button>
      )}

      {children}

      <button
        type="button"
        className="sound"
        aria-pressed={!muted}
        aria-label={`Music: ${title} by ${artist}`}
        onClick={() => setMuted(!muted)}
      >
        <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
          <path d="M4 9.5v5h3.5L12 18.5v-13L7.5 9.5H4Z" fill="currentColor" />
          {muted ? <path d="m16 9.5 5 5m0-5-5 5" /> : <path d="M15.5 9a4.2 4.2 0 0 1 0 6M18 6.5a7.8 7.8 0 0 1 0 11" />}
        </svg>
        <span>
          <b>{title}</b>
          {artist}
        </span>
      </button>

      <audio ref={audio} src={`/audio/${songs[0].file}.m4a`} preload="auto" muted={muted} onEnded={nextSong} />
    </main>
  );
}
