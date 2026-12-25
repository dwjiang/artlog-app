import { authTables } from "@convex-dev/auth/server";
import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";

import { albumPhoto, albumEncounter } from "../shared/collection/album";
import { journalOwner, journalVisit, journalSave } from "../shared/journal/contracts";
import {
  frame,
  wallLayout,
  wallPattern,
  relationshipState,
  publicationStatus,
  visitAudience,
  mediaSource,
  filedReportReason,
  reportTarget,
  reportEvidence,
  audioReportEvidence,
  reportReview,
  removal,
  mention,
} from "../shared/social/contracts";
import { leaderboardMetric, leaderboardVisibility } from "../shared/social/leaderboard";
import { exhibitionSource } from "./lib/exhibitionSourceValidators";
import { exhibition } from "./lib/exhibitionValidators";
import { museumPackage, packageFields } from "./lib/museumDownloadValidators";
import {
  accountProvider,
  candidateSignal,
  challengePurpose,
  checklistExhibition,
  confirmedDetails,
  contributionField,
  contributionRejectedReason,
  contributionStatus,
  identityStatus,
  devicePlatform,
  docentSentence,
  embeddingArchive,
  evidenceKind,
  factSheetEntry,
  factSheetHoldCause,
  guideSentence,
  researchConflict,
  feedbackResolution,
  labelFlow,
  labelReading,
  matchOutcome,
  multiplicity,
  notificationEvent,
  objectSource,
  placementSource,
  proposalKind,
  proposalStatus,
  purgeProgress,
  rightNowCard,
  orbReference,
  takedownTarget,
  rightsStatus,
  scanLink,
  scanStatus,
  seedSource,
  vectorSource,
} from "./lib/validators";

const rightsRequest = {
  requester: v.string(),
  receivedAt: v.number(),
  appliedAt: v.optional(v.number()),
  // The cascade step still to run; `revision` names the only scheduler chain allowed to advance it.
  progress: v.optional(
    v.object({
      step: v.union(v.literal("feedback"), v.literal("linkedViews"), v.literal("objects")),
      cursor: v.union(v.string(), v.null()),
      revision: v.number(),
      // Times watchRightsObjects has re-run this step after it stalled.
      redrives: v.optional(v.number()),
    }),
  ),
};

