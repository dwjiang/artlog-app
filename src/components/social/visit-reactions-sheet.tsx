import { BottomSheet, Group, Host, RNHostView } from "@expo/ui/swift-ui";
import {
  frame,
  interactiveDismissDisabled,
  presentationBackground,
  presentationDetents,
  presentationDragIndicator,
} from "@expo/ui/swift-ui/modifiers";
import { useAction, useConvexConnectionState, useMutation } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { setStringAsync } from "expo-clipboard";
import { randomUUID } from "expo-crypto";
import { useRouter, type Href } from "expo-router";
import {
  createContext,
  Fragment,
  use,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type ReactNode,
  type Ref,
} from "react";
import {
  ActionSheetIOS,
  Alert,
  Pressable,
  ScrollView,
  StyleSheet,
  TextInput,
  View,
  type ScrollViewProps,
  type ScrollViewInstance,
  type TextInputInstance,
} from "react-native";
import Animated, { Easing, Keyframe, ReduceMotion } from "react-native-reanimated";

import { GalleryButton } from "@/components/collection/gallery-button";
import { LoadingRing } from "@/components/loading-ring";
import { MotionPressable } from "@/components/motion-pressable";
import { CloseButton } from "@/components/sheet-controls";
import { ThemedText as Text } from "@/components/themed-text";
import { ToastLayer } from "@/components/toast";
import { VisitSymbol } from "@/components/visits/visit-ui";
import { Gallery, PinnedFooterBorder, Radius, Spacing } from "@/constants/theme";
import { reportError } from "@/lib/observability";
import { formatRelativeTime } from "@/lib/queue/relative-time";
import { pageStatus } from "@/lib/social/cursor-pages";
import { withPendingLike } from "@/lib/social/presentation";
import { reportHref } from "@/lib/social/report";
import { needsToJoin } from "@/lib/social/social-status";
import type { PublicProfile } from "@/lib/social/types";
import { useBlock } from "@/lib/social/use-block";
import { usePendingLikes } from "@/lib/social/use-pending-likes";
import { useCursorPages, useSocialQuery } from "@/lib/social/use-social-query";
import type { SocialSession } from "@/lib/social/use-social-session";
import { playErrorHaptic, playMediumHaptic, playSuccessHaptic } from "@/lib/ui/haptics";
import { showErrorToast, showToast } from "@/lib/ui/toast";
import { socialErrorMessage } from "@/shared/social/errors";
import { extractHashtags } from "@/shared/social/hashtags";
import { MAX_COMMENT_LENGTH } from "@/shared/social/visit-reactions";

import { api } from "../../../convex/_generated/api";
import { LikeHeart } from "./like-heart";
import { ProfileAvatar } from "./profile-avatar";
import { ProfileRow } from "./profile-row";
import { useRichTextInput } from "./rich-text-input";
import { PageFooter } from "./social-state";
import { profileHref, TaggedText, tagHref, TextLink } from "./tagged-text";
import type { ReactionSummary, ReactionVisit } from "./visit-reactions";

type CommentPage = FunctionReturnType<typeof api.visitReactions.listComments>;
type Comment = CommentPage["page"][number];
const commentsPage = (value: CommentPage) => value;
const commentId = (value: Comment) => value.commentId;
const likesPage = (value: FunctionReturnType<typeof api.visitReactions.listLikes>) => value;
const profileId = (value: PublicProfile) => value.profileId;
type CommentAction = { name: string; label: string; destructive?: boolean; run: () => void };
// The composer runs one write at a time: posting locks the draft, deleting dims the comment it removes.
type ComposerWrite = { kind: "idle" } | { kind: "posting" } | { kind: "deleting"; commentId: string };
type ComposerHandle = { reply: (author: PublicProfile) => void };
// The sheet's height below its heading. Only SheetList reads it, so the keyboard resizes the list without redrawing it.
const ListSpace = createContext<number | undefined>(undefined);
// A fade rather than motion, so it plays with Reduce Motion on too.
const REVEAL_HIGHLIGHT = new Keyframe({
  0: { opacity: 1 },
  50: { opacity: 1 },
  100: { opacity: 0, easing: Easing.out(Easing.quad) },
})
  .duration(1200)
  .reduceMotion(ReduceMotion.Never);

