import { lazy, StrictMode, Suspense, useSyncExternalStore } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import "./index.css";

// A separate screen, not a panel: it needs the camera for itself, and most visitors never use it.
const SignRecorder = lazy(() => import("./components/SignRecorder"));

function Root() {
  const hash = useSyncExternalStore(
    (changed) => {
      window.addEventListener("hashchange", changed);
      return () => window.removeEventListener("hashchange", changed);
    },
    () => window.location.hash,
  );
  if (hash !== "#record") return <App />;
  return (
    <Suspense fallback={<p role="status">Loading…</p>}>
      <SignRecorder />
    </Suspense>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Root />
  </StrictMode>,
);
