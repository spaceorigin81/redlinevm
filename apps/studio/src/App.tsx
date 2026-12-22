import { useEffect, useRef, useState, type ReactElement } from "react";
import { BrandLogo, GoldRingIcon, PlusIcon } from "./components/BrandLogo";
import { ScrambleText } from "./components/ScrambleText";
import { Workbench, type WorkbenchTab } from "./components/Workbench";
import {
  computeTimelineState,
  SCROLL_SMOOTH_TAU_SEC,
  scrollYToS,
  tauToScrollY,
  type TimelineFrameState,
} from "./engine/timeline";
import { WebGLFibresEngine } from "./engine/webgl-fibres";

export function App(): ReactElement {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const engineRef = useRef<WebGLFibresEngine | null>(null);
  const [wbTab, setWbTab] = useState<WorkbenchTab>("universal");
  const [wbFullscreen, setWbFullscreen] = useState<boolean>(false);
  const [timeline, setTimeline] = useState<TimelineFrameState>(() =>
    computeTimelineState(
      0,
      0,
      typeof window !== "undefined" &&
        window.matchMedia("(prefers-reduced-motion: reduce)").matches,
    ),
  );

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    let reducedMotion = mq.matches;
    const onMqChange = (e: MediaQueryListEvent) => {
      reducedMotion = e.matches;
    };
    mq.addEventListener("change", onMqChange);

    const engine = new WebGLFibresEngine(canvas);
    engineRef.current = engine;

    const onResize = () => {
      engine.resize(window.innerWidth, window.innerHeight);
    };
    window.addEventListener("resize", onResize, { passive: true });

    let rafId = 0;
    const mountTime = performance.now();
    let prevTime = mountTime;
    let sSm = scrollYToS(window.scrollY, window.innerHeight);
    let lastReactCommit = 0;

    const tick = (now: number) => {
      const dt = Math.min(0.05, Math.max(0.001, (now - prevTime) / 1000));
      prevTime = now;
      const elapsedSec = (now - mountTime) / 1000;

      const targetS = scrollYToS(window.scrollY, window.innerHeight);
      if (reducedMotion) {
        sSm = targetS;
      } else {
        sSm = targetS + (sSm - targetS) * Math.exp(-dt / SCROLL_SMOOTH_TAU_SEC);
      }

      const nextState = computeTimelineState(elapsedSec, sSm, reducedMotion);
      engine.render(nextState, elapsedSec);

      // Update React UI smoothly (~60fps during intro/motion, throttled lightly otherwise)
      if (now - lastReactCommit >= 14) {
        lastReactCommit = now;
        setTimeline(nextState);
      }

      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);

    return () => {
      window.cancelAnimationFrame(rafId);
      window.removeEventListener("resize", onResize);
      mq.removeEventListener("change", onMqChange);
      engine.destroy();
      engineRef.current = null;
    };
  }, []);

  function scrollToTau(tauTarget: number): void {
    const y = tauToScrollY(tauTarget, window.innerHeight);
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    window.scrollTo({ top: y, behavior: reduced ? "auto" : "smooth" });
  }

  function openWorkbench(tab: WorkbenchTab, enterFullscreen = false): void {
    setWbTab(tab);
    scrollToTau(22.6);
    if (enterFullscreen) {
      setWbFullscreen(true);
    }
  }

  const primaryWipePct = Math.round((1 - timeline.heroPrimaryWipe) * 1000) / 10;

  return (
    <>
      {/* Empty scroll spacer driving the entire 18 * 0.22vh + 100vh stage */}
      <div
        id="track"
        style={{ height: "calc(18 * (0.22 * 100vh) + 100vh)" }}
        aria-hidden="true"
      />

      {/* Fixed full-screen stage */}
      <div
        id="stage"
        style={{
          position: "fixed",
          inset: 0,
          overflow: "hidden",
          backgroundColor: "#0e0904",
        }}
      >
        {/* WebGL2 Energy Fibres canvas */}
        <canvas
          ref={canvasRef}
          style={{
            position: "absolute",
            inset: 0,
            width: "100%",
            height: "100%",
            display: "block",
            pointerEvents: "none",
          }}
        />

        {/* Fixed Top Navigation (92u tall) */}
        <header
          style={{
            position: "absolute",
            top: 0,
            left: 0,
            right: 0,
            height: "calc(92 * var(--u))",
            minHeight: "64px",
            opacity: timeline.navOpacity,
            zIndex: 30,
            pointerEvents: "auto",
          }}
          className="flex items-center justify-between px-[calc(71*var(--u))] max-[820px]:px-5"
        >
          <div className="flex items-center gap-[calc(11*var(--u))] max-[820px]:gap-2.5 shrink-0">
            <BrandLogo />
            <span
              className="font-medium tracking-[-0.02em]"
              style={{ fontSize: "calc(18 * var(--u))", color: "#f5f4f7" }}
            >
              <span className="max-[820px]:text-[16px]">RedlineVM</span>
            </span>
            <span
              className="font-mono-tabular text-[11.5px] px-2 py-0.5 rounded"
              style={{
                color: "#CBC0B0",
                border: "1px solid rgba(240,198,110,0.22)",
              }}
            >
              MIT
            </span>
          </div>

          {/* Center links starting at x = 615u on desktop */}
          <nav
            aria-label="Primary"
            className="hidden min-[821px]:flex items-center gap-[calc(28*var(--u))]"
            style={{
              position: "absolute",
              left: "calc(615 * var(--u))",
              top: "50%",
              transform: "translateY(-50%)",
            }}
          >
            <button
              type="button"
              className="rvm-nav-link"
              onClick={() => scrollToTau(5.2)}
            >
              Compiler
            </button>
            <button
              type="button"
              className="rvm-nav-link"
              onClick={() => scrollToTau(14.3)}
            >
              Redline Engine +
            </button>
            <button
              type="button"
              className="rvm-nav-link"
              onClick={() => openWorkbench("sandbox")}
            >
              Sandbox
            </button>
            <button
              type="button"
              className="rvm-nav-link"
              onClick={() => openWorkbench("oracle")}
            >
              Oracle &amp; Eval
            </button>
          </nav>

          <button
            type="button"
            onClick={() => openWorkbench("universal", true)}
            className="rvm-pill-dark shrink-0"
          >
            Launch Workbench
          </button>
        </header>

        {/* Moment 1 — Hero (left: 71u, vertically centred minus 185u) */}
        <section
          aria-label="Hero"
          style={{
            position: "absolute",
            left: "calc(71 * var(--u))",
            top: "calc(50% - 185 * var(--u))",
            maxWidth: "calc(560 * var(--u))",
            opacity: timeline.heroOpacity,
            transform: `translate3d(0, ${timeline.heroShiftVh}vh, 0)`,
            pointerEvents: timeline.heroOpacity > 0.25 ? "auto" : "none",
            zIndex: 10,
          }}
          className="max-[820px]:!left-5 max-[820px]:!right-5 max-[820px]:!top-[calc(50%-90px)] max-[820px]:!max-w-none"
        >
          <div className="rvm-eyebrow mb-[calc(18*var(--u))] max-[820px]:mb-3">
            <GoldRingIcon />
            <ScrambleText
              text="LIVING CONTRACT COMPILER"
              elapsed={timeline.heroTitleElapsed}
            />
          </div>

          <h1
            className="rvm-heading m-0"
            style={{ fontSize: "calc(50 * var(--u))" }}
          >
            <span className="block max-[820px]:text-[34px]">
              <ScrambleText
                text="Deterministic Math"
                elapsed={timeline.heroTitleElapsed}
              />
            </span>
            <span className="block max-[820px]:text-[34px]">
              <ScrambleText
                text="For Amended Contracts"
                elapsed={timeline.heroTitleElapsed}
                startOffset={0.27}
              />
            </span>
          </h1>

          <p
            className="m-0 mt-[calc(22*var(--u))] max-[820px]:mt-4 max-[820px]:text-[13.5px]"
            style={{
              fontSize: "calc(15.5 * var(--u))",
              lineHeight: 1.55,
              color: "rgba(245, 244, 247, 0.62)",
              opacity: timeline.heroParagraphOpacity,
            }}
          >
            Standard text pipelines smash $1,500,000,000 into 2,000,000,000 when redlines strip styling. RedlineVM parses real SEC HTML, gates every byte with SHA-256, and compiles live Decimal decisions.
          </p>

          <div className="flex flex-wrap items-center gap-[calc(14*var(--u))] max-[820px]:gap-2.5 mt-[calc(28*var(--u))] max-[820px]:mt-5">
            <button
              type="button"
              onClick={() => openWorkbench("universal", false)}
              className="rvm-pill-primary"
              style={{
                clipPath: `inset(0 ${primaryWipePct}% 0 0 round 999px)`,
              }}
            >
              <span>Open Compiler</span>
              <span className="rvm-stage-btn-disc">
                <PlusIcon />
              </span>
            </button>

            <button
              type="button"
              onClick={() => openWorkbench("oracle")}
              className="rvm-pill-dark"
              style={{ opacity: timeline.heroSecondaryOpacity }}
            >
              View Oracle (98.88%)
            </button>
          </div>
        </section>

        {/* Moment 2 — Section B (left: 71u, centre +66u, scrambles in at τ = 4.8) */}
        <section
          aria-label="Redline Integrity"
          style={{
            position: "absolute",
            left: "calc(71 * var(--u))",
            top: "calc(50% + 66 * var(--u))",
            transform: `translate3d(0, calc(-50% + ${timeline.secBShiftVh}vh), 0)`,
            maxWidth: "calc(520 * var(--u))",
            opacity: timeline.secBOpacity,
            visibility: timeline.secBVisible ? "visible" : "hidden",
            pointerEvents: "none",
            zIndex: 10,
          }}
          className="max-[820px]:!left-5 max-[820px]:!right-5 max-[820px]:!max-w-none max-[820px]:!top-[62%]"
        >
          <div className="rvm-eyebrow mb-[calc(14*var(--u))] max-[820px]:mb-2.5">
            <GoldRingIcon />
            <ScrambleText
              text="REDLINE INTEGRITY"
              elapsed={timeline.secBElapsed}
            />
          </div>
          <h2
            className="rvm-heading m-0"
            style={{ fontSize: "calc(38 * var(--u))" }}
          >
            <span className="block max-[820px]:text-[28px]">
              <ScrambleText
                text="One Parser."
                elapsed={timeline.secBElapsed}
              />
            </span>
            <span className="block max-[820px]:text-[28px]">
              <ScrambleText
                text="Zero Deleted-Clause Leaks."
                elapsed={timeline.secBElapsed}
                startOffset={0.22}
              />
            </span>
          </h2>
          <p
            className="m-0 mt-[calc(16*var(--u))] max-[820px]:mt-3 max-[820px]:text-[13px]"
            style={{
              fontSize: "calc(14.5 * var(--u))",
              lineHeight: 1.55,
              color: "rgba(245, 244, 247, 0.62)",
            }}
          >
            Verified against Autodesk&apos;s clean May 8, 2025 SEC filing at 98.88% token recall — separating stricken deletions from double-underlined insertions before a single formula runs.
          </p>
        </section>

        {/* Moment 3 — Section C (centred, centre +168u, scrambles in at τ = 14.0) */}
        <section
          aria-label="Byte-Verified Execution"
          style={{
            position: "absolute",
            left: "50%",
            top: "calc(50% + 168 * var(--u))",
            transform: `translate3d(-50%, calc(-50% + ${timeline.secCShiftVh}vh), 0)`,
            textAlign: "center",
            width: "min(92vw, calc(760 * var(--u)))",
            opacity: timeline.secCOpacity,
            visibility: timeline.secCVisible ? "visible" : "hidden",
            pointerEvents: "none",
            zIndex: 10,
          }}
        >
          <div className="rvm-eyebrow mb-[calc(14*var(--u))] max-[820px]:mb-2.5 justify-center">
            <GoldRingIcon />
            <ScrambleText
              text="BYTE-VERIFIED EXECUTION"
              elapsed={timeline.secCElapsed}
            />
          </div>
          <h2
            className="rvm-heading m-0"
            style={{ fontSize: "calc(34 * var(--u))" }}
          >
            <span className="block max-[820px]:text-[25px]">
              <ScrambleText
                text="Every Dollar Compiled"
                elapsed={timeline.secCElapsed}
              />
            </span>
            <span className="block max-[820px]:text-[25px]">
              <ScrambleText
                text="From Real SEC Filings"
                elapsed={timeline.secCElapsed}
                startOffset={0.22}
              />
            </span>
          </h2>
        </section>

        {/* Moment 4 — Rising Live RedlineVM Compiler Workbench (τ = 19.3..22.6) */}
        <div
          style={{
            position: "absolute",
            inset: 0,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            padding: wbFullscreen
              ? "0"
              : "calc(76 * var(--u)) 2vw calc(18 * var(--u))",
            perspective: wbFullscreen ? "none" : "calc(1400 * var(--u))",
            pointerEvents: "none",
            zIndex: wbFullscreen ? 50 : 20,
          }}
          className="max-[820px]:!pt-[70px] max-[820px]:!px-2 max-[820px]:!pb-2"
        >
          <div
            style={
              wbFullscreen
                ? {
                    width: "100vw",
                    height: "100vh",
                    opacity: 1,
                    visibility: "visible",
                  }
                : {
                    width: "96vw",
                    maxWidth: "1600px",
                    opacity: timeline.wbOpacity,
                    visibility: timeline.wbOpacity > 0.005 ? "visible" : "hidden",
                    transformOrigin: "top center",
                    transform: `translate3d(0, ${timeline.wbTranslateYVh}vh, 0) rotateX(${timeline.wbRotateXDeg}deg)`,
                    willChange: "transform, opacity",
                  }
            }
          >
            <Workbench
              tab={wbTab}
              onTabChange={setWbTab}
              interactive={wbFullscreen || timeline.wbInteractive}
              fullscreen={wbFullscreen}
              onToggleFullscreen={() => setWbFullscreen((p) => !p)}
            />
          </div>
        </div>
      </div>
    </>
  );
}
