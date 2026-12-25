import { ToastPill } from "@/components/toast-pill";
import { useLocalOwner } from "@/lib/account/owner-store";
import { commitRemoval, undoRemoval, usePendingRemovals } from "@/lib/collection/pending-removals";
import { useAnnouncement } from "@/lib/ui/announce";
import { retryAction } from "@/lib/ui/toast";

export function RemovalToast() {
  const owner = useLocalOwner();
  const pending = usePendingRemovals().filter((item) => item.owner === owner);
  return (
    <>
      {pending.map((item) => (
        <RemovalPill key={item.localId} item={item} />
      ))}
    </>
  );
}

function RemovalPill({ item }: { item: ReturnType<typeof usePendingRemovals>[number] }) {
  const saving = item.status === "saving";
  const message =
    item.status === "failed"
      ? `Couldn’t remove ${item.title}.`
      : saving
        ? "Removing artwork…"
        : "Artwork removed. Museum visits kept.";
  // The save is a short write on this phone, over before it could be spoken.
  useAnnouncement(saving ? undefined : message);
  return (
    <ToastPill
      busy={saving}
      message={message}
      actions={[
        ...(item.status === "failed" ? [retryAction(() => void commitRemoval(item))] : []),
        ...(!saving ? [{ label: "Undo", onPress: () => undoRemoval(item) }] : []),
      ]}
    />
  );
}
