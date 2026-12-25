import { ListIcon, ListRow } from "@/components/list-row";

export const postCount = (count: number) => `${count} ${count === 1 ? "post" : "posts"}`;

export function TagRow({
  tag,
  count,
  query,
  first,
  last,
  chevron = false,
  disabled = false,
  onPress,
}: {
  tag: string;
  count: number;
  query?: string;
  first?: boolean;
  last?: boolean;
  chevron?: boolean;
  disabled?: boolean;
  onPress: () => void;
}) {
  const detail = postCount(count);
  return (
    <ListRow
      title={`#${tag}`}
      query={query}
      leading={<ListIcon name="number" />}
      detail={detail}
      accessory={chevron ? "chevron" : undefined}
      accessibilityLabel={`#${tag}, ${detail}`}
      first={first}
      last={last}
      onPress={onPress}
      disabled={disabled}
    />
  );
}
