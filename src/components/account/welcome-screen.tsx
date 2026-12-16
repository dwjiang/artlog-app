import { Image } from "expo-image";
import { useRouter } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { type ReactNode, type Ref, type RefObject, useEffect, useRef, useState } from "react";
import {
  KeyboardAvoidingView,
  ScrollView,
  StyleSheet,
  TextInput,
  View,
  useWindowDimensions,
  type ViewInstance,
} from "react-native";
import Animated, {
  Extrapolation,
  interpolate,
  useAnimatedScrollHandler,
  useAnimatedStyle,
  useSharedValue,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { GalleryButton } from "@/components/collection/gallery-button";
import { GalleryIconButton } from "@/components/collection/gallery-icon-button";
import { MotionPressable } from "@/components/motion-pressable";
import { askCopy } from "@/components/permissions/permission-ask";
import { ProfileAvatar } from "@/components/social/profile-avatar";
import { ProfilePicturePicker } from "@/components/social/profile-picture-picker";
import { ThemedText as Text } from "@/components/themed-text";
import { Gallery, Radius, Spacing } from "@/constants/theme";
import { setSetting } from "@/db/repos/settings";
import { useReducedMotion } from "@/hooks/use-reduced-motion";
import { WELCOME_SEEN_SETTING } from "@/lib/account/introduction";
import { setLocalProfileName, setLocalProfilePicture, useLocalProfile } from "@/lib/account/local-profile";
import { useLocalOwner } from "@/lib/account/owner-store";
import { profileSetupRoute, takeProfileSetupOffer } from "@/lib/account/profile-setup-offer";
import { answerSafetyChecks } from "@/lib/account/safety-checks-answer";
import { useAccount } from "@/lib/account/use-account";
import { reportError } from "@/lib/observability";
import { shownPicture, useProfilePictureDraft } from "@/lib/social/profile-picture";
import { useHorizontalSafeAreaPadding } from "@/lib/ui/safe-area";
import { LIMITS } from "@/shared/journal/limits";
import { AVATARS } from "@/shared/social/avatars";

import { LegalNotice } from "./legal-notice";
import { SignInActions } from "./sign-in-actions";
import { useWelcomeAccess, type AccessKey } from "./welcome-access";
import { Confetti, CONFETTI_MS } from "./welcome-confetti";
import { WelcomeGallery } from "./welcome-gallery";
import { canvasFrame, LANDED_AT, NameArt, PictureFlight, type ShownPicture } from "./welcome-name-art";
import {
  CAST_CLIP,
  CheckBadge,
  castFrame,
  Enter,
  ROOMS,
  RoomArt,
  RoomHeadline,
  RoomReasons,
  STICKERS,
  type Pastel,
  type RoomKey,
  type Stage,
} from "./welcome-room";

const HEADER_HEIGHT = Spacing.two + 44;
/** The inset between the floating sheet and the screen's edges. */
const SHEET_GUTTER = Spacing.two;
const PILL = Radius.full;

/** The word each step's headline sets on its pastel block. */
const KEY_WORDS = { camera: "Scan", photos: "photo.", location: "museum.", safetyChecks: "safe." } as const;
/** The crayon sticker leading each step's first reason; the second, where access stops, always shows a raised hand. */
const USE_STICKERS = {
  camera: STICKERS.camera,
  photos: STICKERS.photo,
  location: STICKERS.museum,
  safetyChecks: STICKERS.speechBubble,
};

export function WelcomeScreen() {
  const router = useRouter();
  const { top } = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const headerPadding = useHorizontalSafeAreaPadding(styles.headerRow);
  const reduced = useReducedMotion();
  const pager = useRef<Animated.ScrollView>(null);
  const scrollX = useSharedValue(0);
  const [index, setIndex] = useState(0);
  // Each page's picture enters once, the first time the page arrives.
  const [reached, setReached] = useState(0);
  const localProfile = useLocalProfile();
  const [draft, setDraft] = useState<string>();
  const name = draft ?? localProfile.name ?? "";
  const { picture, choose, commit } = useProfilePictureDraft();
  const shown = shownPicture(localProfile, picture);
  const [picking, setPicking] = useState(false);
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const [celebrating, setCelebrating] = useState(false);
  const profileLocked = saving || celebrating;
  const [error, setError] = useState<string>();
  const [answeringSafety, setAnsweringSafety] = useState<boolean>();
  const [safetyError, setSafetyError] = useState<string>();
  const access = useWelcomeAccess();
  const account = useAccount();
  // An account brings its own profile, so it skips the sign-in and name pages. Fixed when the welcome opens, so
  // signing in on the way through cannot reshuffle the pages under the visitor.
  const owner = useLocalOwner();
  const [guest] = useState(!owner.startsWith("account:"));
  const safetyPage = access.steps.length + 1;
  const signInPage = safetyPage + 1;
  const count = access.steps.length + (guest ? 4 : 2);
  const namePage = count - 1;
  const steps = count - 1;
  const finishing = useRef(false);
  const closing = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(closing.current), []);
  const onScroll = useAnimatedScrollHandler({
    onScroll: (event) => {
      scrollX.set(event.contentOffset.x);
    },
  });
  const controls = useAnimatedStyle(() => ({
    opacity: interpolate(scrollX.get(), [0, width], [0, 1], Extrapolation.CLAMP),
  }));
  const progress = useAnimatedStyle(() => ({
    width: `${interpolate(scrollX.get() / width, [0, steps], [0, 100], Extrapolation.CLAMP)}%`,
  }));
  // Pages change only through their buttons, so a swipe can never pass a permission without an answer.
  const goTo = (page: number) => {
    pager.current?.scrollTo({ x: page * width, animated: !reduced });
    setIndex(page);
    setReached((furthest) => Math.max(furthest, page));
  };
  const close = async () => {
    try {
      await setSetting(WELCOME_SEEN_SETTING, "true");
    } catch (cause) {
      reportError(cause, "account.welcome.save");
    }
    router.back();
  };
  const advance = () => (index >= count - 1 ? void close() : goTo(index + 1));
  const ask = async (key: AccessKey) => {
    const step = access.steps.find((candidate) => candidate.key === key);
    if (step) await access.answer(step);
    advance();
  };
  const answerSafety = async (enabled: boolean) => {
    if (savingRef.current) return;
    savingRef.current = true;
    setAnsweringSafety(enabled);
    setSafetyError(undefined);
    try {
      await answerSafetyChecks(enabled, !guest);
      advance();
    } catch (cause) {
      reportError(cause, "account.welcome.safety_checks");
      setSafetyError("Your choice couldn’t be saved. Please try again.");
    } finally {
      savingRef.current = false;
      setAnsweringSafety(undefined);
    }
  };
  useEffect(() => {
    // Signed in on the sign-in page: a new account continues into profile setup, an existing one is done.
    if (!guest || !account.account?.linked || account.busy || finishing.current) return;
    finishing.current = true;
    const { hasProfile } = account.account;
    void setSetting(WELCOME_SEEN_SETTING, "true")
      .catch((cause: unknown) => reportError(cause, "account.welcome.save"))
      .then(() => {
        const offer = hasProfile === false ? takeProfileSetupOffer() : undefined;
        if (offer) router.replace(profileSetupRoute(offer));
        else router.back();
      });
  }, [account.account, account.busy, guest, router]);

  const finish = async () => {
    if (localProfile.loading || savingRef.current || celebrating) return;
    savingRef.current = true;
    setSaving(true);
    setError(undefined);
    let saved = "name";
    try {
      await setLocalProfileName(name);
      saved = "picture";
      await setLocalProfilePicture(picture);
      commit();
      await setSetting(WELCOME_SEEN_SETTING, "true");
      if (reduced) {
        router.back();
      } else {
        // The finish earns one burst of confetti before the welcome closes.
        setCelebrating(true);
        closing.current = setTimeout(() => router.back(), CONFETTI_MS);
      }
    } catch (cause) {
      reportError(cause, "account.welcome.save");
      setError(`Your ${saved} couldn’t be saved. Please try again.`);
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };
  const rollPicture = () => {
    const others = shown.photoUrl ? AVATARS : AVATARS.filter(({ id }) => id !== shown.avatar);
    choose({ kind: "avatar", avatar: others[Math.floor(Math.random() * others.length)].id });
  };

  const stepPage = (
    key: RoomKey,
    page: number,
    art: (stage: Stage) => ReactNode,
    body: ReactNode,
    actions: ReactNode,
  ) => (
    <WelcomePage
      key={key}
      tone={ROOMS[key].tone}
      active={index === page}
      shown={reached >= page}
      width={width}
      art={art}
      actions={actions}
    >
      {body}
    </WelcomePage>
  );

  return (
    <KeyboardAvoidingView behavior="padding" style={styles.root}>
      <StatusBar style="dark" />
      <Animated.ScrollView
        ref={pager}
        horizontal
        pagingEnabled
        scrollEnabled={false}
        keyboardShouldPersistTaps="handled"
        showsHorizontalScrollIndicator={false}
        scrollEventThrottle={16}
        onScroll={onScroll}
        // Pages are the window's width, so a fold or rotation would leave the pager between two of them.
        onContentSizeChange={() => pager.current?.scrollTo({ x: index * width, animated: false })}
        style={styles.root}
      >
        <WelcomePage
          tone={Gallery.pastels.stone}
          active={index === 0}
          shown
          width={width}
          art={() => <WelcomeGallery active={index === 0} />}
          actions={
            <>
              <GalleryButton label="Get started" fullWidth variant="filled" cornerRadius={PILL} onPress={advance} />
              <LegalNotice />
            </>
          }
        />
        {access.steps.map(({ key }, position) =>
          stepPage(
            key,
            position + 1,
            (stage) => (
              <RoomArt room={ROOMS[key]} stage={stage}>
                {key === "photos" && (
                  <CheckBadge at={{ x: 0.448, y: 0.442 }} size={34 * (castFrame(ROOMS.photos, stage).width / 288)} />
                )}
              </RoomArt>
            ),
            <StepCopy kind={key} />,
            // App Review (5.1.1(iv)) rejects pre-prompts that say "Allow" or offer a way past the iPhone prompt.
            <GalleryButton
              label="Continue"
              fullWidth
              variant="filled"
              cornerRadius={PILL}
              busy={access.asking === key}
              busyLabel="Asking…"
              onPress={() => void ask(key)}
            />,
          ),
        )}
        {stepPage(
          "safetyChecks",
          safetyPage,
          (stage) => (
            <RoomArt room={ROOMS.safetyChecks} stage={stage} />
          ),
          <>
            <StepCopy kind="safetyChecks" />
            {safetyError && (
              <Text accessibilityRole="alert" style={{ color: Gallery.destructive }}>
                {safetyError}
              </Text>
            )}
          </>,
          // No iPhone prompt follows this page, so it holds the choice itself.
          <>
            <GalleryButton
              label="Allow"
              fullWidth
              variant="filled"
              cornerRadius={PILL}
              disabled={answeringSafety !== undefined}
              busy={answeringSafety === true}
              busyLabel="Saving…"
              onPress={() => void answerSafety(true)}
            />
            <GalleryButton
              label="Don’t Allow"
              fullWidth
              variant="filled"
              tone="neutral"
              cornerRadius={PILL}
              disabled={answeringSafety !== undefined}
              busy={answeringSafety === false}
              busyLabel="Saving…"
              onPress={() => void answerSafety(false)}
            />
          </>,
        )}
        {guest
          && stepPage(
            "signIn",
            signInPage,
            (stage) => <RoomArt room={ROOMS.signIn} stage={stage} />,
            <View style={styles.ask}>
              <RoomHeadline text="Save your collection." word="collection." color={ROOMS.signIn.tone.deep} center />
              <RoomReasons
                tint={ROOMS.signIn.tone.ground}
                reasons={[
                  { sticker: STICKERS.heart, text: "Lets you share your wall and visits with friends." },
                  {
                    sticker: STICKERS.phone,
                    text: "Brings your collection and visits to a new iPhone when you sign in.",
                  },
                ]}
              />
            </View>,
            <>
              <SignInActions state={account} cornerRadius={PILL} />
              <GalleryButton
                label="Not Now"
                fullWidth
                variant="filled"
                tone="neutral"
                cornerRadius={PILL}
                disabled={account.busy}
                onPress={advance}
              />
            </>,
          )}
        {guest && (
          <NamePage
            active={index === namePage}
            shown={reached >= namePage}
            width={width}
            picture={shown}
            actions={
              <GalleryButton
                label="Continue"
                fullWidth
                variant="filled"
                cornerRadius={PILL}
                disabled={localProfile.loading || celebrating}
                busy={saving}
                busyLabel="Saving…"
                onPress={() => void finish()}
              />
            }
            renderRow={(avatarRef) => (
              <>
                <View style={styles.nameRow}>
                  <View ref={avatarRef}>
                    {/* The text button below is the accessible way to change the picture. */}
                    <MotionPressable
                      accessibilityElementsHidden
                      importantForAccessibility="no-hide-descendants"
                      disabled={profileLocked}
                      onPress={() => setPicking(true)}
                    >
                      <ProfileAvatar
                        name={name.trim() || undefined}
                        photoUrl={shown.photoUrl}
                        avatar={shown.avatar}
                        size={72}
                      />
                    </MotionPressable>
                    {!reduced && reached >= namePage && <AvatarCover />}
                    <Enter motion="pop" delay={reduced ? 0 : LANDED_AT} style={styles.diceBadge}>
                      <MotionPressable
                        accessibilityRole="button"
                        accessibilityLabel="Random painting"
                        accessibilityHint="Picks another painting for your profile picture."
                        hitSlop={8}
                        disabled={profileLocked}
                        onPress={rollPicture}
                        style={styles.diceButton}
                      >
                        <Image
                          source="sf:dice.fill"
                          tintColor={Gallery.surface}
                          accessible={false}
                          style={styles.diceIcon}
                        />
                      </MotionPressable>
                    </Enter>
                  </View>
                  <TextInput
                    accessibilityLabel="Name"
                    value={name}
                    onChangeText={setDraft}
                    placeholder="Name or nickname"
                    placeholderTextColor={Gallery.muted}
                    selectionColor={Gallery.accent}
                    keyboardAppearance="light"
                    maxLength={LIMITS.name}
                    textContentType="nickname"
                    autoCapitalize="words"
                    returnKeyType="done"
                    editable={!profileLocked && !localProfile.loading}
                    onSubmitEditing={() => void finish()}
                    style={styles.nameInput}
                  />
                </View>
                <View style={styles.photoAction}>
                  <GalleryButton
                    label="Change picture"
                    fullWidth={false}
                    contentAlignment="leading"
                    disabled={profileLocked}
                    onPress={() => setPicking(true)}
                  />
                </View>
                <ProfilePicturePicker
                  visible={picking}
                  name={name.trim() || undefined}
                  shown={shown}
                  onCancel={() => setPicking(false)}
                  onSave={(next) => {
                    choose(next);
                    setPicking(false);
                  }}
                />
                {error && (
                  <Text accessibilityRole="alert" style={{ color: Gallery.destructive }}>
                    {error}
                  </Text>
                )}
              </>
            )}
          />
        )}
      </Animated.ScrollView>
      {/* The welcome is not a step, so the controls arrive with the first permission page. */}
      <View pointerEvents="box-none" style={[styles.header, { paddingTop: top }]}>
        <Animated.View
          pointerEvents={index === 0 ? "none" : "box-none"}
          accessibilityElementsHidden={index === 0}
          importantForAccessibility={index === 0 ? "no-hide-descendants" : "auto"}
          style={[styles.headerRow, headerPadding, controls]}
        >
          <View style={styles.back}>
            <GalleryIconButton
              label="Back"
              icon="chevron.left"
              tone="ink"
              size={17}
              disabled={profileLocked || answeringSafety !== undefined}
              onPress={() => goTo(Math.max(index - 1, 0))}
            />
          </View>
          <View accessible accessibilityLabel={`Step ${index} of ${steps}`} style={styles.track}>
            <Animated.View style={[styles.fill, progress]} />
          </View>
        </Animated.View>
      </View>
      {celebrating && <Confetti height={height} />}
    </KeyboardAvoidingView>
  );
}

/** A permission step's headline and reasons, on the page's own pastel. */
function StepCopy({ kind }: { kind: AccessKey | "safetyChecks" }) {
  const { name, headline, use, limit } = askCopy(kind);
  const { tone } = ROOMS[kind];
  return (
    <View style={styles.ask}>
      <RoomHeadline
        text={headline}
        word={KEY_WORDS[kind]}
        color={tone.deep}
        accessibilityLabel={`${name} permission. ${headline}`}
        center
      />
      <RoomReasons
        tint={tone.ground}
        reasons={[
          { sticker: USE_STICKERS[kind], text: use.text },
          { sticker: STICKERS.hand, text: limit },
        ]}
      />
    </View>
  );
}

/**
 * The Name step. Artemisia paints the visitor's picture; once her stroke is done, a copy of it flies off the canvas
 * into the round avatar beside the name field.
 */
function NamePage({
  active,
  shown,
  width,
  picture,
  actions,
  renderRow,
}: {
  active: boolean;
  shown: boolean;
  width: number;
  picture: ShownPicture;
  actions: ReactNode;
  renderRow: (avatarRef: RefObject<ViewInstance | null>) => ReactNode;
}) {
  const reduced = useReducedMotion();
  const { fontScale } = useWindowDimensions();
  const sheet = useRef<ViewInstance>(null);
  const avatar = useRef<ViewInstance>(null);
  const [to, setTo] = useState<{ left: number; top: number; width: number; height: number }>();
  const [flying, setFlying] = useState(true);
  useEffect(() => {
    if (!shown || reduced || !flying) return;
    // Keep both ends of the flight relative to the sheet as it scrolls or moves above the keyboard.
    const frame = requestAnimationFrame(() => {
      if (sheet.current) {
        avatar.current?.measureLayout(sheet.current, (left, top, w, h) => setTo({ left, top, width: w, height: h }));
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [shown, reduced, flying, width, fontScale]);
  return (
    <WelcomePage
      sheetRef={sheet}
      tone={ROOMS.name.tone}
      active={active}
      shown={shown}
      width={width}
      art={(stage) => <NameArt stage={stage} picture={picture} />}
      overlay={(stage, sheetLeft) =>
        !reduced
        && flying
        && to && (
          <PictureFlight
            picture={picture}
            from={canvasFrame(stage, sheetLeft)}
            to={to}
            onLanded={() => setFlying(false)}
          />
        )
      }
      actions={actions}
    >
      <RoomHeadline text="Your name." word="name." color={ROOMS.name.tone.deep} />
      {renderRow(avatar)}
    </WelcomePage>
  );
}

/** Keeps the avatar empty until the flying copy lands in it. */
function AvatarCover() {
  return (
    <Animated.View
      pointerEvents="none"
      style={[
        styles.avatarCover,
        {
          animationName: { from: { opacity: 1 }, to: { opacity: 1 } },
          animationDuration: LANDED_AT,
          animationFillMode: "none",
        },
      ]}
    />
  );
}

/**
 * One page: its picture fills the room above a white sheet floating inside the screen's edges, which holds the copy
 * and the page's own buttons. The picture is drawn once the page first arrives, from the room it has.
 */
function WelcomePage({
  sheetRef,
  tone,
  active,
  shown,
  width,
  art,
  overlay,
  actions,
  children,
}: {
  sheetRef?: Ref<ViewInstance>;
  tone: Pastel;
  active: boolean;
  shown: boolean;
  width: number;
  art: (stage: Stage) => ReactNode;
  overlay?: (stage: Stage, sheetLeft: number) => ReactNode;
  actions: ReactNode;
  children?: ReactNode;
}) {
  const { top, bottom, left, right } = useSafeAreaInsets();
  const sheetLeft = SHEET_GUTTER + left;
  const { height } = useWindowDimensions();
  const [artHeight, setArtHeight] = useState(0);
  // The tallest the picture has been at this window size. The keyboard shrinks the room, and the picture then rides
  // up with the sheet at its full size instead of shrinking under the visitor's typing.
  const windowKey = `${width}x${height}`;
  const [tallest, setTallest] = useState({ windowKey, height: 0 });
  const span = tallest.windowKey === windowKey ? Math.max(tallest.height, artHeight) : artHeight;
  const header = top + HEADER_HEIGHT;
  // The picture gives up height in landscape so the copy and buttons stay in view.
  const minArt = Math.max(Math.min(300, height / 2), header + 100) + CAST_CLIP;
  const stage: Stage = { width, sheet: artHeight - CAST_CLIP, header: header - (span - artHeight) };
  return (
    <View
      style={{ width, backgroundColor: tone.ground }}
      accessibilityElementsHidden={!active}
      importantForAccessibility={active ? "auto" : "no-hide-descendants"}
    >
      <ScrollView
        contentInsetAdjustmentBehavior="never"
        alwaysBounceVertical={false}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={styles.page}
      >
        <View
          onLayout={({ nativeEvent }) => {
            const measured = nativeEvent.layout.height;
            setArtHeight(measured);
            setTallest((current) =>
              current.windowKey === windowKey && current.height >= measured ? current : { windowKey, height: measured },
            );
          }}
          style={[styles.art, { minHeight: minArt }]}
        >
          {/* Drawn from the first render; sizes settle once the room has been measured. */}
          {shown && art(stage)}
        </View>
        <View
          ref={sheetRef}
          style={[
            styles.sheet,
            {
              marginLeft: sheetLeft,
              marginRight: SHEET_GUTTER + right,
              marginBottom: SHEET_GUTTER,
              paddingBottom: Math.max(Spacing.four, bottom - Spacing.one),
              borderRadius: bottom > 0 ? 44 : Spacing.four,
            },
          ]}
        >
          {/* Remounted when the page first arrives, so the copy's entrances play then and not when the welcome opens. */}
          {children && (
            <View key={shown ? "shown" : "waiting"} style={styles.copy}>
              {children}
            </View>
          )}
          <View style={[styles.actions, !children && styles.actionsOnly]}>{actions}</View>
          {shown && artHeight > 0 && overlay?.(stage, sheetLeft)}
        </View>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: Gallery.pastels.stone.ground },
  header: { position: "absolute", top: 0, left: 0, right: 0 },
  headerRow: {
    height: HEADER_HEIGHT,
    flexDirection: "row",
    alignItems: "center",
    gap: 14,
    paddingTop: Spacing.two,
    paddingLeft: Spacing.compact,
    paddingRight: Spacing.four,
  },
  back: {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "rgba(255, 255, 255, 0.86)",
    boxShadow: "inset 0 0 0 0.5px rgba(0, 0, 0, 0.08), 0 4px 14px rgba(0, 0, 0, 0.08)",
  },
  track: { flex: 1, height: 6, borderRadius: 3, overflow: "hidden", backgroundColor: "rgba(27, 37, 49, 0.1)" },
  fill: { position: "absolute", left: 0, top: 0, bottom: 0, borderRadius: 3, backgroundColor: Gallery.accent },
  page: { flexGrow: 1 },
  // Reaches under the sheet's top edge, so a character's cut edge stays hidden behind it while hopping.
  art: { flexGrow: 1, marginBottom: -CAST_CLIP, overflow: "hidden" },
  sheet: {
    paddingTop: 26,
    borderCurve: "continuous",
    backgroundColor: Gallery.paper,
    boxShadow: "0 18px 40px -12px rgba(8, 11, 16, 0.45), 0 1px 3px rgba(8, 11, 16, 0.14)",
  },
  copy: { gap: Spacing.three, paddingHorizontal: Spacing.content },
  actions: { gap: Spacing.two, paddingHorizontal: Spacing.content, paddingTop: Spacing.four },
  actionsOnly: { paddingTop: 0 },
  ask: { gap: Spacing.three },
  nameRow: { flexDirection: "row", alignItems: "center", gap: 14, marginTop: Spacing.two },
  avatarCover: { position: "absolute", inset: 0, opacity: 0, borderRadius: 36, backgroundColor: Gallery.fill },
  diceBadge: { position: "absolute", right: -5, bottom: -5, width: 30, height: 30 },
  diceButton: {
    flex: 1,
    borderRadius: 15,
    borderWidth: 2.5,
    borderColor: Gallery.surface,
    backgroundColor: Gallery.accent,
    alignItems: "center",
    justifyContent: "center",
    boxShadow: "0 4px 10px -3px rgba(27, 37, 49, 0.45)",
  },
  diceIcon: { width: 15, height: 15 },
  nameInput: {
    flex: 1,
    minHeight: 52,
    paddingHorizontal: Spacing.three,
    borderRadius: Radius.input,
    backgroundColor: Gallery.fill,
    fontSize: 17,
    color: Gallery.ink,
  },
  photoAction: { alignItems: "flex-start", marginTop: -Spacing.one },
});
