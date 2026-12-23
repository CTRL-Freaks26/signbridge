import { lazy, Suspense, useEffect, useSyncExternalStore } from "react";
import SignToText from "./components/SignToText";
import SpeechToSign from "./components/SpeechToSign";
import { Hand, Loader } from "./components/ui/Hand";
import { Icon } from "./components/ui/Icon";

// A separate screen: it needs the camera for itself, and most visitors never use it.
const SignRecorder = lazy(() => import("./components/SignRecorder"));

type View = "sign" | "speech" | "record";

/** `color` is the screen's own colour, which the phone's status bar takes over. */
const VIEWS: Record<View, { title: string; color: string }> = {
  sign: { title: "Sign to text", color: "#ffc933" },
  speech: { title: "Speech to sign", color: "#3cc7bf" },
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
  return hash === "speech" || hash === "record" ? hash : "sign";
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
          {/* A large screen shows both directions at once, so there one link opens them. */}
          <a className="nav-wide" href="#sign" aria-current={view === "record" ? undefined : "page"}>
            Translate
          </a>
          <a className="nav-narrow" href="#sign" aria-current={current("sign")}>
            <Icon name="hand" />
            Sign to text
          </a>
          <a className="nav-narrow" href="#speech" aria-current={current("speech")}>
            <Icon name="mic" />
            Speech to sign
          </a>
          <a href="#record" aria-current={current("record")}>
            <Icon name="camera" />
            Record a sign
          </a>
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
      ) : (
        <main className="bridge">
          <SignToText />
          <SpeechToSign />
        </main>
      )}
    </div>
  );
}
