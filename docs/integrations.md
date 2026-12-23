# AI and search integrations

Artlog runs image recognition on iOS and model-backed artwork research in Convex.
The [root README](../README.md) describes the product and setup in plain language, and
the [technical overview](technical-overview.md) describes the request paths; provider
adapters and configured model IDs are the implementation source of truth.

## Runtime contracts

- C-RADIOv3-B produces artwork fingerprints on the iPhone. The bundled CoreML
  export, preprocessing, PCA projection, corpus vectors, and model version must
  agree; see [the model workflow](../scripts/model/README.md).
- Apple Vision reads wall labels on the iPhone. Label text goes to DeepSeek
  through Vercel AI Gateway; label photographs remain on the phone.
- Vercel AI Gateway serves the DeepSeek model used for label sorting, artwork fact
  sheets, and exhibition listings; Nebius Token Factory serves the Nemotron models used
  for docent prose, audio guides, and moderation. The shared adapter,
  [tokenFactory.ts](../convex/lib/tokenFactory.ts), picks the provider from the model ID.
  The batch enrichment job calls Token Factory only.
- Tavily supplies search evidence for label verification and artwork research,
  and reads exhibition listings the backend's own fetch cannot. The runtime paths
  are [label.ts](../convex/label.ts), [docentSources.ts](../convex/lib/docentSources.ts)
  and [exhibitionRefresh.ts](../convex/exhibitionRefresh.ts). Search results propose
  evidence; an image URL alone does not establish artwork identity or rights.
- Speechify supplies narration speech and OpenAI shared-text moderation. The privacy
  policy describes both as AI services without naming them. Provider failures must preserve
  retry and moderation behavior without exposing content or credentials in diagnostics.

Changes to providers, models, endpoints, environment variables, or request paths
must keep setup instructions, privacy disclosures, and README claims consistent
with code. Evaluation results must name the measured workload and its limits;
model availability, pricing, and quotas require provider verification before use.

## Licensing and public descriptions

The repository's source license is AGPL-3.0 in [LICENSE](../LICENSE). Model weights,
SDKs, and data sources retain their own terms. Adding a data source requires
checking metadata and image permissions separately; an image URL or museum
attribution does not grant reuse rights.

Setup instructions must explain how to obtain model assets and credentials
without publishing secrets. Demo descriptions and footage must show behavior
available in the demonstrated build and name what each provider does. Public
claims must not imply that experimental batch jobs run production recognition.