export function VisitReactionsSheet({
  kind,
  visit,
  summary,
  session,
  presented,
  onDismiss,
  onDismissed,
  onLeave,
  onJoin,
}: {
  kind: "comments" | "likes";
  visit: ReactionVisit;
  summary?: ReactionSummary;
  session: SocialSession;
  /** `false` animates the sheet out while it stays mounted; `onDismissed` fires once it has fully closed. */
  presented: boolean;
  onDismiss: () => void;
  onDismissed: () => void;
  /** Closes the sheet, then calls `open` once it has fully closed. */
  onLeave: (open: () => void) => void;
  onJoin: () => void;
}) {
  const title = kind === "comments" ? "Comments" : "Likes";
  const total = kind === "comments" ? summary?.commentCount : summary?.likeCount;
  // Hosted content lays out at its own height, and flex children there don't follow the sheet as it resizes, so the
  // list takes an explicit height: the sheet's measured height (which already excludes the keyboard) minus the heading.
  const [sheetHeight, setSheetHeight] = useState<number>();
  const [headingHeight, setHeadingHeight] = useState(0);
  const listSpace = sheetHeight === undefined ? undefined : sheetHeight - headingHeight;
  const background = Gallery.groupedBackground;
  // Closing drops the draft, so the sheet stays open while a comment posts and a failed post keeps its text. Convex
  // fails an in-flight post only once a new socket opens, so the lock lasts only while the socket is up (Convex
  // closes a silent one after 60 s).
  const [write, setWrite] = useState<ComposerWrite>({ kind: "idle" });
  const { isWebSocketConnected } = useConvexConnectionState();
  const locked = write.kind === "posting" && isWebSocketConnected;
  return (
    <Host style={{ position: "absolute" }} pointerEvents="none">
      <BottomSheet
        isPresented={presented}
        onIsPresentedChange={(value) => {
          if (!value) onDismiss();
        }}
        onDismiss={onDismissed}
      >
        <Group
          modifiers={[
            frame({ maxWidth: Infinity, alignment: "topLeading" }),
            presentationDragIndicator("visible"),
            presentationDetents([{ fraction: 0.78 }, "large"]),
            presentationBackground(kind === "comments" ? Gallery.surface : background),
            interactiveDismissDisabled(locked),
          ]}
        >
          <RNHostView onLayout={(event) => setSheetHeight(event.nativeEvent.layout.height)}>
            <View style={{ backgroundColor: background }}>
              <View style={styles.heading} onLayout={(event) => setHeadingHeight(event.nativeEvent.layout.height)}>
                {kind === "likes" && <View style={{ width: 44 }} />}
                <Text
                  accessibilityRole="header"
                  accessibilityLabel={total === undefined ? title : `${title} ${total}`}
                  variant={kind === "comments" ? "section" : undefined}
                  style={kind === "comments" ? styles.commentTitle : styles.title}
                >
                  {title}
                  {total !== undefined
                    && (kind === "comments" ? ` · ${total}` : <Text style={styles.total}> {total}</Text>)}
                </Text>
                <CloseButton label={`Close ${kind}`} disabled={locked} onPress={onDismiss} />
              </View>
              <ListSpace value={listSpace}>
                {kind === "comments" ? (
                  <Comments
                    visit={visit}
                    session={session}
                    locked={locked}
                    write={write}
                    onWrite={setWrite}
                    onJoin={onJoin}
                    onDismiss={onDismiss}
                    onLeave={onLeave}
                  />
                ) : (
                  <Likes postId={visit.postId} session={session} onDismiss={onDismiss} />
                )}
              </ListSpace>
              <ToastLayer offset={0} />
            </View>
          </RNHostView>
        </Group>
      </BottomSheet>
    </Host>
  );
}

