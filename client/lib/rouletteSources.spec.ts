import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { rouletteApi } from "./api";

const storage = () => {
  const values = new Map<string, string>();
  return { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => values.set(key, value), removeItem: (key: string) => values.delete(key) };
};
beforeEach(() => {
  const local = storage(); local.setItem("admin_token", "marketing-only-token");
  vi.stubGlobal("localStorage", local); vi.stubGlobal("sessionStorage", storage());
  vi.stubGlobal("window", { location: { pathname: "/painel/marketing/roleta", replace: vi.fn() } });
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });
describe("roulette prize source lookup", () => {
  it("loads both catalogs from the marketing-authorized route using the admin token", async () => {
    const data = { gifts: [{ id: "gift", name: "Pizza", active: true, product_type: "brinde" }], coupons: [{ id: "coupon", code: "PIZZA10" }] };
    const fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify(data), { headers: { "Content-Type": "application/json" } }));
    vi.stubGlobal("fetch", fetch);
    expect(await rouletteApi.adminPrizeSources()).toEqual(data);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls[0][0]).toMatch(/\/roulette\/admin\/prize-sources$/);
    expect(new Headers(fetch.mock.calls[0][1].headers).get("Authorization")).toBe("Bearer marketing-only-token");
  });
  it("preserves an authorization error instead of disguising it as empty catalogs", async () => {
    const fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({ detail: "Permissão de Marketing necessária" }), { status: 403, headers: { "Content-Type": "application/json" } }));
    vi.stubGlobal("fetch", fetch);
    await expect(rouletteApi.adminPrizeSources()).rejects.toMatchObject({ status: 403, message: "Permissão de Marketing necessária" });
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