export default defineSchema({
  ...authTables,

  // One job coordinates deploy migrations. A null id records an exhausted retry.
  deployMigrationMonitor: defineTable({ jobId: v.union(v.id("_scheduled_functions"), v.null()) }),

  files: defineTable({
    state: v.union(v.literal("pending"), v.literal("ready"), v.literal("deleting")),
    refCount: v.number(),
    ownerPhoto: v.boolean(),
    contributionCrop: v.boolean(),
    contentType: v.string(),
    size: v.number(),
    sha256: v.optional(v.string()),
    uploadMd5: v.optional(v.string()),
    uploadOwner: v.optional(v.id("devices")),
    publicDownload: v.boolean(),
    expiresAt: v.optional(v.number()),
    deleteAttempts: v.number(),
  }).index("by_expiresAt", ["expiresAt"]),
  // At most one row: the file sweep's lease while a run is scheduled or under way. Only the sweep's own jobs read or
  // write it, so nothing a person saves or deletes can conflict with a running sweep.
  fileSweepWorker: defineTable({ lease: v.string(), leasedUntil: v.number() }),

  // Durable bot receipts: immutable requests survive edits, companion revocation and lost responses.
  demoActivityReceipts: defineTable({
    requestId: v.string(),
    kind: v.union(v.literal("post"), v.literal("comment"), v.literal("like")),
    weekStart: v.number(),
    fingerprint: v.string(),
    wallStatus: v.optional(
      v.union(v.literal("updated"), v.literal("unchanged"), v.literal("stale"), v.literal("unavailable")),
    ),
    postId: v.string(),
    commentId: v.optional(v.id("visitComments")),
    publishedAt: v.number(),
  })
    .index("by_requestId", ["requestId"])
    .index("by_week_kind", ["weekStart", "kind"]),

  // Photos the demo bot uploaded for a post it has yet to publish, with the size its re-encode produced.
  demoPhotos: defineTable({
    fileId: v.id("files"),
    width: v.number(),
    height: v.number(),
  }).index("by_fileId", ["fileId"]),

  // Without a claim the row holds only a script, kept for the next render (narrationCache.ts).
  narrationAudio: defineTable({
    artworkId: v.id("artworks"),
    claim: v.optional(v.string()),
    claimedAt: v.optional(v.number()),
    factSheetUpdatedAt: v.optional(v.number()),
    opening: v.string(),
    guideModel: v.string(),
    speechModel: v.string(),
    voice: v.string(),
    storageId: v.optional(v.id("files")),
    sentences: v.optional(v.array(guideSentence)),
    // HLS segments of the speech as it streams in; dropped a while after the whole file is stored.
    segments: v.optional(v.array(v.object({ storageId: v.id("files"), duration: v.number() }))),
    // Renders whose script failed validation for this research and opening, and when the last one did; after
    // two, plays stop paying for the same failure until either changes or the failure ages out.
    scriptFailures: v.optional(v.number()),
    scriptFailedAt: v.optional(v.number()),
  }).index("by_artworkId", ["artworkId"]),
  narrationFailures: defineTable({
    ...audioReportEvidence.fields,
    expiresAt: v.number(),
  })
    .index("by_artwork_render", ["artworkId", "renderId"])
    .index("by_expiresAt", ["expiresAt"]),
  museumDownloads: defineTable({
    venueId: v.id("museums"),
    published: v.optional(museumPackage),
    building: v.optional(v.object({ ...packageFields, cursor: v.union(v.string(), v.null()) })),
  }).index("by_venue", ["venueId"]),

  artworks: defineTable({
    identityStatus,
    retiredAt: v.optional(v.number()),
    key: v.string(),
    wikidataId: v.optional(v.string()),
    title: v.string(),
    artist: v.string(),
    artistId: v.optional(v.string()),
    date: v.optional(v.string()),
    yearStart: v.optional(v.number()),
    yearEnd: v.optional(v.number()),
    rightsStatus,
    multiplicity,
    seriesId: v.optional(v.string()),
    contentId: v.optional(v.id("artworkContent")),
    factSheetUpdatedAt: v.optional(v.number()),
    docentUpdatedAt: v.optional(v.number()),
    // Set while a docent run owns the artwork; stale claims are reclaimed by docent.claim and enrich.claimBatch.
    enrichClaimedAt: v.optional(v.number()),
    enrichGeneration: v.number(),
    // Set when the latest docent run ended without writing, so the card can offer a retry.
    docentFailedAt: v.optional(v.number()),
    // Stops automatic catalog retries only after a successful search found no usable sources.
    docentNoSources: v.optional(v.boolean()),
    factSheetNeedsReview: v.optional(v.boolean()),
    // Why `factSheetNeedsReview` is set; present only while it is.
    factSheetHoldCauses: v.optional(v.array(factSheetHoldCause)),
    // Derived from title and artist by a database trigger; imports bypass it and require the corpus backfill.
    searchText: v.optional(v.string()),
    // Derived from artist by the same trigger and backfill; absent for placeholder names such as "Unknown artist".
    artistKey: v.optional(v.string()),
  })
    .index("by_key", ["key"])
    .index("by_wikidataId", ["wikidataId"])
    .index("by_factSheetNeedsReview", ["factSheetNeedsReview"])
    .index("by_artistKey", ["artistKey"])
    .searchIndex("search_text", { searchField: "searchText" }),

  // One row per artist key, counting the established, unretired works that carry it; kept by the artworks trigger.
  artists: defineTable({
    key: v.string(),
    name: v.string(),
    workCount: v.number(),
    // The cover job's avatar pick, null when no work has a public-domain picture; absent until the job reaches it.
    coverArtworkId: v.optional(v.union(v.id("artworks"), v.null())),
  })
    .index("by_key", ["key"])
    .searchIndex("search_key", { searchField: "key" }),
  // Each artist's most-saved work, tallied monthly for the cover job.
  artistCovers: defineTable({
    artistKey: v.string(),
    artworkId: v.id("artworks"),
    saves: v.number(),
  }).index("by_artistKey", ["artistKey"]),

  artworkContent: defineTable({
    researchConflicts: v.optional(v.array(researchConflict)),
    factSheet: v.optional(v.array(factSheetEntry)),
    docent: v.optional(v.object({ en: v.optional(v.array(docentSentence)) })),
  }),

  objectDetails: defineTable({
    medium: v.optional(v.string()),
    dimensions: v.optional(v.string()),
    imageRef: v.optional(v.string()),
    pageUrl: v.optional(v.string()),
    thumbnailUrl: v.optional(v.string()),
    thumbnailStorageId: v.optional(v.id("files")),
    orb: v.optional(orbReference),
  }),

  objectContributionState: defineTable({
    objectId: v.id("objects"),
    groupKey: v.optional(v.string()),
    flaggedForReview: v.boolean(),
    userCreated: v.boolean(),
  })
    .index("by_objectId", ["objectId"])
    .index("by_groupKey", ["groupKey"])
    .index("by_flaggedForReview", ["flaggedForReview"])
    .index("by_userCreated", ["userCreated"]),

  objects: defineTable({
    identityStatus,
    sourceContributionId: v.optional(v.id("contributions")),
    sourceProposalId: v.optional(v.id("placementProposals")),
    supportRevision: v.number(),
    feedbackRevision: v.number(),
    key: v.string(),
    artworkId: v.id("artworks"),
    detailsId: v.optional(v.id("objectDetails")),
    ownerId: v.optional(v.id("museums")),
    accession: v.optional(v.string()),
    source: objectSource,
    sourceId: v.string(),
    confirmCount: v.number(),
    rejectCount: v.number(),
    calibratorPenalty: v.number(),
    rejectionPenalty: v.number(),
    mergedInto: v.optional(v.id("objects")),
    provenance: v.optional(
      v.object({
        contributionIds: v.array(v.id("contributions")),
        deviceIds: v.array(v.id("devices")),
        verifiedAccession: v.optional(v.string()),
      }),
    ),
    reverted: v.boolean(),
    revertedReason: v.optional(v.string()),
    revertCompletedAt: v.optional(v.number()),
    // The next cleanup page of a revert in progress; an incomplete revert without it starts from the first phase.
    revertCleanup: v.optional(
      v.object({
        phase: v.union(
          v.literal("vectors"),
          v.literal("descriptors"),
          v.literal("placements"),
          v.literal("contributions"),
        ),
        cursor: v.union(v.string(), v.null()),
      }),
    ),
  })
    .index("by_key", ["key"])
    .index("by_artworkId", ["artworkId"])
    .index("by_owner_artwork", ["ownerId", "artworkId"])
    .index("by_owner_accession", ["ownerId", "accession"]),

  placements: defineTable({
    identityStatus,
    objectId: v.id("objects"),
    venueId: v.id("museums"),
    gallery: v.optional(v.string()),
    onView: v.boolean(),
    from: v.optional(v.number()),
    to: v.optional(v.number()),
    source: placementSource,
    confidence: v.number(),
    closedAt: v.optional(v.number()),
    proposalId: v.optional(v.id("placementProposals")),
    closedByProposalId: v.optional(v.id("placementProposals")),
    exhibition: v.optional(v.object({ ...checklistExhibition.fields, timeZone: v.string() })),
  })
    .index("by_objectId", ["objectId"])
    .index("by_venueId", ["venueId"]),

  placementProposals: defineTable({
    objectId: v.id("objects"),
    proposedVenueId: v.id("museums"),
    kind: proposalKind,
    firstSeenAt: v.number(),
    lastSeenAt: v.number(),
    status: proposalStatus,
    readyForReview: v.boolean(),
    reviewer: v.optional(v.string()),
    reviewedAt: v.optional(v.number()),
    promotion: v.optional(
      v.object({
        placementId: v.id("placements"),
        closedPlacementIds: v.array(v.id("placements")),
      }),
    ),
    revertedAt: v.optional(v.number()),
  })
    .index("by_object_venue", ["objectId", "proposedVenueId"])
    // oxlint-disable-next-line @convex-dev/no-duplicate-indexes -- placements.listProposals pages newest first
    .index("by_status", ["status"])
    .index("by_status_readyForReview", ["status", "readyForReview"]),

  // Producers only insert here, so imports never conflict with worker claims. A job syncs its remote
  // record to the current vectors row; workers hold one lease per record and drop duplicate jobs.
  vectorSyncJobs: defineTable({
    vectorId: v.id("vectors"),
    recordId: v.string(),
    attempts: v.number(),
    state: v.union(v.literal("pending"), v.literal("failed")),
    availableAt: v.number(),
    lease: v.optional(v.string()),
  })
    .index("by_recordId", ["recordId"])
    .index("by_state_availableAt", ["state", "availableAt"]),
  // Independent evidence lifetimes can share the same immutable R2 archive.
  scanEmbeddings: defineTable({ ...embeddingArchive.fields, expiresAt: v.optional(v.number()) }).index("by_expiresAt", [
    "expiresAt",
  ]),

  savedRecognition: defineTable({
    saveId: v.id("collections"),
    sourceLocalId: v.string(),
    modelVersion: v.string(),
    ...embeddingArchive.fields,
    orbStorageId: v.id("files"),
    keypointCount: v.number(),
    attempt: v.number(),
    saveUpdatedAt: v.optional(v.number()),
    candidateIds: v.array(v.id("objects")),
  }).index("by_saveId", ["saveId"]),

  vectors: defineTable({
    archiveId: v.id("files"),
    contentHash: v.string(),
    partition: v.string(),
    contributionId: v.optional(v.id("contributions")),
    scanId: v.optional(v.id("scans")),
    feedbackId: v.optional(v.id("feedback")),
    proposalId: v.optional(v.id("placementProposals")),
    objectId: v.id("objects"),
    modelVersion: v.string(),
    source: vectorSource,
    viewKey: v.optional(v.string()),
  })
    .index("by_objectId_modelVersion_source", ["objectId", "modelVersion", "source"])
    .index("by_modelVersion_source_viewKey", ["modelVersion", "source", "viewKey"])
    .index("by_contributionId", ["contributionId"])
    .index("by_scanId", ["scanId"]),

  museums: defineTable({
    key: v.string(),
    name: v.string(),
    lat: v.number(),
    lng: v.number(),
    website: v.optional(v.string()),
    city: v.optional(v.string()),
    cityKey: v.optional(v.string()),
    country: v.optional(v.string()),
    collectionSiteUrl: v.optional(v.string()),
    platform: v.optional(v.string()),
    accessionUrlPattern: v.optional(v.string()),
    seedSource,
    wikidataId: v.optional(v.string()),
    region: v.string(),
    optOut: v.boolean(),
    excludedFromDiscovery: v.optional(v.boolean()),
    mergedInto: v.optional(v.id("museums")),
    contributionRevision: v.number(),
  })
    .index("by_key", ["key"])
    .index("by_lat", ["lat"])
    .index("by_mergedInto", ["mergedInto"]),

  exhibitionSources: defineTable(exhibitionSource).index("by_museumId", ["museumId"]),

  exhibitions: defineTable(exhibition)
    .index("by_museum_title", ["museumId", "titleKey"])
    .index("by_museum_finalEndAt", ["museumId", "finalEndAt"])
    .index("by_region_finalEndAt", ["region", "finalEndAt"])
    .index("by_imageCheckedAt_finalEndAt", ["imageCheckedAt", "finalEndAt"])
    .searchIndex("search_text", { searchField: "searchText" }),

  // When each museum with a validated listing is next read. `checkedAt` is the last read that reached the page and
  // `pageHash` what the model last read; `leasedUntil` marks a read under way.
  exhibitionRefreshes: defineTable({
    museumId: v.id("museums"),
    region: v.string(),
    dueAt: v.number(),
    checkedAt: v.optional(v.number()),
    pageHash: v.optional(v.string()),
    // When several runs share a title, the earliest can expire without a change to the listing text.
    firstRunEndAt: v.optional(v.number()),
    // Match pending descriptions to the verified shows from this read, even after another listing check.
    descriptionRetry: v.optional(
      v.object({ checkedAt: v.number(), attempts: v.number(), titleKeys: v.optional(v.array(v.string())) }),
    ),
    failures: v.number(),
    leasedUntil: v.optional(v.number()),
  })
    .index("by_museumId", ["museumId"])
    .index("by_dueAt", ["dueAt"])
    .index("by_region_dueAt", ["region", "dueAt"]),

  // Request slots belong to the fetch host, including robots and redirects, across every refresh worker.
  exhibitionFetchHosts: defineTable({ host: v.string(), nextAt: v.number() }).index("by_host", ["host"]),

  // Shows each journal owner wants to see. Friends of an account with a profile see its saves.
  exhibitionSaves: defineTable({
    owner: journalOwner,
    exhibitionId: v.id("exhibitions"),
    savedAt: v.number(),
  })
    .index("by_owner_exhibitionId", ["owner", "exhibitionId"])
    .index("by_owner_savedAt", ["owner", "savedAt"]),

  // Museums each journal owner wants to see; friends don't see these.
  museumSaves: defineTable({
    owner: journalOwner,
    museumId: v.id("museums"),
    savedAt: v.number(),
  })
    .index("by_owner_museumId", ["owner", "museumId"])
    .index("by_owner_savedAt", ["owner", "savedAt"]),

  // A museum's Commons photo for the Now card, looked up the first time someone sees the museum there.
  // `checkedAt` stays unset while a lookup is pending; a checked row without `file` means no usable photo.
  museumPhotos: defineTable({
    venueId: v.id("museums"),
    requestedAt: v.number(),
    checkedAt: v.optional(v.number()),
    // The Wikidata item looked up; unset when the museum had none to look up. A check without a photo answers only
    // for this item.
    wikidataId: v.optional(v.string()),
    file: v.optional(v.string()),
    // The credit shown with the photo; unset when its license asks for none.
    author: v.optional(v.string()),
    license: v.optional(v.string()),
  }).index("by_venue", ["venueId"]),

  // The rebuild's best catalogue guesses per museum for Home's "Don't miss"; recent saves are added when read.
  museumPicks: defineTable({
    venueId: v.id("museums"),
    artworkId: v.id("artworks"),
    objectId: v.id("objects"),
    score: v.number(),
  }).index("by_venue_score", ["venueId", "score"]),

  // One row per venue changed since the log began; venues without one are in every exported table.
  venueChanges: defineTable({
    venueId: v.id("museums"),
    changeVersion: v.number(),
  })
    .index("by_venueId", ["venueId"])
    .index("by_changeVersion", ["changeVersion"]),

  // Independent shards keep parallel ingest batches from contending on one document.
  ingestCounters: defineTable({
    shard: v.number(),
    museums: v.number(),
    artworks: v.number(),
    objects: v.number(),
    placements: v.number(),
    vectors: v.number(),
    descriptors: v.number(),
  }).index("by_shard", ["shard"]),

  // "Right now" cache keyed by artist and region. A row with `pendingAt` set is being fetched; the
  // scans listed in `waiting` receive the card when it lands, so concurrent misses spend one credit.
  artistContext: defineTable({
    artistId: v.string(),
    region: v.string(),
    text: v.string(),
    sourceUrl: v.string(),
    sourceLabel: v.string(),
    empty: v.boolean(),
    fetchedAt: v.number(),
    pendingAt: v.optional(v.number()),
    claimId: v.optional(v.string()),
    waiting: v.optional(v.array(v.object({ scanId: v.id("scans"), generation: v.number() }))),
  }).index("by_artist_region", ["artistId", "region"]),

  factCorrections: defineTable({
    artworkId: v.id("artworks"),
    factId: v.string(),
    message: v.string(),
    contact: v.optional(v.string()),
    deviceId: v.id("devices"),
    status: v.union(v.literal("open"), v.literal("resolved")),
  }).index("by_status", ["status"]),

  appFeedback: defineTable({
    owner: v.optional(journalOwner),
    message: v.string(),
    appVersion: v.string(),
    osVersion: v.string(),
  }).index("by_owner", ["owner"]),

  // One row per raise; the newest row is the minimum.
  minimumIosBuilds: defineTable({ build: v.string() }),

  contributions: defineTable({
    deviceId: v.id("devices"),
    venueId: v.id("museums"),
    scanId: v.optional(v.id("scans")),
    embeddingId: v.id("scanEmbeddings"),
    modelVersion: v.string(),
    orbStorageId: v.optional(v.id("files")),
    orbSha256: v.optional(v.string()),
    keypointCount: v.number(),
    cropStorageId: v.optional(v.id("files")),
    displayMediaRevokedAt: v.optional(v.number()),
    rawOcr: v.optional(labelReading),
    sourceUrl: v.optional(v.string()),
    fields: v.object({
      title: contributionField,
      artist: contributionField,
      date: v.optional(contributionField),
      medium: v.optional(contributionField),
      accession: v.optional(contributionField),
      creditLine: v.optional(contributionField),
    }),
    evidence: v.array(evidenceKind),
    wikidataId: v.optional(v.string()),
    status: contributionStatus,
    rejectedReason: v.optional(contributionRejectedReason),
    indexedObjectId: v.optional(v.id("objects")),
  })
    // oxlint-disable-next-line @convex-dev/no-duplicate-indexes -- revert pages every row while removal rewrites status
    .index("by_deviceId", ["deviceId"])
    .index("by_scanId", ["scanId"])
    .index("by_device_venue_model", ["deviceId", "venueId", "modelVersion"])
    .index("by_cropStorageId", ["cropStorageId"])
    .index("by_status", ["status"])
    .index("by_object_device", ["indexedObjectId", "deviceId", "status"])
    .index("by_object_status", ["indexedObjectId", "status"]),

  feedback: defineTable({
    expiresAt: v.optional(v.number()),
    scanId: v.id("scans"),
    deviceId: v.id("devices"),
    embeddingId: v.id("scanEmbeddings"),
    modelVersion: v.string(),
    venueId: v.optional(v.id("museums")),
    rejectedObjectId: v.id("objects"),
    score: v.number(),
    margin: v.number(),
    orbInliers: v.number(),
    probability: v.number(),
    calibratorVersion: v.string(),
    venueMismatch: v.boolean(),
    penaltyAdded: v.number(),
    resolution: feedbackResolution,
    // A duplicate depends on another resolution's vector and must be reconsidered if that vector is removed.
    multiViewAt: v.optional(v.number()),
    multiViewVectorId: v.optional(v.id("vectors")),
    multiViewDuplicateVectorId: v.optional(v.id("vectors")),
    multiViewAgreement: v.optional(
      v.object({
        firstDeviceId: v.id("devices"),
        secondDeviceId: v.id("devices"),
      }),
    ),
    multiViewClosedReason: v.optional(
      v.union(
        v.literal("object_ineligible"),
        v.literal("alternate_crop"),
        v.literal("taken_down"),
        v.literal("venue_opted_out"),
        v.literal("device_banned"),
        v.literal("expired"),
        v.literal("embedding_missing"),
        v.literal("check_failed"),
      ),
    ),
  })
    .index("by_expiresAt", ["expiresAt"])
    .index("by_rejectedObjectId", ["rejectedObjectId"])
    .index("by_scan_object", ["scanId", "rejectedObjectId"])
    .index("by_venueId", ["venueId"])
    // oxlint-disable-next-line @convex-dev/no-duplicate-indexes -- promotion pages agreements by creation time
    .index("by_resolution_object_venue", ["resolution.kind", "resolution.objectId", "venueId"])
    .index("by_resolution_object_venue_multiView", ["resolution.kind", "resolution.objectId", "venueId", "multiViewAt"])
    .index("by_multiViewFirstDevice", ["multiViewAgreement.firstDeviceId"])
    .index("by_multiViewDuplicateVectorId", ["multiViewDuplicateVectorId"])
    .index("by_multiViewSecondDevice", ["multiViewAgreement.secondDeviceId"]),

  // One promotion chain per (object, venue); a resolution arriving mid-chain sets `rerun` instead of starting another.
  multiViewChains: defineTable({
    objectId: v.id("objects"),
    venueId: v.id("museums"),
    rerun: v.boolean(),
    renewedAt: v.number(),
  }).index("by_group", ["objectId", "venueId"]),

  entryRebuilds: defineTable({
    objectId: v.id("objects"),
    revision: v.number(),
    cursor: v.union(v.string(), v.null()),
    sourceId: v.optional(v.id("contributions")),
    accessionSourceId: v.optional(v.id("contributions")),
  }).index("by_object", ["objectId"]),

  // Bumped whenever an entry joins, leaves or forks a label group; a submission's paged group scan commits only if
  // its group is unchanged.
  contributionGroups: defineTable({
    groupKey: v.string(),
    revision: v.number(),
  }).index("by_groupKey", ["groupKey"]),

  feedbackEvents: defineTable({
    expiresAt: v.optional(v.number()),
    kind: v.union(v.literal("confirmation"), v.literal("rejection")),
    deviceId: v.id("devices"),
    scanId: v.id("scans"),
    objectId: v.id("objects"),
    saveId: v.optional(v.id("collections")),
    feedbackId: v.optional(v.id("feedback")),
  })
    .index("by_expiresAt", ["expiresAt"])
    .index("by_object", ["objectId"])
    .index("by_device", ["deviceId"])
    .index("by_save", ["saveId"]),

  feedbackRebuilds: defineTable({
    objectId: v.id("objects"),
    revision: v.number(),
    cursor: v.union(v.string(), v.null()),
    confirmCount: v.number(),
    rejectCount: v.number(),
    rejectionPenalty: v.number(),
    flaggedForReview: v.boolean(),
  }).index("by_object", ["objectId"]),

  proposalEvidence: defineTable({
    proposalId: v.id("placementProposals"),
    deviceId: v.id("devices"),
    scanId: v.id("scans"),
  })
    .index("by_device", ["deviceId"])
    .index("by_proposal", ["proposalId"]),

  removalDependencies: defineTable({
    jobId: v.id("deviceRemovals"),
    contributionId: v.optional(v.id("contributions")),
    objectId: v.optional(v.id("objects")),
    proposalId: v.optional(v.id("placementProposals")),
    feedbackId: v.optional(v.id("feedback")),
    vectorId: v.optional(v.id("vectors")),
    scanId: v.optional(v.id("scans")),
    resumeRevision: v.optional(v.number()),
  }).index("by_job", ["jobId"]),

  deviceRemovals: defineTable({
    expiresAt: v.optional(v.number()),
    deviceId: v.id("devices"),
    reason: v.string(),
    phase: v.union(
      v.literal("contributions"),
      v.literal("scans"),
      v.literal("proposals"),
      v.literal("feedback"),
      v.literal("firstWitness"),
      v.literal("secondWitness"),
      v.literal("settling"),
      v.literal("stalled"),
      v.literal("complete"),
    ),
    cursor: v.union(v.string(), v.null()),
    processed: v.number(),
    settled: v.number(),
    settleAttempts: v.number(),
    resumeRevision: v.number(),
    startedAt: v.number(),
    completedAt: v.optional(v.number()),
  })
    .index("by_expiresAt", ["expiresAt"])
    .index("by_device", ["deviceId"]),

  museumWorkIdentities: defineTable({
    venueId: v.id("museums"),
    identity: v.string(),
    artworkId: v.id("artworks"),
  }).index("by_venue_identity", ["venueId", "identity"]),

  scans: defineTable({
    expiresAt: v.optional(v.number()),
    deviceId: v.id("devices"),
    localId: v.string(),
    generation: v.number(),
    venueId: v.optional(v.id("museums")),
    visitId: v.optional(v.id("visits")),
    gallery: v.optional(v.string()),
    modelVersion: v.string(),
    embeddingId: v.optional(v.id("scanEmbeddings")),
    capturedAt: v.number(),
    // Where the identified crop sits in the upright photo, normalized; shows which crops recognition gets.
    cropCorners: v.optional(v.array(v.array(v.number()))),
    status: scanStatus,
    calibratorVersion: v.optional(v.string()),
    outcome: v.optional(matchOutcome),
    best: v.optional(
      v.object({
        identityStatus,
        objectId: v.id("objects"),
        artworkId: v.id("artworks"),
        probability: v.number(),
        gallery: v.optional(v.string()),
        corners: v.optional(v.array(v.array(v.number()))),
      }),
    ),
    runnerUps: v.optional(
      v.array(
        v.object({
          identityStatus,
          objectId: v.id("objects"),
          artworkId: v.id("artworks"),
          probability: v.number(),
        }),
      ),
    ),
    candidateSignals: v.optional(v.array(candidateSignal)),
    // Only the primary vector is archived. These matches cannot lend it to the index.
    alternateOnlyObjectIds: v.optional(v.array(v.id("objects"))),
    rightNow: v.optional(rightNowCard),
    labelFlow: v.optional(labelFlow),
    confirmed: v.optional(confirmedDetails),
    linked: v.optional(scanLink),
    error: v.optional(v.string()),
    updatedAt: v.number(),
  })
    .index("by_expiresAt", ["expiresAt"])
    .index("by_venueId", ["venueId"])
    .index("by_device_localId", ["deviceId", "localId"]),

  devices: defineTable({
    // Set by attestDevice once Apple has verified the key; absent until then.
    appAttestKeyId: v.optional(v.string()),
    authUserId: v.optional(v.id("users")),
    firstSeenAt: v.number(),
    trustWeight: v.number(),
    banned: v.boolean(),
    bannedReason: v.optional(v.string()),
    accountId: v.optional(v.id("accounts")),
    scopeRevision: v.number(),
    accountLinkProof: v.optional(
      v.object({
        provider: accountProvider,
        sub: v.string(),
        email: v.optional(v.string()),
        expiresAt: v.number(),
      }),
    ),
    platform: devicePlatform,
    attestedAt: v.optional(v.number()),
    attestPublicKey: v.optional(v.string()),
    attestCounter: v.number(),
    lastContributionId: v.optional(v.id("contributions")),
    // Set when its owner deleted their data; the row stays, unlinked, so its recognition evidence still counts.
    retiredAt: v.optional(v.number()),
  })
    .index("by_keyId", ["appAttestKeyId"])
    .index("by_authUserId", ["authUserId"])
    .index("by_accountId", ["accountId"]),

  attestChallenges: defineTable({
    expiresAt: v.optional(v.number()),
    deviceId: v.optional(v.id("devices")),
    authUserId: v.id("users"),
    nonce: v.string(),
    purpose: challengePurpose,
    usedAt: v.optional(v.number()),
  })
    .index("by_expiresAt", ["expiresAt"])
    .index("by_nonce", ["nonce"]),

  // One row per UTC day and shard: paid calls add to a random shard and check the cap from a query, so
  // concurrent callers never serialise on one document.
  dailySpend: defineTable({
    day: v.string(),
    shard: v.number(),
    tokenFactoryCalls: v.number(),
    tavilyCredits: v.number(),
    updatedAt: v.number(),
  }).index("by_day", ["day", "shard"]),

  accounts: defineTable({
    provider: accountProvider,
    providerUserId: v.string(),
    email: v.optional(v.string()),
    // Installed builds that ask for safety checks store the answer here; absent until answered.
    safetyChecks: v.optional(v.boolean()),
  }).index("by_provider_userId", ["provider", "providerUserId"]),

  visits: defineTable({
    ...journalVisit.fields,
    owner: journalOwner,
    venueName: v.string(),
    lastConfidentGallery: v.optional(v.string()),
    lastConfidentAt: v.optional(v.number()),
    updatedAt: v.number(),
    updatedBy: v.id("devices"),
    changeVersion: v.number(),
  })
    .index("by_owner_localId", ["owner", "localId"])
    .index("by_owner_history", ["owner", "visitedOn", "localId"])
    .index("by_owner_venue_history", ["owner", "venueId", "visitedOn", "localId"])
    .index("by_owner_changeVersion", ["owner", "changeVersion"])
    .index("by_venue_history", ["venueId", "visitedOn"]),

  collections: defineTable({
    ...journalSave.omit("note").fields,
    owner: journalOwner,
    // Absent until its owner picks one; a frame on the owner's wall takes precedence while the artwork hangs there.
    frame: v.optional(frame),
    cropStorageId: v.optional(v.id("files")),
    cropPhotoLocalId: v.optional(v.string()),
    cropWidth: v.optional(v.number()),
    cropHeight: v.optional(v.number()),
    photoUpdatedAt: v.optional(v.number()),
    visitId: v.optional(v.id("visits")),
    scanId: v.optional(v.id("scans")),
    // The save a merge moved this one's photos and visits to. A phone that missed the merge still names this one.
    mergedInto: v.optional(v.id("collections")),
    confirmationRecorded: v.optional(v.boolean()),
    updatedAt: v.number(),
    updatedBy: v.id("devices"),
    changeVersion: v.number(),
  })
    .index("by_owner_localId", ["owner", "localId"])
    .index("by_owner_savedAt", ["owner", "deletedAt", "savedAt", "localId"])
    .index("by_owner_artwork_savedAt", ["owner", "artworkId", "deletedAt", "savedAt"])
    .index("by_owner_changeVersion", ["owner", "changeVersion"])
    .index("by_visitId", ["visitId"])
    .index("by_artwork_deletedAt", ["artworkId", "deletedAt"])
    .index("by_venue_savedAt", ["venueId", "savedAt"]),

  artworkPhotos: defineTable({
    ...albumPhoto.fields,
    owner: journalOwner,
    saveId: v.id("collections"),
    storageId: v.optional(v.id("files")),
    // A smaller copy for the feed, made after the original attaches. Like the original, it is never replaced.
    feedStorageId: v.optional(v.id("files")),
    width: v.optional(v.number()),
    height: v.optional(v.number()),
    updatedAt: v.number(),
    changeVersion: v.number(),
  })
    .index("by_owner_localId", ["owner", "localId"])
    .index("by_save_deletedAt", ["saveId", "deletedAt"])
    .index("by_owner_changeVersion", ["owner", "changeVersion"]),
  // Album photos waiting for a feed copy, oldest first. The single worker leased below drains them.
  feedPhotoJobs: defineTable({ photoId: v.id("artworkPhotos") }).index("by_photoId", ["photoId"]),
  // At most one row: the feed photo worker's lease while a run is scheduled or under way.
  feedPhotoWorker: defineTable({ lease: v.string(), leasedUntil: v.number() }),
  artworkEncounters: defineTable({
    ...albumEncounter.omit("note").fields,
    owner: journalOwner,
    saveId: v.id("collections"),
    visitId: v.id("visits"),
    updatedAt: v.number(),
    changeVersion: v.number(),
  })
    .index("by_save_visit", ["saveId", "visitId"])
    .index("by_save_deletedAt", ["saveId", "deletedAt"])
    .index("by_visitId", ["visitId"])
    .index("by_owner_changeVersion", ["owner", "changeVersion"]),

  journalSyncState: defineTable({
    owner: journalOwner,
    version: v.number(),
  }).index("by_owner", ["owner"]),
  // One row per data-deletion purge until nothing is left; `accounts.resumePurges` restarts rows that stop advancing.
  purgeJobs: defineTable({
    progress: purgeProgress,
    updatedAt: v.number(),
  }).index("by_updatedAt", ["updatedAt"]),
  journalClaims: defineTable({
    deviceId: v.id("devices"),
    accountId: v.id("accounts"),
    phase: v.union(v.literal("visits"), v.literal("saves"), v.literal("complete")),
    completedAt: v.optional(v.number()),
  })
    .index("by_deviceId", ["deviceId"])
    .index("by_accountId", ["accountId"]),

  leaderboardScores: defineTable({
    accountId: v.id("accounts"),
    metric: leaderboardMetric,
    score: v.number(),
    visibility: leaderboardVisibility,
  })
    .index("by_account_metric", ["accountId", "metric"])
    .index("by_metric_visibility_score", ["metric", "visibility", "score"]),
  profiles: defineTable({
    leaderboardVisibility,
    removal: v.optional(removal),
    accountId: v.id("accounts"),
    username: v.string(),
    name: v.string(),
    bio: v.optional(v.string()),
    bioMentions: v.optional(v.array(mention)),
    photoStorageId: v.optional(v.id("files")),
    // A preset id from shared/social/avatars; plain string so retiring a preset never invalidates stored rows.
    avatar: v.optional(v.string()),
    searchText: v.string(),
    active: v.boolean(),
    publishedWallCount: v.number(),
    updatedAt: v.number(),
  })
    .index("by_accountId", ["accountId"])
    .index("by_username", ["username"])
    .index("by_photoStorageId", ["photoStorageId"])
    .index("by_active", ["active"])
    .searchIndex("search_text", {
      searchField: "searchText",
      filterFields: ["active"],
    }),
  walls: defineTable({
    profileId: v.id("profiles"),
    color: v.string(),
    pattern: v.optional(wallPattern),
    layoutRevision: v.number(),
  }).index("by_profileId", ["profileId"]),
  wallItems: defineTable({
    removal: v.optional(removal),
    wallId: v.id("walls"),
    profileId: v.id("profiles"),
    saveId: v.id("collections"),
    saveLocalId: v.string(),
    placementId: v.string(),
    photoLocalId: v.optional(v.string()),
    active: v.boolean(),
    layout: wallLayout,
  })
    .index("by_wall_active", ["wallId", "active"])
    .index("by_wall_placement", ["wallId", "placementId"])
    .index("by_save_active", ["saveId", "active"]),
  friendships: defineTable({
    firstProfileId: v.id("profiles"),
    secondProfileId: v.id("profiles"),
    requesterId: v.id("profiles"),
    state: relationshipState,
    // Cleared by a scheduled mutation so outgoing requests leave suggestions reactively.
    suggestionExpiresAt: v.optional(v.number()),
    revision: v.number(),
    updatedAt: v.number(),
  })
    .index("by_pair", ["firstProfileId", "secondProfileId"])
    .index("by_first_state", ["firstProfileId", "state"])
    .index("by_second_state", ["secondProfileId", "state"]),
  blocks: defineTable({
    blockerId: v.id("profiles"),
    blockedId: v.id("profiles"),
    revision: v.number(),
    active: v.boolean(),
  })
    .index("by_pair", ["blockerId", "blockedId"])
    .index("by_blocker_active", ["blockerId", "active"])
    .index("by_blockedId", ["blockedId"]),
  suggestionDismissals: defineTable({
    profileId: v.id("profiles"),
    dismissedId: v.id("profiles"),
  })
    .index("by_profile_dismissed", ["profileId", "dismissedId"])
    .index("by_dismissedId", ["dismissedId"]),
  sharedVisits: defineTable({
    removal: v.optional(removal),
    postId: v.string(),
    profileId: v.id("profiles"),
    visitId: v.id("visits"),
    visitLocalId: v.string(),
    visitedOn: v.string(),
    status: publicationStatus,
    audience: visitAudience,
    reflection: v.string(),
    publishedAt: v.number(),
    updatedAt: v.number(),
    publicationRevision: v.number(),
    // Absent when no wallpaper is stored; readers use the default wall color.
    color: v.optional(v.string()),
    pattern: v.optional(wallPattern),
    // Bind each selection to its friendship so ending and restarting it cannot restore old tags.
    companionSelections: v.optional(v.array(v.object({ profileId: v.id("profiles"), friendshipRevision: v.number() }))),
    mentions: v.optional(v.array(mention)),
  })
    .index("by_postId", ["postId"])
    .index("by_profile_visit", ["profileId", "visitLocalId"])
    .index("by_audience_status_history", ["audience", "status", "visitedOn", "postId"])
    .index("by_profile_status_history", ["profileId", "status", "visitedOn", "postId"])
    .index("by_profile_audience_status_history", ["profileId", "audience", "status", "visitedOn", "postId"])
    .index("by_visitId", ["visitId"])
    .index("by_profile_publishedAt", ["profileId", "publishedAt"]),
  sharedVisitItems: defineTable({
    publicationId: v.id("sharedVisits"),
    saveId: v.id("collections"),
    saveLocalId: v.string(),
    position: v.number(),
    photoLocalIds: v.optional(v.array(v.string())),
    highlighted: v.optional(v.boolean()),
  })
    .index("by_publication_position", ["publicationId", "position"])
    .index("by_saveId", ["saveId"]),
  // One row per hashtag in a readable post's notes; a sharedVisits trigger keeps these and `tagStats` in step.
  postTags: defineTable({
    tag: v.string(),
    publicationId: v.id("sharedVisits"),
    postId: v.string(),
    visitedOn: v.string(),
    publishedAt: v.number(),
    public: v.boolean(),
  })
    .index("by_tag_history", ["tag", "visitedOn", "postId"])
    .index("by_publication", ["publicationId"]),
  // Derived companion listings; revoked friendships are hidden immediately and cleaned up in bounded batches.
  visitCompanions: defineTable({
    publicationId: v.id("sharedVisits"),
    authorId: v.id("profiles"),
    profileId: v.id("profiles"),
    postId: v.string(),
    venueId: v.id("museums"),
    visitedOn: v.string(),
    friendshipRevision: v.number(),
  })
    .index("by_publication", ["publicationId"])
    .index("by_profile_history", ["profileId", "visitedOn", "postId"])
    .index("by_profile_venue_day", ["profileId", "venueId", "visitedOn"])
    .index("by_author_profile_revision", ["authorId", "profileId", "friendshipRevision"]),
  // Public posts per tag; friends-only posts are left out so a tag used only among friends is never suggested.
  tagStats: defineTable({
    tag: v.string(),
    publicCount: v.number(),
  })
    .index("by_tag", ["tag"])
    .index("by_public_count", ["publicCount"]),
  // Search's popular tags, picked weekly by a cron; the cover is a save whose catalog image is resolved on read.
  popularTags: defineTable({
    tag: v.string(),
    rank: v.number(),
    coverSaveId: v.optional(v.id("collections")),
  }).index("by_rank", ["rank"]),
  visitEngagement: defineTable({
    publicationId: v.id("sharedVisits"),
    likeCount: v.number(),
    commentCount: v.number(),
    likePushedAt: v.optional(v.number()),
    // When the one like batch deferred by the hourly like throttle runs.
    deferredLikePushAt: v.optional(v.number()),
  }).index("by_publication", ["publicationId"]),
  visitLikes: defineTable({
    publicationId: v.id("sharedVisits"),
    profileId: v.id("profiles"),
  })
    .index("by_publication_profile", ["publicationId", "profileId"])
    .index("by_profile", ["profileId"])
    // oxlint-disable-next-line @convex-dev/no-duplicate-indexes -- visitReactions.listLikes pages newest first
    .index("by_publication", ["publicationId"]),
  visitComments: defineTable({
    publicationId: v.id("sharedVisits"),
    profileId: v.id("profiles"),
    body: v.string(),
    requestId: v.string(),
    mentions: v.optional(v.array(mention)),
  })
    .index("by_publication", ["publicationId"])
    .index("by_profile_request", ["profileId", "requestId"])
    // Demo activity keys a comment by its submission alone, so a reused submission ID is caught across authors.
    .index("by_requestId", ["requestId"]),
  commentLikes: defineTable({
    commentId: v.id("visitComments"),
    profileId: v.id("profiles"),
  })
    .index("by_comment_profile", ["commentId", "profileId"])
    .index("by_profile", ["profileId"]),
  commentLikeCounts: defineTable({
    commentId: v.id("visitComments"),
    likeCount: v.number(),
  }).index("by_comment", ["commentId"]),
  // Expires after 30 days; database triggers on likes, comments, and friendships write and withdraw these rows.
  notifications: defineTable({
    expiresAt: v.number(),
    recipientId: v.id("profiles"),
    actorId: v.id("profiles"),
    event: notificationEvent,
  })
    .index("by_recipient", ["recipientId"])
    .index("by_actor_recipient_event", ["actorId", "recipientId", "event"])
    .index("by_expiresAt", ["expiresAt"]),
  notificationReads: defineTable({
    profileId: v.id("profiles"),
    seenAt: v.number(),
  }).index("by_profileId", ["profileId"]),
  // One Expo push token per installation; pushes reach the devices linked to the recipient's account.
  pushTokens: defineTable({
    deviceId: v.id("devices"),
    token: v.string(),
    friends: v.boolean(),
    reactions: v.boolean(),
    // Absent until the device next registers, which it does on every launch.
    companions: v.optional(v.boolean()),
    mentions: v.optional(v.boolean()),
  })
    .index("by_deviceId", ["deviceId"])
    .index("by_token", ["token"]),
  mediaAssets: defineTable({
    saveId: v.id("collections"),
    source: mediaSource,
    storageId: v.optional(v.id("files")),
    provenance: v.union(
      v.object({
        kind: v.literal("catalog"),
        objectId: v.id("objects"),
        imageRightsEvidence: v.string(),
      }),
      v.object({
        kind: v.literal("contribution"),
        contributionId: v.id("contributions"),
        sourceStorageId: v.id("files"),
      }),
    ),
    revokedAt: v.optional(v.number()),
  })
    .index("by_save_kind", ["saveId", "source.kind"])
    .index("by_contribution_revoked", ["provenance.contributionId", "revokedAt"]),
  reports: defineTable({
    reporter: v.optional(journalOwner),
    target: reportTarget,
    reason: filedReportReason,
    details: v.optional(v.string()),
    evidence: reportEvidence,
    review: v.optional(reportReview),
    status: v.union(v.literal("open"), v.literal("resolved")),
  })
    .index("by_status", ["status"])
    .index("by_reporter_target_status", ["reporter", "target", "status"]),

  optOuts: defineTable({
    ...rightsRequest,
    target: v.object({ kind: v.literal("venue"), venueId: v.id("museums") }),
  }).index("by_venueId", ["target.venueId"]),

  takedowns: defineTable({ ...rightsRequest, target: takedownTarget })
    .index("by_artworkId", ["target.artworkId"])
    .index("by_objectId", ["target.objectId"])
    .index("by_identity_artwork_venue", ["target.identityArtworkId", "target.venueId"]),
});
