import { notificationSentence } from "./notifications";

const person = (name: string) => ({ profileId: `${name}-id`, name, username: name.toLowerCase() });

it("reads a comment mention on the actor's own visit as theirs", () => {
  const own = notificationSentence({
    kind: "commentMention",
    actor: person("Priya"),
    owner: person("Priya"),
    venue: "MoMA",
  });
  expect(own.map((segment) => segment.text).join("")).toBe(
    "Priya (@priya) mentioned you in a comment on their visit to MoMA:",
  );
  expect(own.filter((segment) => segment.profileId)).toEqual([{ text: "Priya", profileId: "Priya-id" }]);
});
