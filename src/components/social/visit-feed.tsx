import { useMutation } from "convex/react";
import { useRouter } from "expo-router";
import { createContext, type ReactNode, useEffect, useRef, useState } from "react";

import { signInRoute } from "@/lib/account/sign-in-context";
import { convexErrorCode } from "@/lib/network-error";
import { canReadPublic } from "@/lib/social/social-status";
import { usePendingLikes } from "@/lib/social/use-pending-likes";
import { useSocialQuery } from "@/lib/social/use-social-query";
import type { SocialSession } from "@/lib/social/use-social-session";

import { api } from "../../../convex/_generated/api";
import { VisitReactionsSheet } from "./visit-reactions-sheet";

type Sheet = { kind: "comments" | "likes"; postId: string };
type ArtworkProgress = { revision: number; pages: number; offset: number };

export const ArtworkProgressContext = createContext<Map<string, ArtworkProgress> | null>(null);
export const VisitReactionsContext = createContext<{
  session: SocialSession;
  open: (sheet: Sheet) => void;
  likes: ReturnType<typeof usePendingLikes<string>>;
} | null>(null);

// Rows can unmount while a live cursor is replaced. Keep interactions for this session, never the post content.
export function VisitFeed({
  session,
  children,
  initialCommentsFor,
}: {
  session: SocialSession;
  children: ReactNode;
  initialCommentsFor?: string;
}) {
  const [sheet, setSheet] = useState<Sheet | null>(
    initialCommentsFor ? { kind: "comments", postId: initialCommentsFor } : null,
  );
  const [artworkProgress] = useState(() => new Map<string, ArtworkProgress>());
  const setLike = useMutation(api.visitReactions.setLike);
  const likes = usePendingLikes((postId, liked) => setLike({ postId, liked }));
  if (sheet && !canReadPublic(session.status)) setSheet(null);
  return (
    <VisitReactionsContext value={{ session, open: setSheet, likes }}>
      <ArtworkProgressContext value={artworkProgress}>{children}</ArtworkProgressContext>
      {sheet && <ActiveSheet key={sheet.postId} sheet={sheet} session={session} onDismiss={() => setSheet(null)} />}
    </VisitReactionsContext>
  );
}

export const joinRoute = (session: SocialSession) =>
  session.status === "profile-required" ? "/create-profile" : signInRoute("reactions");

function ActiveSheet({ sheet, session, onDismiss }: { sheet: Sheet; session: SocialSession; onDismiss: () => void }) {
  const router = useRouter();
  const summary = useSocialQuery(api.visitReactions.getSummary, { postId: sheet.postId }, session.key);
  const revoked = convexErrorCode(summary.error) === "not_found";
  useEffect(() => {
    if (revoked) onDismiss();
  }, [revoked, onDismiss]);
  const [leaving, setLeaving] = useState(false);
  // A modal route presented while the native sheet is still closing can't be dismissed afterwards, so it waits.
  const afterSheet = useRef<() => void>(undefined);
  const leaveSheet = (open: () => void) => {
    afterSheet.current = open;
    setLeaving(true);
  };
  const sheetClosed = () => {
    const open = afterSheet.current;
    afterSheet.current = undefined;
    onDismiss();
    open?.();
  };
  if (revoked) return null;
  return (
    <VisitReactionsSheet
      kind={sheet.kind}
      visit={sheet}
      summary={summary.data}
      session={session}
      presented={!leaving}
      onDismiss={onDismiss}
      onDismissed={sheetClosed}
      onLeave={leaveSheet}
      onJoin={() => leaveSheet(() => router.push(joinRoute(session)))}
    />
  );
}