function Likes({ postId, session, onDismiss }: { postId: string; session: SocialSession; onDismiss: () => void }) {
  const likes = useCursorPages(api.visitReactions.listLikes, { postId }, session.key, likesPage, profileId);
  return (
    <SheetList
      items={likes.items}
      itemKey={profileId}
      onEndReached={likes.loadMore}
      renderItem={(item, index) => (
        <View style={styles.person}>
          <ProfileRow profile={item} first={index === 0} last={index === likes.items.length - 1} onOpen={onDismiss} />
        </View>
      )}
      empty={pageStatus(likes) === "done" ? <Empty title="No likes yet." /> : null}
      footer={
        pageStatus(likes) !== "done" ? (
          <PageFooter {...likes} count={likes.items.length} noun="likes" skeleton="card" />
        ) : null
      }
    />
  );
}

function Comments({
  visit,
  session,
  locked,
  write,
  onWrite: setWrite,
  onJoin,
  onDismiss,
  onLeave,
}: {
  visit: ReactionVisit;
  session: SocialSession;
  locked: boolean;
  write: ComposerWrite;
  onWrite: (write: ComposerWrite) => void;
  onJoin: () => void;
  onDismiss: () => void;
  onLeave: (open: () => void) => void;
}) {
  const router = useRouter();
  const comments = useCursorPages(
    api.visitReactions.listComments,
    { postId: visit.postId },
    session.key,
    commentsPage,
    commentId,
  );
  const deleteComment = useMutation(api.visitReactions.deleteComment);
  const setCommentLike = useMutation(api.visitReactions.setCommentLike);
  const canWrite = session.status === "ready";
  const blocking = useBlock(session);
  const list = useRef<ScrollViewInstance>(null);
  const composer = useRef<ComposerHandle>(null);
  const posting = write.kind === "posting";
  const deleting = write.kind === "deleting" ? write.commentId : undefined;
  const reply = (item: Comment) => composer.current?.reply(item.author);
  const [{ now, monthDay }, setClock] = useState(readClock);
  useEffect(() => {
    const timer = setInterval(() => setClock(readClock()), 60_000);
    return () => clearInterval(timer);
  }, []);
  const [posted, setPosted] = useState<string>();
  const [error, setError] = useState<string>();
  const [menuFor, setMenuFor] = useState<string>();
  const likes = usePendingLikes((commentId: Comment["commentId"], liked) =>
    setCommentLike({ postId: visit.postId, commentId, liked }),
  );
  // A route sheet can’t present over this native sheet, so every way out of it closes the sheet first.
  const leaveTo = (href: Href) => {
    onDismiss();
    router.push(href);
  };
  const { canLoadMore, loadMore } = comments;
  const postedVisible = !!posted && comments.items.some((item) => item.commentId === posted);
  useEffect(() => {
    if (posted && !postedVisible && canLoadMore) loadMore();
  }, [posted, postedVisible, canLoadMore, loadMore]);
  // The live list usually delivers a new comment before its mutation returns, so the reveal waits for both.
  const [reveals, setReveals] = useState(0);
  const [revealed, setRevealed] = useState<string>();
  if (postedVisible) {
    setPosted(undefined);
    setRevealed(posted);
    setReveals((count) => count + 1);
  }
  useEffect(() => {
    if (reveals === 0) return;
    list.current?.scrollToEnd({ animated: true });
    playSuccessHaptic();
  }, [reveals]);
  const remove = (item: Comment) =>
    Alert.alert("Delete comment?", "This removes your comment from this visit.", [
      { text: "Cancel", style: "cancel" },
      {
        text: "Delete",
        style: "destructive",
        onPress: async () => {
          setWrite({ kind: "deleting", commentId: item.commentId });
          setError(undefined);
          try {
            await deleteComment({
              postId: visit.postId,
              commentId: item.commentId,
            });
          } catch (cause) {
            reportError(cause, "social.comment.delete");
            setError(socialErrorMessage(cause) ?? "Couldn’t delete your comment. Try again.");
          } finally {
            setWrite({ kind: "idle" });
          }
        },
      },
    ]);
  const toggleLike = (item: Comment) => {
    if (needsToJoin(session.status)) {
      onJoin();
      return;
    }
    if (session.status === "ready") likes.setLiked(item.commentId, !item.liked);
  };
  const copy = async (item: Comment) => {
    try {
      if (await setStringAsync(item.body)) showToast("Comment copied.");
      else showErrorToast("Couldn’t copy the comment.");
    } catch (cause) {
      reportError(cause, "social.comment.copy", { level: "warning" });
      showErrorToast("Couldn’t copy the comment.");
    }
  };
  const canReply = (item: Comment) => canWrite && session.profileId !== item.author.profileId;
  // Actions the composer can't take mid-write wait for it: Reply while a post locks the draft, Delete during any write.
  const actionsFor = (item: Comment): CommentAction[] => {
    const actions: CommentAction[] = [];
    if (canReply(item) && !posting) actions.push({ name: "reply", label: "Reply", run: () => reply(item) });
    actions.push({ name: "copy", label: "Copy Comment", run: () => void copy(item) });
    if (session.profileId === item.author.profileId) {
      if (write.kind === "idle") {
        actions.push({ name: "delete", label: "Delete Comment", destructive: true, run: () => remove(item) });
      }
      return actions;
    }
    if (!locked && session.status !== "loading") {
      actions.push({
        name: "report",
        label: "Report Comment",
        run: () => onLeave(() => router.push(reportHref("comment", item.commentId))),
      });
    }
    if (session.status === "ready") {
      actions.push({
        name: "block",
        label: `Block ${item.author.name}`,
        destructive: true,
        run: () => blocking.block(item.author),
      });
    }
    return actions;
  };
  const showActions = (item: Comment) => {
    const actions = actionsFor(item);
    playMediumHaptic();
    setMenuFor(item.commentId);
    ActionSheetIOS.showActionSheetWithOptions(
      {
        options: [...actions.map((action) => action.label), "Cancel"],
        cancelButtonIndex: actions.length,
        destructiveButtonIndex: actions.flatMap((action, index) => (action.destructive ? [index] : [])),
      },
      (index) => {
        setMenuFor(undefined);
        actions[index]?.run();
      },
    );
  };
  return (
    <SheetList
      ref={list}
      grouped
      items={comments.items}
      itemKey={commentId}
      onEndReached={comments.loadMore}
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode="interactive"
      renderItem={(item, index) => {
        const time =
          now - item.createdAt < 86_400_000 ? formatRelativeTime(item.createdAt, now) : monthDay.format(item.createdAt);
        const actions = actionsFor(item);
        const openAuthor = () => leaveTo(profileHref(item.author.profileId));
        // VoiceOver reads the comment as one element, so each link is also one of its actions.
        const spoken = locked
          ? actions
          : [
              ...actions,
              { name: "profile", label: `View ${item.author.name}’s profile`, run: openAuthor },
              ...extractHashtags(item.body).map((tag) => ({
                name: `tag:${tag}`,
                label: `Open #${tag}`,
                run: () => leaveTo(tagHref(tag)),
              })),
              ...item.mentions.map((mention) => ({
                name: `mention:${mention.username}`,
                label: `Open @${mention.username}`,
                run: () => leaveTo(profileHref(mention.profileId)),
              })),
            ];
        const target = likes.target(item.commentId);
        const { liked, likeCount } = withPendingLike(item, target);
        return (
          <View
            style={[
              styles.comment,
              index > 0 && styles.commentDivider,
              menuFor === item.commentId && { backgroundColor: Gallery.highlight },
              deleting === item.commentId && { opacity: 0.5 },
            ]}
          >
            {revealed === item.commentId && (
              <Animated.View
                key={reveals}
                pointerEvents="none"
                entering={REVEAL_HIGHLIGHT}
                style={[StyleSheet.absoluteFill, styles.revealed]}
              />
            )}
            <MotionPressable
              accessibilityLabel={`${item.author.name}${item.isAuthor ? ", author" : ""}, ${time}: ${item.body}`}
              accessibilityState={{ busy: deleting === item.commentId }}
              accessibilityActions={spoken.map(({ name, label }) => ({ name, label }))}
              onAccessibilityAction={({ nativeEvent }) =>
                spoken.find((action) => action.name === nativeEvent.actionName)?.run()
              }
              onLongPress={() => showActions(item)}
              style={[styles.commentContent, canReply(item) && { paddingBottom: 0 }]}
            >
              <MotionPressable accessible={false} disabled={locked} onPress={openAuthor}>
                <ProfileAvatar
                  name={item.author.name}
                  photoUrl={item.author.photoUrl}
                  avatar={item.author.avatar}
                  size={37}
                />
              </MotionPressable>
              <View style={{ flex: 1, gap: Spacing.two }}>
                <View style={styles.byline}>
                  <TextLink
                    disabled={locked}
                    href={profileHref(item.author.profileId)}
                    onOpen={onDismiss}
                    style={styles.name}
                  >
                    {item.author.name}
                  </TextLink>
                  {item.isAuthor && <Text style={styles.author}>Author</Text>}
                  <Text style={styles.meta}>{time}</Text>
                </View>
                <TaggedText disabled={locked} style={styles.body} mentions={item.mentions} onOpenLink={onDismiss}>
                  {item.body}
                </TaggedText>
                {canReply(item) && (
                  <Pressable
                    accessible={false}
                    disabled={posting}
                    hitSlop={{ left: 8, right: 16 }}
                    onPress={() => reply(item)}
                    style={styles.replyLink}
                  >
                    {({ pressed }) => <Text style={[styles.reply, pressed && { opacity: 0.5 }]}>Reply</Text>}
                  </Pressable>
                )}
              </View>
            </MotionPressable>
            <MotionPressable
              accessibilityRole="button"
              accessibilityLabel={`${liked ? "Unlike" : "Like"} ${item.author.name}’s comment`}
              accessibilityValue={{ text: `${likeCount} ${likeCount === 1 ? "like" : "likes"}` }}
              accessibilityState={{
                selected: liked,
                busy: target !== undefined,
                disabled: target !== undefined || session.status === "loading",
              }}
              disabled={target !== undefined || session.status === "loading"}
              onPress={() => toggleLike(item)}
              style={styles.commentLike}
            >
              <LikeHeart liked={liked} size={18} color={Gallery.ink} />
              {likeCount > 0 && <Text style={[styles.likeCount, liked && { color: Gallery.accent }]}>{likeCount}</Text>}
            </MotionPressable>
          </View>
        );
      }}
      empty={pageStatus(comments) === "done" ? <Empty title="No comments yet." /> : null}
      footer={
        pageStatus(comments) !== "done" ? (
          <PageFooter {...comments} count={comments.items.length} noun="comments" />
        ) : null
      }
      composer={
        <Composer
          ref={composer}
          visit={visit}
          session={session}
          write={write}
          onWrite={setWrite}
          error={error}
          onError={setError}
          onPosted={setPosted}
          onJoin={onJoin}
        />
      }
    />
  );
}

