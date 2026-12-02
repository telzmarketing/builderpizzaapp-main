import { useEffect, useState } from "react";
import { Gift, Loader2, Plus, RefreshCw, Rocket } from "lucide-react";
import AdminSidebar from "@/components/AdminSidebar";
import AdminTopActions from "@/components/admin/AdminTopActions";
import { rouletteApi, type ApiRouletteCampaign } from "@/lib/api";

export default function MarketingRoulette() {
  const [campaigns, setCampaigns] = useState<ApiRouletteCampaign[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [name, setName] = useState("Roleta da Sorte");
  const [delay, setDelay] = useState(5);
  const [maxSpins, setMaxSpins] = useState(2);

  const load = () => {
    setLoading(true); setError("");
    rouletteApi.adminList().then(setCampaigns).catch((e) => setError(e instanceof Error ? e.message : "Não foi possível carregar as campanhas.")).finally(() => setLoading(false));
  };
  useEffect(load, []);
  const create = async () => {
    setSaving(true); setError("");
    try { await rouletteApi.adminCreate({ name, popup_enabled: true, popup_delay_seconds: delay, max_spins_per_customer: maxSpins || null }); setName("Roleta da Sorte"); load(); }
    catch (e) { setError(e instanceof Error ? e.message : "Não foi possível criar a campanha."); }
    finally { setSaving(false); }
  };
  const publish = async (id: string) => {
    setSaving(true); setError("");
    try { await rouletteApi.adminPublish(id); load(); } catch (e) { setError(e instanceof Error ? e.message : "Não foi possível publicar a campanha."); } finally { setSaving(false); }
  };

  return <div className="flex min-h-screen flex-col bg-surface-00 md:flex-row"><AdminSidebar /><main className="flex-1 space-y-6 overflow-y-auto p-6">
    <header className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center"><div><p className="mb-1 text-xs font-semibold uppercase tracking-widest text-gold">Marketing</p><h1 className="text-2xl font-bold text-cream">Roleta da Sorte</h1><p className="mt-1 text-sm text-stone">Configure campanhas e publique os prêmios da loja.</p></div><div className="flex items-center gap-2"><button onClick={load} className="rounded-xl border border-surface-03 bg-surface-02 p-2 text-stone hover:text-cream"><RefreshCw size={16} /></button><AdminTopActions /></div></header>
    <section className="rounded-2xl border border-surface-03 bg-surface-02 p-5"><div className="mb-4 flex items-center gap-2"><Gift className="text-gold" size={20} /><h2 className="font-bold text-cream">Nova campanha</h2></div><div className="grid gap-4 md:grid-cols-[1fr_150px_150px_auto] md:items-end"><label className="text-xs text-stone">Nome<input value={name} onChange={(e) => setName(e.target.value)} className="mt-1 w-full rounded-xl border border-surface-03 bg-surface-01 px-3 py-2 text-sm text-cream outline-none focus:border-gold" /></label><label className="text-xs text-stone">Popup (segundos)<input type="number" min={0} max={86400} value={delay} onChange={(e) => setDelay(Number(e.target.value))} className="mt-1 w-full rounded-xl border border-surface-03 bg-surface-01 px-3 py-2 text-sm text-cream outline-none focus:border-gold" /></label><label className="text-xs text-stone">Jogadas por cliente<input type="number" min={1} value={maxSpins} onChange={(e) => setMaxSpins(Number(e.target.value))} className="mt-1 w-full rounded-xl border border-surface-03 bg-surface-01 px-3 py-2 text-sm text-cream outline-none focus:border-gold" /></label><button disabled={saving || !name.trim()} onClick={create} className="flex items-center justify-center gap-2 rounded-xl bg-gold px-4 py-2 text-sm font-bold text-black disabled:opacity-50"><Plus size={16} />Criar</button></div></section>
    {error && <p className="rounded-xl border border-red-500/30 bg-red-500/10 p-3 text-sm text-red-200">{error}</p>}
    {loading ? <div className="flex h-40 items-center justify-center"><Loader2 className="animate-spin text-gold" /></div> : <div className="space-y-4">{campaigns.length === 0 && <p className="rounded-2xl border border-surface-03 bg-surface-02 p-6 text-center text-stone">Nenhuma campanha cadastrada.</p>}{campaigns.map((campaign) => <article key={campaign.id} className="rounded-2xl border border-surface-03 bg-surface-02 p-5"><div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-start"><div><div className="flex items-center gap-3"><h2 className="font-bold text-cream">{campaign.name}</h2><span className={`rounded-full px-2 py-1 text-[11px] font-bold uppercase ${campaign.status === "active" ? "bg-emerald-500/20 text-emerald-300" : "bg-surface-03 text-stone"}`}>{campaign.status}</span></div><p className="mt-2 text-sm text-stone">Popup em {campaign.popup_delay_seconds}s · {campaign.max_spins_per_customer ?? "Sem limite"} jogadas por cliente · {campaign.prizes.length} prêmio(s)</p></div>{campaign.status !== "active" && <button disabled={saving || campaign.prizes.length === 0} onClick={() => publish(campaign.id)} className="flex items-center justify-center gap-2 rounded-xl border border-gold/40 px-3 py-2 text-sm font-bold text-gold disabled:opacity-40"><Rocket size={15} />Publicar</button>}</div><div className="mt-4 grid gap-2 md:grid-cols-2">{campaign.prizes.map((prize) => <div key={prize.id} className="rounded-xl border border-surface-03 bg-surface-01 p-3 text-sm"><div className="flex justify-between gap-3"><span className="font-semibold text-cream">{prize.name}</span><span className="text-gold">peso {prize.probability_weight ?? "—"}</span></div><p className="mt-1 text-xs text-stone">{prize.prize_type === "discount" ? `${prize.discount_value}${prize.discount_type === "percentage" ? "%" : " de desconto"}` : "Brinde de produto"}</p></div>)}</div></article>)}</div>}
  </main></div>;
}
