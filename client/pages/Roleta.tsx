import { useEffect, useMemo, useState } from "react";
import { Gift, LockKeyhole, Sparkles, Ticket, RotateCw } from "lucide-react";
import { useNavigate } from "react-router-dom";
import BottomNav from "@/components/BottomNav";
import MoschettieriLogo from "@/components/MoschettieriLogo";
import { useApp } from "@/context/AppContext";
import { rouletteApi, type ApiRouletteBenefit, type ApiRoulettePrize } from "@/lib/api";

export default function Roleta() {
  const navigate = useNavigate();
  const { customer } = useApp();
  const [prizes, setPrizes] = useState<ApiRoulettePrize[]>([]);
  const [benefits, setBenefits] = useState<ApiRouletteBenefit[]>([]);
  const [spinning, setSpinning] = useState(false);
  const [result, setResult] = useState<ApiRouletteBenefit | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    rouletteApi.active().then((data) => setPrizes(data.prizes)).catch(() => setError("A roleta não está disponível no momento."));
  }, []);
  useEffect(() => {
    if (customer) rouletteApi.benefits(customer.id).then(setBenefits).catch(() => {});
  }, [customer]);

  const segmentStyle = useMemo(() => ({ "--segment-count": Math.max(prizes.length, 1) } as React.CSSProperties), [prizes.length]);
  const spin = async () => {
    if (!customer) { navigate("/conta?return=/roleta"); return; }
    setSpinning(true); setError(""); setResult(null);
    try {
      const response = await rouletteApi.spin(customer.id);
      setResult(response.benefit);
      setBenefits((current) => [response.benefit, ...current.filter((item) => item.id !== response.benefit.id)]);
    } catch (e) { setError(e instanceof Error ? e.message : "Não foi possível girar a roleta."); }
    finally { setSpinning(false); }
  };

  return <div className="min-h-screen bg-gradient-to-br from-[#07111f] to-[#101b2a] pb-28 text-cream">
    <header className="sticky top-0 z-30 flex items-center justify-center border-b border-white/10 bg-[#07111f]/95 px-4 py-4 backdrop-blur"><button onClick={() => navigate("/")}><MoschettieriLogo className="text-cream text-base" /></button></header>
    <main className="mx-auto max-w-xl px-4 py-8 text-center">
      <div className="mb-6 flex items-center justify-center gap-3 text-gold"><Gift size={28} /><h1 className="text-3xl font-black">Roleta da Sorte</h1></div>
      <p className="mb-8 text-stone">Gire e ganhe benefícios exclusivos!</p>
      <div className={`roulette-wheel mx-auto ${spinning ? "is-spinning" : ""}`} style={segmentStyle}>
        {prizes.map((prize, index) => <div key={prize.id} className="roulette-segment" style={{ "--segment-index": index } as React.CSSProperties}><span>{prize.name}</span></div>)}
        <div className="roulette-center"><Sparkles size={24} className="text-gold" /></div>
      </div>
      <button onClick={spin} disabled={spinning || prizes.length === 0} className="mt-8 flex w-full items-center justify-center gap-3 rounded-full bg-gradient-to-r from-orange-500 to-amber-400 px-6 py-4 text-xl font-black text-white shadow-lg disabled:cursor-not-allowed disabled:opacity-50"><RotateCw className={spinning ? "animate-spin" : ""} />{customer ? "GIRAR ROLETA" : "ENTRAR PARA GIRAR"}</button>
      {error && <p className="mt-4 rounded-xl border border-red-400/30 bg-red-400/10 p-3 text-sm text-red-200">{error}</p>}
      {result && <div className="mt-6 rounded-2xl border border-gold/40 bg-gold/10 p-5"><p className="text-sm text-gold">Você ganhou</p><p className="mt-1 text-2xl font-black">{result.prize_name}</p><p className="mt-2 text-sm text-stone">O benefício será aplicado no checkout ao usar este resultado.</p><button onClick={() => navigate(`/checkout?roulette_benefit_id=${encodeURIComponent(result.id)}`)} className="mt-4 rounded-full bg-gold px-5 py-2 text-sm font-black text-black">Usar no pedido</button></div>}
      {customer ? <section className="mt-8 text-left"><h2 className="mb-3 flex items-center gap-2 font-bold"><Ticket size={18} className="text-gold" />Meus benefícios</h2>{benefits.length === 0 ? <p className="text-sm text-stone">Você ainda não possui benefícios.</p> : <div className="space-y-2">{benefits.map((benefit) => <div key={benefit.id} className="rounded-xl border border-white/10 bg-white/5 p-3"><div className="flex items-center justify-between"><span className="font-semibold">{benefit.prize_name}</span><span className="text-xs uppercase text-gold">{benefit.status}</span></div><p className="mt-1 text-xs text-stone">{benefit.prize_type === "discount" ? `${benefit.discount_value}${benefit.discount_type === "percentage" ? "%" : ""} de desconto` : "Brinde no pedido"}</p></div>)}</div>}</section> : <div className="mt-6 flex items-center justify-center gap-2 text-sm text-stone"><LockKeyhole size={15} />Cadastre-se ou entre para participar.</div>}
    </main><BottomNav />
  </div>;
}
