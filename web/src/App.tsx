import { useEffect, useState } from "react";
import { IS_PREVIEW } from "./api";
import { GoalsView } from "./views/Goals";
import { RecoveryView } from "./views/Recovery";
import { SystemView } from "./views/System";
import { TodayView } from "./views/Today";
import { TrainingView } from "./views/Training";

const ROUTES = [
  { path: "today", label: "Today", view: TodayView },
  { path: "training", label: "Training", view: TrainingView },
  { path: "recovery", label: "Recovery", view: RecoveryView },
  { path: "goals", label: "Goals", view: GoalsView },
  { path: "system", label: "System", view: SystemView },
] as const;

const current = () => window.location.hash.replace(/^#\/?/, "") || "today";

export function App() {
  const [route, setRoute] = useState(current());
  useEffect(() => {
    const on = () => {
      setRoute(current());
      window.scrollTo(0, 0);
    };
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  const active = ROUTES.find((r) => r.path === route) ?? ROUTES[0];
  useEffect(() => {
    document.title = `${active.label} · Lawrence / Training Journal`;
  }, [active]);
  const View = active.view;
  return (
    <div className="shell">
      <header className="masthead">
        <p className="wordmark">
          Lawrence <span>/ Training Journal</span>
        </p>
        <nav className="nav" aria-label="Sections">
          {ROUTES.map((r) => (
            <a key={r.path} href={`#/${r.path}`} aria-current={r.path === active.path ? "page" : undefined}>
              {r.label}
            </a>
          ))}
        </nav>
      </header>
      {IS_PREVIEW ? (
        <p className="preview-banner" role="note">
          <strong>Design preview.</strong> Every number on this page is synthetic sample data, not your Garmin data. Nothing is saved.
        </p>
      ) : null}
      <main>
        <View key={active.path} />
      </main>
    </div>
  );
}
