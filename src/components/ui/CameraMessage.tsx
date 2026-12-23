import type { RecognizerStatus } from "../../hooks/useSignRecognizer";
import { Loader } from "./Hand";

type CameraMessageProps = { status: RecognizerStatus; progress: number; onStart: () => void };

/** What lies over the camera picture until it works: off, waiting, or what went wrong. */
export function CameraMessage({ status, progress, onStart }: CameraMessageProps) {
  if (status === "off") {
    return (
      <div className="stage-message">
        <p className="stage-title">Your camera is off</p>
        <button type="button" className="btn is-main" onClick={onStart}>
          Turn on camera
        </button>
        <p>The video stays on this device.</p>
      </div>
    );
  }
  if (status === "starting") {
    return (
      <div className="stage-message">
        <Loader label="Starting the camera" detail="Allow the camera if your browser asks." />
      </div>
    );
  }
  if (status === "loading") {
    return (
      <div className="stage-message is-over-video">
        {progress < 1 ? (
          <Loader label="Downloading hand tracking" value={progress} />
        ) : (
          <Loader label="Starting hand tracking" />
        )}
      </div>
    );
  }
  if (status === "ready") return null;
  return (
    <div className="stage-message" role="alert">
      <p className="stage-title">
        {status === "failed" ? "Hand tracking could not run" : "SignBridge cannot see you"}
      </p>
      <p>
        {status === "failed"
          ? "Check your internet connection and try again. If it keeps failing, use another browser or device."
          : "Allow the camera for this site in your browser settings, then try again."}
      </p>
      <button type="button" className="btn is-main" onClick={onStart}>
        Try again
      </button>
    </div>
  );
}
