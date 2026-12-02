import type {
  ApiRouletteCampaign,
  ApiRoulettePromotionConfig,
  ApiRoulettePopupConfig,
  ApiRouletteVisualConfig,
} from "./api";

type Campaign = Pick<
  ApiRouletteCampaign,
  | "name"
  | "popup_enabled"
  | "popup_delay_seconds"
  | "popup_frequency_policy"
  | "visual_config"
  | "publication_metadata"
  | "popup_config"
>;
export function roulettePromotionConfig(
  campaign: Campaign,
): ApiRoulettePromotionConfig {
  const visual = (campaign.publication_metadata?.visual_config ??
    campaign.visual_config ??
    {}) as ApiRouletteVisualConfig;
  const saved = visual.storefront ?? {};
  const popup = (campaign.popup_config ?? campaign.publication_metadata?.popup_config ?? {}) as Partial<ApiRoulettePopupConfig>;
  const image = popup.image_url ?? saved.image_url;
  const delay = Number(
    popup.delay_seconds ?? saved.popup_delay_seconds ?? campaign.popup_delay_seconds ?? 5,
  );
  const frequency =
    saved.popup_frequency_policy ?? campaign.popup_frequency_policy;
  return {
    enabled: saved.enabled !== false,
    banner_enabled: saved.banner_enabled === true,
    image_url:
      typeof image === "string" ? image.trim() : "",
    title: popup.title?.trim() || saved.title?.trim() || campaign.name || "Roleta da Sorte",
    text:
      popup.text?.trim() || saved.text?.trim() ||
      "Gire e ganhe benefícios exclusivos para o seu próximo pedido.",
    cta_label: popup.cta_text?.trim() || saved.cta_label?.trim() || "Girar roleta",
    popup_enabled: popup.enabled ?? saved.popup_enabled ?? campaign.popup_enabled,
    popup_delay_seconds: Number.isFinite(delay)
      ? Math.max(0, Math.min(86400, delay))
      : 5,
    popup_frequency_policy:
      frequency === "every_visit" || frequency === "once_per_day"
        ? frequency
        : "once_per_session",
    target_route: "/roleta",
  };
}

export function roulettePromotionUpdate(
  campaign: ApiRouletteCampaign,
  config: ApiRoulettePromotionConfig,
) {
  // The current PUT schema does not accept status=active. Never implicitly turn a live campaign into a draft.
  if (campaign.status === "active")
    throw new Error(
      "Desative a campanha para editar sua divulgação; salve e ative novamente.",
    );
  return {
    name: campaign.name,
    status: campaign.status,
    starts_at: campaign.starts_at ?? null,
    ends_at: campaign.ends_at ?? null,
    max_spins_per_customer: campaign.max_spins_per_customer ?? null,
    popup_enabled: config.enabled && config.popup_enabled,
    popup_delay_seconds: config.popup_delay_seconds,
    popup_frequency_policy: "once_per_session",
    popup_config: {
      enabled: config.enabled && config.popup_enabled,
      image_url: config.image_url || null,
      title: config.title,
      text: config.text,
      cta_text: config.cta_label,
      delay_seconds: config.popup_delay_seconds,
      frequency_policy: "once_per_session" as const,
      target_route: "/roleta",
    },
    publication_metadata: {
      ...campaign.publication_metadata,
      visual_config: {
        ...campaign.visual_config,
        ...((campaign.publication_metadata
          ?.visual_config as ApiRouletteVisualConfig) ?? {}),
        storefront: config,
      },
    },
  };
}

export function roulettePromotionImageValid(value: string) {
  return !value || /^https?:\/\//i.test(value) || /^\/(?!\/)/.test(value);
}

export function roulettePopupStorage(
  campaignId: string,
  policy: ApiRoulettePromotionConfig["popup_frequency_policy"],
  now = new Date(),
) {
  const key = `roulette:popup:shown:${campaignId}`;
  return policy === "every_visit"
    ? null
    : {
        storage:
          policy === "once_per_day"
            ? ("localStorage" as const)
            : ("sessionStorage" as const),
        key,
        value:
          policy === "once_per_day"
            ? `${now.getFullYear()}-${now.getMonth() + 1}-${now.getDate()}`
            : "1",
      };
}
