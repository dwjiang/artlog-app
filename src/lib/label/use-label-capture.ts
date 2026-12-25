import { captureQuery } from "@/db/repos/pending-scans";
import { useLiveQuery } from "@/db/use-live-query";
import { useReportError } from "@/hooks/use-report-error";
import { useLocalOwner } from "@/lib/account/owner-store";

export function useLabelCapture(scanId: string) {
  const owner = useLocalOwner();
  const { data, error } = useLiveQuery(captureQuery(scanId, owner), [scanId, owner]);
  useReportError(error, "label.load_capture");
  return data.find((row) => row.owner === owner);
}
