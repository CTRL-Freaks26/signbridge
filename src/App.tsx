import { lazy, Suspense, useEffect, useSyncExternalStore } from "react";
import ResetDemo from "./components/ResetDemo";
import SignToText from "./components/SignToText";
import SpeechToSign from "./components/SpeechToSign";
import { Hand, Loader } from "./components/ui/Hand";

// Separate screens: they need the camera for themselves, and many visitors never use them.
const SignRecorder = lazy(() => import("./components/SignRecorder"));
const Learn = lazy(() => import("./components/Learn"));

type View = "sign" | "speech" | "learn" | "record";

/** `color` is the screen's own colour, which the phone's status bar takes over. */
const VIEWS: Record<View, { title: string; color: string }> = {
  sign: { title: "Sign to text", color: "#ffc933" },
  speech: { title: "Speech to sign", color: "#3cc7bf" },
  learn: { title: "Learn to sign", color: "#ffffff" },
  record: { title: "Record a sign", color: "#0e1b4d" },
};

function useView(): View {
  const hash = useSyncExternalStore(
    (changed) => {
      window.addEventListener("hashchange", changed);
      return () => window.removeEventListener("hashchange", changed);
    },
    () => window.location.hash.slice(1),
  );
  return hash === "speech" || hash === "learn" || hash === "record" ? hash : "sign";
}

export default function App() {
  const view = useView();

  useEffect(() => {
    document.title = `${VIEWS[view].title} | SignBridge`;
    document.querySelector('meta[name="theme-color"]')?.setAttribute("content", VIEWS[view].color);
    // Seen when a phone scrolls past the end of the page.
    document.documentElement.style.background = VIEWS[view].color;
    window.scrollTo(0, 0);
  }, [view]);

  const current = (id: View) => (view === id ? ("page" as const) : undefined);

  return (
    <div className="app" data-view={view}>
      <header className="nav">
        <a className="brand" href="#sign" translate="no">
          <Hand value={1} size={26} />
          SignBridge
        </a>
        <nav aria-label="Main">
          <div className="toggle">
            <a href="#sign" aria-current={current("sign")}>Sign to text</a>
            <a href="#speech" aria-current={current("speech")}>Speech to sign</a>
          </div>
          <a className="nav-link" href="#learn" aria-current={current("learn")}>Learn</a>
          <a className="nav-link" href="#record" aria-current={current("record")}>
            Record<span className="nav-more"> a sign</span>
          </a>
          {/* On a phone there is no room here; it is on the Learn and teaching screens. */}
          <ResetDemo className="nav-link nav-reset" />
        </nav>
      </header>

      {view === "record" ? (
        <Suspense
          fallback={
            <main className="recorder is-loading">
              <Loader label="Opening the recorder" />
            </main>
          }
        >
          <SignRecorder />
        </Suspense>
      ) : view === "learn" ? (
        <Suspense
          fallback={
            <main className="learn-loading">
              <Loader label="Opening the lessons" />
            </main>
          }
        >
          <Learn />
        </Suspense>
      ) : (
        <main className="bridge">
          <SignToText onScreen={view === "sign"} />
          <SpeechToSign onScreen={view === "speech"} />
        </main>
      )}
    </div>
  );
}