/** Holds the draft on its own, so a key press redraws the field and none of the comments above it. */
function Composer({
  ref,
  visit,
  session,
  write,
  onWrite: setWrite,
  error,
  onError: setError,
  onPosted,
  onJoin,
}: {
  ref: Ref<ComposerHandle>;
  visit: ReactionVisit;
  session: SocialSession;
  write: ComposerWrite;
  onWrite: (write: ComposerWrite) => void;
  error?: string;
  onError: (error?: string) => void;
  onPosted: (commentId: string) => void;
  onJoin: () => void;
}) {
  const viewer = useSocialQuery(api.profiles.mine, session.status === "ready" ? {} : "skip", session.key);
  const addComment = useAction(api.visitReactions.addComment);
  const canWrite = session.status === "ready";
  const [draft, setDraft] = useState("");
  const posting = write.kind === "posting";
  // The recipient is part of the posted text, including the space before the draft.
  const [replyTo, setReplyTo] = useState<PublicProfile>();
  const prefix = replyTo ? `@${replyTo.username} ` : "";
  const [scrolled, setScrolled] = useState(false);
  const tagging = useRichTextInput({
    text: prefix + draft,
    onChangeText: (text) => {
      if (text.startsWith(prefix)) {
        setDraft(text.slice(prefix.length));
      } else if (text === prefix.trimEnd() + draft) {
        // Backspacing over the separating space removes the whole handle.
        cancelReply(0);
      } else {
        // Selecting and replacing the prefix turns the result into an ordinary comment.
        setReplyTo(undefined);
        setDraft(text);
      }
    },
    maxLength: MAX_COMMENT_LENGTH,
    editable: !posting,
    place: { kind: "comment", postId: visit.postId },
  });
  const input = useRef<TextInputInstance>(null);
  const reply = (author: PublicProfile) => {
    if (posting) return;
    const { length } = `@${author.username} ${draft}`;
    if (length > MAX_COMMENT_LENGTH) {
      setError("Shorten your comment to add a reply.");
      return;
    }
    setError(undefined);
    setReplyTo(author);
    tagging.placeCaret(length);
    input.current?.focus();
  };
  function cancelReply(caret = draft.length) {
    if (posting) return;
    setReplyTo(undefined);
    tagging.placeCaret(caret);
    setError(undefined);
  }
  useImperativeHandle(ref, () => ({ reply }));
  const request = useRef<{ body: string; id: string } | null>(null);
  const send = async () => {
    if (!draft.trim() || write.kind !== "idle" || session.status !== "ready") return;
    const body = (prefix + draft).trim();
    setWrite({ kind: "posting" });
    setError(undefined);
    if (request.current?.body !== body) {
      request.current = { body, id: randomUUID() };
    }
    try {
      const id = await addComment({
        postId: visit.postId,
        body,
        requestId: request.current.id,
      });
      setDraft("");
      setReplyTo(undefined);
      request.current = null;
      onPosted(id);
    } catch (cause) {
      playErrorHaptic();
      setError(socialErrorMessage(cause) ?? "Couldn’t post your comment. Your text is still here.");
    } finally {
      setWrite({ kind: "idle" });
    }
  };
  return (
    <>
      {error && (
        <Text accessibilityRole="alert" style={styles.error}>
          {error}
        </Text>
      )}
      {canWrite ? (
        <>
          {tagging.suggestions}
          <View style={styles.inputRow}>
            <ProfileAvatar
              name={viewer.data?.name ?? "You"}
              photoUrl={viewer.data?.photoUrl}
              avatar={viewer.data?.avatar}
              size={32}
            />
            <View style={styles.inputWrap}>
              <View style={styles.commentField}>
                <TextInput
                  ref={input}
                  accessibilityLabel="Add a comment"
                  accessibilityHint={replyTo ? `Reply to ${replyTo.name}` : undefined}
                  placeholder={replyTo ? undefined : "Add a comment…"}
                  placeholderTextColor={Gallery.muted}
                  {...tagging.inputProps}
                  multiline
                  style={styles.input}
                  onScroll={({ nativeEvent }) => setScrolled(nativeEvent.contentOffset.y > 1)}
                />
                {replyTo && (
                  // Attributed input text wraps and scrolls natively but doesn't receive presses on its spans.
                  <View pointerEvents={scrolled ? "none" : "box-none"} style={styles.replyOverlay}>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel="Cancel reply"
                      accessibilityValue={{ text: replyTo.name }}
                      accessibilityState={{ disabled: posting }}
                      disabled={posting}
                      onPress={() => cancelReply()}
                      style={styles.replyTarget}
                    >
                      <Text numberOfLines={1} style={[styles.inputText, { color: "transparent" }]}>
                        {prefix}
                      </Text>
                    </Pressable>
                    {!draft && (
                      <Text pointerEvents="none" numberOfLines={1} style={[styles.inputText, styles.replyPlaceholder]}>
                        Reply…
                      </Text>
                    )}
                  </View>
                )}
              </View>
              <MotionPressable
                accessibilityRole="button"
                accessibilityLabel={posting ? "Posting comment" : "Post comment"}
                accessibilityState={{
                  disabled: !draft.trim() || write.kind !== "idle",
                  busy: posting,
                }}
                disabled={!draft.trim() || write.kind !== "idle"}
                onPress={() => void send()}
                style={styles.sendTarget}
              >
                <View
                  style={[
                    styles.send,
                    (!draft.trim() || posting) && {
                      backgroundColor: Gallery.fill,
                    },
                  ]}
                >
                  {posting ? (
                    <LoadingRing accessibilityLabel="Posting comment" size={18} />
                  ) : (
                    <VisitSymbol name="arrow.up" size={18} color={draft.trim() ? Gallery.surface : Gallery.muted} />
                  )}
                </View>
              </MotionPressable>
            </View>
          </View>
        </>
      ) : (
        <View style={styles.join}>
          <Text style={[styles.body, { flex: 1 }]}>
            {session.status === "profile-required" ? "Create a profile to comment." : "Sign in to comment."}
          </Text>
          <GalleryButton
            label={session.status === "profile-required" ? "Create profile" : "Sign in"}
            onPress={onJoin}
          />
        </View>
      )}
    </>
  );
}

