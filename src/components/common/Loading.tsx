/** The one loading state. `full` (the app opening) is a spinning ring centred on the screen; everywhere else it is a skeleton card: grey lines in the shape of the content that is coming. */
export function Loading({ label = "Loading", full }: { label?: string; full?: boolean }) {
  if (full) {
    return (
      <div className="loading full" role="status" aria-live="polite">
        <span className="loading-ring" aria-hidden="true" />
        <span className="loading-text">{label}<i>.</i><i>.</i><i>.</i></span>
      </div>
    );
  }
  return (
    <div className="skeleton" role="status" aria-live="polite" aria-label={label}>
      <span className="sk sk-title" />
      <span className="sk" />
      <span className="sk sk-mid" />
      <span className="sk sk-short" />
    </div>
  );
}
