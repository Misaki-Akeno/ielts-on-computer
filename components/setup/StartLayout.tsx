import Link from "next/link";
import type { TestType } from "@/lib/schema";

export function StartLayout({
  type,
  courseId,
  activePage,
  children,
}: {
  type?: TestType;
  courseId?: string;
  activePage?: "home" | "history";
  children: React.ReactNode;
}) {
  return (
    <main className="min-h-dvh bg-[color-mix(in_srgb,var(--bg-panel)_66%,var(--bg))]">
      <header className="border-b border-edge bg-bg">
        <div className="mx-auto flex max-w-4xl flex-wrap items-center justify-between gap-x-6 gap-y-2 px-5 py-4 sm:px-8">
          <Link href="/" className="border-l-2 border-accent pl-3 text-sm font-bold tracking-tight">
            IELTS on computer
          </Link>
          <nav aria-label="Primary navigation" className="flex flex-wrap items-center gap-1">
            {(["listening", "reading"] as const).map((tab) => (
              <Link
                key={tab}
                href={"/setup/" + tab + (courseId ? "?course=" + encodeURIComponent(courseId) : "")}
                aria-current={tab === type ? "page" : undefined}
                className="rounded-md px-3 py-1.5 text-sm font-medium capitalize text-muted hover:text-fg aria-[current=page]:bg-panel aria-[current=page]:text-fg"
              >
                {tab}
              </Link>
            ))}
            <Link
              href="/history"
              aria-current={activePage === "history" ? "page" : undefined}
              className="rounded-md px-3 py-1.5 text-sm font-medium text-muted hover:text-fg aria-[current=page]:bg-panel aria-[current=page]:text-fg"
            >
              学习记录
            </Link>
          </nav>
        </div>
      </header>
      <div className="mx-auto max-w-4xl px-5 py-10 sm:px-8 sm:py-14">{children}</div>
    </main>
  );
}