// A FlatList never scrolls inside the hosted sheet, so each list keeps its loaded pages in a ScrollView and asks for
// the next page when the reader nears the end, or when the pages so far don't fill the list.
function SheetList<T>({
  grouped = false,
  items,
  itemKey,
  renderItem,
  empty,
  footer,
  composer,
  onEndReached,
  ref,
  ...scroll
}: {
  grouped?: boolean;
  items: T[];
  itemKey: (item: T) => string;
  renderItem: (item: T, index: number) => ReactNode;
  empty: ReactNode;
  footer: ReactNode;
  /** Sits under the list and takes its height from it. */
  composer?: ReactNode;
  onEndReached: () => void;
  ref?: Ref<ScrollViewInstance>;
} & Pick<ScrollViewProps, "keyboardShouldPersistTaps" | "keyboardDismissMode">) {
  const space = use(ListSpace);
  const [composerHeight, setComposerHeight] = useState(0);
  const height = space === undefined ? undefined : space - composerHeight;
  const nearEnd = (visible: number, offset: number, content: number) => offset + visible * 1.4 >= content;
  return (
    <>
      <ScrollView
        {...scroll}
        ref={ref}
        style={height !== undefined && { height: Math.max(0, height) }}
        scrollEventThrottle={100}
        onScroll={({ nativeEvent }) => {
          if (
            nearEnd(nativeEvent.layoutMeasurement.height, nativeEvent.contentOffset.y, nativeEvent.contentSize.height)
          ) {
            onEndReached();
          }
        }}
        onContentSizeChange={(_width, content) => {
          if (height !== undefined && nearEnd(height, 0, content)) onEndReached();
        }}
      >
        {items.length === 0 ? (
          empty
        ) : (
          <View style={grouped && styles.thread}>
            {items.map((item, index) => (
              <Fragment key={itemKey(item)}>{renderItem(item, index)}</Fragment>
            ))}
          </View>
        )}
        {footer}
      </ScrollView>
      {composer && (
        <View style={styles.composer} onLayout={(event) => setComposerHeight(event.nativeEvent.layout.height)}>
          {composer}
        </View>
      )}
    </>
  );
}

