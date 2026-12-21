import type { FunctionReturnType } from "convex/server";
import { useRouter } from "expo-router";
import { use } from "react";
import { StyleSheet, View } from "react-native";

import { MotionPressable } from "@/components/motion-pressable";
import { ThemedText as Text } from "@/components/themed-text";
import { Gallery } from "@/constants/theme";
import { withPendingLike } from "@/lib/social/presentation";
import { canReadPublic, needsToJoin } from "@/lib/social/social-status";
import type { SharedVisit } from "@/lib/social/types";
import { useSocialQuery } from "@/lib/social/use-social-query";
import { useSocialSession } from "@/lib/social/use-social-session";

import { api } from "../../../convex/_generated/api";
import { LikeHeart } from "./like-heart";
import { ReactionIcon } from "./reaction-icon";
import { profileHref, TaggedText, TextLink } from "./tagged-text";
import { joinRoute, VisitFeed, VisitReactionsContext } from "./visit-feed";

export type ReactionVisit = Pick<SharedVisit, "postId">;
export type ReactionSummary = FunctionReturnType<typeof api.visitReactions.getSummary>;

export function VisitReactions({ visit, openComments = false }: { visit: ReactionVisit; openComments?: boolean }) {
  if (use(VisitReactionsContext)) return <LiveReactions visit={visit} />;
  return <StandaloneReactions visit={visit} openComments={openComments} />;
}

function StandaloneReactions({ visit, openComments }: { visit: ReactionVisit; openComments: boolean }) {
  const session = useSocialSession();
  return (
    <VisitFeed
      key={`${session.key}:${visit.postId}`}
      session={session}
      initialCommentsFor={openComments ? visit.postId : undefined}
    >
      <LiveReactions visit={visit} />
    </VisitFeed>
  );
}

function LiveReactions({ visit }: { visit: ReactionVisit }) {
  const router = useRouter();
  const { session, open, likes } = use(VisitReactionsContext)!;
  const show = (kind: "comments" | "likes") => open({ kind, postId: visit.postId });
  const ready = canReadPublic(session.status);
  const summary = useSocialQuery(api.visitReactions.getSummary, ready ? { postId: visit.postId } : "skip", session.key);
  const likeTarget = likes.target(visit.postId);
  const like = () => {
    if (needsToJoin(session.status)) {
      router.push(joinRoute(session));
      return;
    }
    if (!summary.data || session.status !== "ready") return;
    likes.setLiked(visit.postId, !summary.data.liked);
  };
  return (
    <>
      <VisitReactionRow
        summary={summary.data && withPendingLike(summary.data, likeTarget)}
        busy={likeTarget !== undefined}
        disabled={!ready || !summary.data}
        onLike={like}
        onComments={() => show("comments")}
        onLikes={() => show("likes")}
      />
      {summary.error && (
        <MotionPressable
          accessibilityRole="button"
          accessibilityLabel="Retry reactions"
          onPress={summary.refresh}
          style={styles.retry}
        >
          <Text accessibilityRole="alert" style={styles.error}>
            Couldn’t load reactions. Tap to retry.
          </Text>
        </MotionPressable>
      )}
    </>
  );
}

export function VisitReactionRow({
  summary,
  busy = false,
  disabled = false,
  onLike,
  onComments,
  onLikes,
}: {
  summary?: ReactionSummary;
  busy?: boolean;
  disabled?: boolean;
  onLike: () => void;
  onComments: () => void;
  onLikes: () => void;
}) {
  const router = useRouter();
  const liked = summary?.liked ?? false;
  const count = summary?.likeCount ?? 0;
  const latest = summary?.latestComment;
  const viewAll = summary && summary.commentCount > 1 ? `View all ${summary.commentCount} comments` : undefined;
  return (
    <View>
      <View pointerEvents="box-none" style={styles.row}>
        <MotionPressable
          accessibilityRole="button"
          accessibilityLabel={liked ? "Unlike visit" : "Like visit"}
          accessibilityValue={{
            text: summary ? `${count} ${count === 1 ? "like" : "likes"}` : "Loading likes",
          }}
          accessibilityState={{
            selected: liked,
            busy,
            disabled: disabled || busy,
          }}
          disabled={disabled || busy}
          onPress={onLike}
          style={styles.heart}
        >
          <LikeHeart liked={summary?.liked} />
        </MotionPressable>
        {count > 0 ? (
          <MotionPressable
            accessibilityRole="button"
            accessibilityLabel="See who liked this visit"
            accessibilityValue={{ text: String(count) }}
            onPress={onLikes}
            style={styles.likes}
          >
            <Text style={[styles.count, liked && { color: Gallery.accent }]}>{count}</Text>
          </MotionPressable>
        ) : (
          <View style={styles.likes}>
            <Text style={styles.count}>{summary ? count : "–"}</Text>
          </View>
        )}
        <MotionPressable
          accessibilityRole="button"
          accessibilityLabel={
            summary
              ? `Open ${summary.commentCount} ${summary.commentCount === 1 ? "comment" : "comments"}`
              : "Open comments"
          }
          accessibilityState={{ disabled }}
          disabled={disabled}
          onPress={onComments}
          style={styles.reaction}
        >
          <ReactionIcon kind="comment" />
          <Text style={[styles.count, { fontWeight: "500" }]}>{summary?.commentCount ?? "–"}</Text>
        </MotionPressable>
      </View>
      {latest && (
        <MotionPressable
          accessibilityRole="button"
          accessibilityLabel={`${viewAll ? `${viewAll}. Latest from` : "Open comment from"} ${latest.author.name}: ${latest.body}`}
          accessibilityActions={[{ name: "profile", label: `View ${latest.author.name}’s profile` }]}
          onAccessibilityAction={() => router.push(profileHref(latest.author.profileId))}
          accessibilityState={{ disabled }}
          disabled={disabled}
          onPress={onComments}
          style={styles.latest}
        >
          <Text numberOfLines={2} style={styles.latestText}>
            <TextLink href={profileHref(latest.author.profileId)} style={styles.strong}>
              {latest.author.name}
            </TextLink>{" "}
            <TaggedText mentions={latest.mentions}>{latest.body}</TaggedText>
          </Text>
        </MotionPressable>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", marginLeft: -11 },
  heart: { width: 44, minHeight: 44, justifyContent: "center", alignItems: "center" },
  likes: { minWidth: 44, minHeight: 44, justifyContent: "center", paddingRight: 8 },
  reaction: { minHeight: 44, minWidth: 44, flexDirection: "row", alignItems: "center", gap: 7 },
  count: { fontSize: 15, lineHeight: 20, fontWeight: "500", color: Gallery.ink },
  strong: { fontWeight: "600" },
  latest: { minHeight: 44, paddingVertical: 3 },
  latestText: { fontSize: 14, lineHeight: 20, color: Gallery.ink },
  retry: { minHeight: 44, justifyContent: "center" },
  error: { fontSize: 13, lineHeight: 18, color: Gallery.destructive },
});
