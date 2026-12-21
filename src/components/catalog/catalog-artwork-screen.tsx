import { useRouter } from "expo-router";
import { StyleSheet, View } from "react-native";

import { ArtworkFrame } from "@/components/artwork/artwork-frame";
import { ArtworkIdentity } from "@/components/artwork/artwork-identity";
import { ArtworkStory } from "@/components/artwork/artwork-story";
import { ListenActions } from "@/components/audio/listen-actions";
import { ArtworkSkeleton } from "@/components/loading-skeleton";
import { SafeAreaScrollView } from "@/components/safe-area-scroll";
import { SocialState, StateScreen } from "@/components/social/social-state";
import { Gallery, PanelLayout, Spacing } from "@/constants/theme";
import { pageSizedImage } from "@/lib/catalog/catalog-image";
import { catalogPageState } from "@/lib/catalog/catalog-page-state";
import { useCatalogReady } from "@/lib/catalog/use-catalog-ready";
import { reportError } from "@/lib/observability";
import { useSocialQuery } from "@/lib/social/use-social-query";
import { useArtworkEnrichment } from "@/lib/use-artwork-enrichment";
import { useArtworkResearch } from "@/lib/use-artwork-research";

import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";

/** A catalog work opened from search, laid out like a scan's result card. */
export function CatalogArtworkScreen({ artworkId }: { artworkId: Id<"artworks"> }) {
  const router = useRouter();
  const catalog = useCatalogReady();
  const artwork = useSocialQuery(api.artworks.get, catalog.ready ? { artworkId } : "skip", catalog.scope);
  const enrichment = useArtworkEnrichment(artworkId);
  const story = enrichment instanceof Error ? undefined : enrichment;
  const research = useArtworkResearch(artworkId);
  const page = catalogPageState(artwork, catalog);

  if (page === "offline") {
    return <State title="You’re offline." detail="Connect to open this artwork." icon="wifi.slash" />;
  }
  if (page === "error") {
    return (
      <State
        title="Couldn’t load this artwork."
        detail="Check your connection and try again."
        action="Try again"
        onAction={catalog.error ? catalog.retry : artwork.refresh}
      />
    );
  }
  if (page === "unavailable") {
    return (
      <State
        title="Artwork unavailable."
        detail="This artwork is no longer in the catalog."
        action="Go back"
        onAction={() => router.back()}
      />
    );
  }
  const work = artwork.data;
  if (!work) {
    return (
      <SafeAreaScrollView style={styles.page} contentInsetAdjustmentBehavior="automatic" scrollEnabled={false}>
        <ArtworkSkeleton />
      </SafeAreaScrollView>
    );
  }
  const { artistId } = work;
  return (
    <SafeAreaScrollView
      style={styles.page}
      contentInsetAdjustmentBehavior="automatic"
      contentContainerStyle={styles.content}
    >
      <View style={styles.stage}>
        <ArtworkFrame
          uri={work.thumbnailUrl && pageSizedImage(work.thumbnailUrl)}
          title={work.title}
          accessibilityLabel={`${work.title} by ${work.artist}`}
          unavailableText="No public-domain image"
          onError={(message) =>
            reportError(new Error(message ?? "Catalog image unavailable"), "catalog.load_image", { level: "warning" })
          }
        />
      </View>
      <ArtworkIdentity
        title={work.title}
        artist={work.artist}
        date={work.date}
        medium={work.medium}
        institution={work.institution}
        onOpenArtist={
          artistId ? () => router.push({ pathname: "/artist/[artistId]", params: { artistId } }) : undefined
        }
      >
        <ListenActions artworkId={artworkId} title={work.title} artist={work.artist} date={work.date} />
      </ArtworkIdentity>
      <ArtworkStory
        artworkId={artworkId}
        docent={story?.docent}
        factSheet={story?.factSheet}
        status={research.status}
        onRetry={research.retry}
        waitWhileWriting
        report={{ kind: "docent", artworkId }}
      />
    </SafeAreaScrollView>
  );
}

function State(props: Parameters<typeof SocialState>[0]) {
  return (
    <StateScreen>
      <SocialState {...props} />
    </StateScreen>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: Gallery.groupedBackground },
  content: {
    ...PanelLayout,
    paddingTop: Spacing.two,
    paddingBottom: Spacing.five,
  },
  stage: { marginHorizontal: Spacing.two, marginBottom: 10 },
});