/** The time and the phone's date format, read together each minute so the dates follow a change of time zone. */
function readClock() {
  return { now: Date.now(), monthDay: new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" }) };
}

function Empty({ title }: { title: string }) {
  return (
    <View style={styles.empty}>
      <Text style={styles.name}>{title}</Text>
    </View>
  );
}

const commentLineHeight = 22;
const styles = StyleSheet.create({
  heading: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 12,
    paddingTop: Spacing.three,
    minHeight: 64,
  },
  title: {
    flex: 1,
    textAlign: "center",
    fontSize: 17,
    lineHeight: 24,
    fontWeight: "600",
  },
  total: { color: Gallery.muted, fontWeight: "400", fontSize: 13 },
  commentTitle: { flex: 1, marginLeft: Spacing.one },
  thread: {
    backgroundColor: Gallery.surface,
    borderRadius: Radius.panel,
    marginHorizontal: Spacing.three,
    marginVertical: Spacing.compact,
    paddingHorizontal: 18,
    paddingVertical: 4,
    overflow: "hidden",
  },
  commentDivider: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: Gallery.separator },
  // These lists ignore contentContainerStyle inside the native sheet's RN host, so each row carries the inset.
  person: { marginHorizontal: 20 },
  comment: { flexDirection: "row", alignItems: "flex-end" },
  revealed: { backgroundColor: Gallery.highlight },
  commentContent: { flex: 1, flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: Spacing.compact },
  byline: {
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "wrap",
    columnGap: 6,
    rowGap: 2,
  },
  name: { fontSize: 16, lineHeight: 22, fontWeight: "600", color: Gallery.ink },
  author: {
    fontSize: 12,
    lineHeight: 18,
    fontWeight: "600",
    color: Gallery.accent,
    backgroundColor: Gallery.highlight,
    borderRadius: Radius.full,
    overflow: "hidden",
    paddingHorizontal: 9,
    paddingVertical: 3,
  },
  meta: { fontSize: 14, lineHeight: 19, color: Gallery.muted },
  replyLink: {
    alignSelf: "flex-start",
    minWidth: 44,
    minHeight: 44,
    justifyContent: "center",
    marginTop: -Spacing.two,
  },
  reply: { fontSize: 14, lineHeight: 20, fontWeight: "500", color: Gallery.accent },
  body: { fontSize: 16, lineHeight: 22, color: Gallery.ink },
  commentLike: { width: 44, minHeight: 44, alignItems: "center", justifyContent: "center", gap: 1, marginRight: -12 },
  likeCount: { fontSize: 11, lineHeight: 13, color: Gallery.muted },
  empty: {
    flex: 1,
    minHeight: 180,
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
  },
  composer: {
    backgroundColor: Gallery.surface,
    paddingHorizontal: Spacing.content,
    gap: 8,
    ...PinnedFooterBorder,
  },
  inputRow: { flexDirection: "row", alignItems: "center", gap: 9 },
  inputWrap: { flex: 1, flexDirection: "row", alignItems: "center", gap: Spacing.one },
  // Grow the handle's target above the first line so tapping the second line still places the caret.
  commentField: { flex: 1, paddingVertical: commentLineHeight / 2 },
  replyOverlay: { position: "absolute", left: 0, right: 0, top: 0, flexDirection: "row", alignItems: "flex-start" },
  replyTarget: { minWidth: 44, minHeight: 44, maxWidth: "100%", paddingTop: commentLineHeight },
  replyPlaceholder: { marginTop: commentLineHeight, color: Gallery.muted, flexShrink: 1 },
  inputText: { fontSize: 16, lineHeight: commentLineHeight },
  input: {
    minHeight: 44,
    maxHeight: 120,
    fontSize: 16,
    lineHeight: commentLineHeight,
    paddingVertical: commentLineHeight / 2,
    color: Gallery.ink,
  },
  sendTarget: {
    minHeight: 44,
    minWidth: 44,
    alignItems: "center",
    justifyContent: "center",
  },
  send: {
    width: 34,
    height: 34,
    borderRadius: 17,
    backgroundColor: Gallery.accent,
    alignItems: "center",
    justifyContent: "center",
  },
  join: { flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: Spacing.two },
  error: { fontSize: 13, lineHeight: 19, color: Gallery.destructive, paddingTop: Spacing.two },
});
