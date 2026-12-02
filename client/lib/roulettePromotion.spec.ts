import { describe, expect, it } from "vitest";
import type { ApiRouletteCampaign } from "./api";
import {
  roulettePopupStorage,
  roulettePromotionConfig,
  roulettePromotionImageValid,
  roulettePromotionUpdate,
} from "./roulettePromotion";

const campaign: ApiRouletteCampaign = {
  id: "roulette-a",
  name: "Roleta da Sorte",
  status: "paused",
  popup_enabled: true,
  popup_delay_seconds: 5,
  popup_frequency_policy: "once_per_session",
  max_spins_per_customer: 2,
  prizes: [],
};
describe("roulette storefront configuration", () => {
  it("reads canonical popup content returned by the public endpoint", () => {
    expect(roulettePromotionConfig({ ...campaign, popup_config: { enabled: true, image_url: "/uploads/public.webp", title: "Título público", text: "Texto público", cta_text: "Participar", delay_seconds: 12, frequency_policy: "once_per_session", target_route: "/roleta" } })).toMatchObject({ title: "Título público", text: "Texto público", image_url: "/uploads/public.webp", cta_label: "Participar", popup_delay_seconds: 12, popup_enabled: true });
  });
  it("sends the canonical popup payload without mixing in visual-only fields", () => {
    const update = roulettePromotionUpdate(campaign, roulettePromotionConfig(campaign));
    expect(update.popup_config).toEqual({ enabled: true, image_url: null, title: campaign.name, text: "Gire e ganhe benefícios exclusivos para o seu próximo pedido.", cta_text: "Girar roleta", delay_seconds: 5, frequency_policy: "once_per_session", target_route: "/roleta" });
  });
  it("preserves legacy popup behavior without enabling a banner implicitly", () => {
    expect(roulettePromotionConfig(campaign)).toMatchObject({
      enabled: true,
      banner_enabled: false,
      title: campaign.name,
      popup_enabled: true,
      popup_delay_seconds: 5,
      popup_frequency_policy: "once_per_session",
    });
  });
  it("consumes configured content and both independently enabled surfaces", () => {
    expect(
      roulettePromotionConfig({
        ...campaign,
        visual_config: {
          storefront: {
            title: "Ganhe prêmios",
            text: "Participe hoje",
            cta_label: "Jogar",
            image_url: "/uploads/banner.webp",
            banner_enabled: true,
            popup_enabled: false,
            popup_frequency_policy: "once_per_day",
            popup_delay_seconds: 10,
          },
        },
      }),
    ).toMatchObject({
      title: "Ganhe prêmios",
      text: "Participe hoje",
      cta_label: "Jogar",
      image_url: "/uploads/banner.webp",
      banner_enabled: true,
      popup_enabled: false,
      popup_frequency_policy: "once_per_day",
      popup_delay_seconds: 10,
    });
  });
  it("uses draft metadata when the administrator changes a campaign", () => {
    expect(
      roulettePromotionConfig({
        ...campaign,
        visual_config: { storefront: { title: "Publicado" } },
        publication_metadata: {
          visual_config: { storefront: { title: "Rascunho", enabled: false } },
        },
      }),
    ).toMatchObject({ title: "Rascunho", enabled: false });
  });
  it("sanitizes delay and unknown frequency values", () => {
    expect(
      roulettePromotionConfig({
        ...campaign,
        popup_delay_seconds: -3,
        popup_frequency_policy: "unsupported",
      }),
    ).toMatchObject({
      popup_delay_seconds: 0,
      popup_frequency_policy: "once_per_session",
    });
    expect(
      roulettePromotionConfig({ ...campaign, popup_delay_seconds: Infinity })
        .popup_delay_seconds,
    ).toBe(5);
  });
  it("sends required campaign fields and preserves unrelated publication and wheel appearance metadata", () => {
    const original = {
      ...campaign,
      publication_metadata: {
        audit: "keep",
        visual_config: { title: "Wheel title", accent: "#ff8800" },
      },
    };
    const config = {
      ...roulettePromotionConfig(original),
      banner_enabled: true,
      popup_frequency_policy: "every_visit" as const,
    };
    expect(roulettePromotionUpdate(original, config)).toMatchObject({
      name: campaign.name,
      status: "paused",
      max_spins_per_customer: 2,
      popup_frequency_policy: "once_per_session",
      publication_metadata: {
        audit: "keep",
        visual_config: {
          title: "Wheel title",
          accent: "#ff8800",
          storefront: config,
        },
      },
    });
    expect(original.publication_metadata.visual_config).not.toHaveProperty(
      "storefront",
    );
  });
  it("refuses to reset a live campaign implicitly with the current PUT schema", () => {
    expect(() =>
      roulettePromotionUpdate(
        { ...campaign, status: "active" },
        roulettePromotionConfig(campaign),
      ),
    ).toThrow("Desative");
  });
  it("separates campaign keys and daily/session scopes, with no stored suppression for every visit", () => {
    expect(roulettePopupStorage("a", "once_per_session")).toEqual({
      storage: "sessionStorage",
      key: "roulette:popup:shown:a",
      value: "1",
    });
    expect(
      roulettePopupStorage("a", "once_per_day", new Date(2026, 11, 2)),
    ).toEqual({
      storage: "localStorage",
      key: "roulette:popup:shown:a",
      value: "2026-12-2",
    });
    expect(roulettePopupStorage("b", "once_per_day")?.key).not.toBe(
      roulettePopupStorage("a", "once_per_day")?.key,
    );
    expect(roulettePopupStorage("a", "every_visit")).toBeNull();
  });
  it("accepts uploaded paths and web URLs while rejecting executable or unrelated URL schemes", () => {
    for (const value of [
      "",
      "/uploads/banner.webp",
      "https://cdn.example/banner.png",
    ])
      expect(roulettePromotionImageValid(value)).toBe(true);
    for (const value of [
      "javascript:alert(1)",
      "file:///banner.png",
      "//external.test/banner.png",
    ])
      expect(roulettePromotionImageValid(value)).toBe(false);
  });
});
