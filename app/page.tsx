import Link from "next/link";
import { HomeDashboard } from "@/components/setup/HomeDashboard";
import { StartLayout } from "@/components/setup/StartLayout";

const SECTIONS = [
  { type: "Listening", href: "/setup/listening" },
  { type: "Reading", href: "/setup/reading" },
] as const;

export default function Home() {
  return (
    <StartLayout activePage="home">
      <header className="mb-8 pt-2 sm:mb-10 sm:pt-5">
        <h1 className="font-serif text-4xl leading-none tracking-tight sm:text-6xl">Choose a section</h1>
        <p className="mt-4 max-w-lg leading-relaxed text-muted">
          Take a timed test or practise one question at a time.
        </p>
      </header>
      <div className="mb-6 grid gap-3 sm:grid-cols-2 sm:gap-5">
        {SECTIONS.map(({ type, href }) => (
          <Link
            key={type}
            href={href}
            className="group flex min-h-28 items-center justify-between gap-3 rounded-2xl border border-edge bg-bg px-5 py-5 transition-colors hover:border-accent sm:min-h-36 sm:px-7"
          >
            <span className="font-serif text-2xl tracking-tight sm:text-3xl">{type}</span>
            <span
              aria-hidden
              className="rounded-full bg-panel px-3 py-1.5 text-lg text-accent transition-colors group-hover:bg-accent group-hover:text-accent-fg"
            >
              →
            </span>
          </Link>
        ))}
      </div>
      <HomeDashboard />
    </StartLayout>
  );
}
