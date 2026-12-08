"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";

// Keeps the conversation list fresh (new messages, unread dots, ordering) by
// re-fetching the server-rendered page on an interval while the tab is visible.
// The open thread manages its own live updates, so this only moves the list.
const LIST_REFRESH_MS = 6000;

export default function InboxLive() {
  const router = useRouter();

  useEffect(() => {
    let timer: ReturnType<typeof setInterval> | null = null;
    const start = () => {
      if (!timer) timer = setInterval(() => router.refresh(), LIST_REFRESH_MS);
    };
    const stop = () => {
      if (timer) clearInterval(timer);
      timer = null;
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") {
        router.refresh();
        start();
      } else {
        stop();
      }
    };
    if (document.visibilityState === "visible") start();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      stop();
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [router]);

  return null;
}
