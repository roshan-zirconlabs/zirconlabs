"use client";

import Link from "next/link";
import { EmptyState, PageShell } from "@/components/ui/page";

/** Shown when a page fails to render, e.g. while the database is unreachable. */
export default function ErrorPage({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <PageShell width="narrow" className="pt-20">
      <EmptyState
        title="Something went wrong"
        body="This page could not be loaded right now. Your bots keep running on our servers; only this page is affected."
        action={
          <div className="flex flex-wrap justify-center gap-2">
            <button type="button" onClick={reset} className="c-btn-primary">
              Try again
            </button>
            <Link href="/dashboard" className="c-btn-ghost">
              Mission control
            </Link>
          </div>
        }
      />
    </PageShell>
  );
}
