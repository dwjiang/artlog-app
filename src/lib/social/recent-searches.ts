import { useEffect, useSyncExternalStore } from "react";

import { getSetting, setSetting } from "@/db/repos/settings";
import { anonymousOwner, subscribeOwner } from "@/lib/account/owner-store";
import { reportError } from "@/lib/observability";

import type { PublicProfile } from "./types";

// Kept in the local settings table, so erasing this iPhone's data also forgets them.
const KEY = "search.recent";
const LIMIT = 8;

export type RecentSearch =
  | { kind: "tag"; tag: string }
  | { kind: "person"; profile: PublicProfile }
  | { kind: "artwork"; artwork: { artworkId: string; title: string; thumbnailUrl?: string } }
  | { kind: "artist"; artist: { artistId: string; name: string; coverUrl?: string } }
  | { kind: "museum"; museum: { museumId: string; name: string } }
  | { kind: "exhibition"; exhibition: { exhibitionId: string; title: string; imageUrl?: string } };

const identity = (entry: RecentSearch) => {
  switch (entry.kind) {
    case "tag":
      return `tag:${entry.tag}`;
    case "person":
      return `person:${entry.profile.profileId}`;
    case "artwork":
      return `artwork:${entry.artwork.artworkId}`;
    case "artist":
      return `artist:${entry.artist.artistId}`;
    case "museum":
      return `museum:${entry.museum.museumId}`;
    case "exhibition":
      return `exhibition:${entry.exhibition.exhibitionId}`;
  }
};

type Edit = (entries: RecentSearch[]) => RecentSearch[];
type History =
  | { installation: string; status: "loading"; edits: Edit[] }
  | { installation: string; status: "ready"; entries: RecentSearch[] };
// Search and its "See all" screens are mounted together, so they share one history, read once per installation;
// edits made while it loads wait for it, so they never overwrite the stored list or get overwritten by it.
let history: History | undefined;
const listeners = new Set<() => void>();
const NONE: RecentSearch[] = [];

export async function readRecentSearches(): Promise<RecentSearch[]> {
  try {
    const stored: unknown = JSON.parse((await getSetting(KEY)) ?? "[]");
    return Array.isArray(stored) ? stored : [];
  } catch (cause) {
    reportError(cause, "search.recent.read", { level: "warning" });
    return [];
  }
}

const publish = (next: History) => {
  history = next;
  for (const listener of listeners) listener();
};

const persist = (entries: RecentSearch[]) =>
  setSetting(KEY, JSON.stringify(entries)).catch((cause) =>
    reportError(cause, "search.recent.save", { level: "warning" }),
  );

const load = (installation: string) => {
  const loading: History = { installation, status: "loading", edits: [] };
  publish(loading);
  void readRecentSearches().then((stored) => {
    if (history !== loading) return;
    const entries = loading.edits.reduce((list, edit) => edit(list), stored);
    publish({ installation, status: "ready", entries });
    if (loading.edits.length > 0) void persist(entries);
  });
  return loading;
};

const update = (installation: string, edit: Edit) => {
  if (installation !== anonymousOwner()) return;
  const current = history?.installation === installation ? history : load(installation);
  if (current.status === "loading") {
    current.edits.push(edit);
    return;
  }
  const entries = edit(current.entries);
  publish({ installation, status: "ready", entries });
  void persist(entries);
};

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    // With no screen left to keep in step, the next one reads the stored history afresh. A load still in flight
    // stays, so the edits waiting on it are still saved.
    if (listeners.size === 0 && history?.status === "ready") history = undefined;
  };
};
const snapshot = () => history;

const others = (entries: RecentSearch[], entry: RecentSearch) =>
  entries.filter((row) => identity(row) !== identity(entry));

/** The artworks, artists, museums, exhibitions, tags and people opened from Search, newest first. */
export function useRecentSearches() {
  const installation = useSyncExternalStore(subscribeOwner, anonymousOwner, anonymousOwner);
  const current = useSyncExternalStore(subscribe, snapshot, snapshot);
  useEffect(() => {
    if (history?.installation !== installation) load(installation);
  }, [installation]);
  return {
    recent: current?.installation === installation && current.status === "ready" ? current.entries : NONE,
    remember: (entry: RecentSearch) =>
      update(installation, (entries) => [entry, ...others(entries, entry)].slice(0, LIMIT)),
    forget: (entry: RecentSearch) => update(installation, (entries) => others(entries, entry)),
  };
}
