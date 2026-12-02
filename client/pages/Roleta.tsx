import { useEffect, useMemo, useRef, useState } from "react";
import { Gift, LockKeyhole, Ticket, RotateCw } from "lucide-react";
import { useNavigate } from "react-router-dom";
import BottomNav from "@/components/BottomNav";
import MoschettieriLogo from "@/components/MoschettieriLogo";
import { useApp } from "@/context/AppContext";
import {
  rouletteApi,
  type ApiRouletteBenefit,
  type ApiRoulettePrize,
  type ApiRoulettePublicSegment,
  type ApiRouletteSpin,
} from "@/lib/api";

export default function Roleta() {
  const navigate = useNavigate();
  const { customer } = useApp();
  const [segments, setSegments] = useState<ApiRoulettePublicSegment[]>([]);
  const [benefits, setBenefits] = useState<ApiRouletteBenefit[]>([]);
  const [prizes, setPrizes] = useState<ApiRoulettePrize[]>([]);
  const [campaignId, setCampaignId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [spinning, setSpinning] = useState(false);
  const [result, setResult] = useState<ApiRouletteBenefit | null>(null);
  const [outcome, setOutcome] = useState<"try_again" | "no_prize" | null>(null);
  const [rotation, setRotation] = useState(0);
  const [error, setError] = useState("");
  const busy = useRef(false);
  const mounted = useRef(true);
  const currentCustomer = useRef(customer?.id);
  currentCustomer.current = customer?.id;
  const pendingKey = useRef<{
    customerId: string;
    campaignId: string;
    key: string;
  } | null>(null);
  const pendingResult = useRef<{
    customerId: string;
    response: ApiRouletteSpin;
  } | null>(null);
  const animationTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    let cancelled = false;
    mounted.current = true;
    rouletteApi
      .active()
      .then((data) => {
        if (cancelled) return;
        setCampaignId(data.id);
        setPrizes(data.prizes ?? []);
        setSegments(
          [...(data.segments ?? [])]
            .filter((segment) => segment.active !== false)
            .sort((a, b) => a.position - b.position),
        );
      })
      .catch(() => {
        if (!cancelled) setError("A roleta não está disponível no momento.");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
      mounted.current = false;
      if (animationTimer.current !== null) clearTimeout(animationTimer.current);
    };
  }, []);
  useEffect(() => {
    let cancelled = false;
    setBenefits([]);
    setResult(null);
    setOutcome(null);
    pendingResult.current = null;
    pendingKey.current = null;
    busy.current = false;
    setSpinning(false);
    if (animationTimer.current !== null) clearTimeout(animationTimer.current);
    if (customer)
      rouletteApi
        .benefits(customer.id)
        .then((items) => {
          if (!cancelled)
            setBenefits((current) => [
              ...current,
              ...items.filter(
                (item) => !current.some((existing) => existing.id === item.id),
              ),
            ]);
        })
        .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [customer?.id]);
  const wheelStyle = useMemo(() => {
    const count = Math.max(segments.length, 1);
    const angle = 360 / count;
    const colors = segments.map(
      (segment, index) =>
        `${typeof segment.display_config?.color === "string" ? segment.display_config.color : index % 2 === 0 ? "#f59e0b" : "#17212d"} ${index * angle}deg ${(index + 1) * angle}deg`,
    );
    return {
      "--segment-count": count,
      ...(colors.length
        ? {
            background: `conic-gradient(from ${-angle / 2}deg, ${colors.join(", ")})`,
          }
        : {}),
      transform: `rotate(${rotation}deg)`,
      transition: spinning
        ? "transform var(--roulette-spin-duration) var(--roulette-spin-easing)"
        : "none",
    } as React.CSSProperties;
  }, [segments, rotation, spinning]);
  const finishSpin = () => {
    const pending = pendingResult.current;
    if (!pending) return;
    pendingResult.current = null;
    if (animationTimer.current !== null) clearTimeout(animationTimer.current);
    if (pending.customerId === currentCustomer.current) {
      const benefit =
        pending.response.outcome_type === "prize"
          ? pending.response.benefit
          : null;
      if (benefit) {
        setResult(benefit);
        setBenefits((current) => [
          benefit,
          ...current.filter((item) => item.id !== benefit.id),
        ]);
      } else {
        setOutcome(
          pending.response.outcome_type === "try_again"
            ? "try_again"
            : "no_prize",
        );
      }
    }
    busy.current = false;
    setSpinning(false);
  };
  const spin = async () => {
    if (!customer) {
      navigate("/conta?return=/roleta");
      return;
    }
    if (busy.current || loading || !campaignId || segments.length === 0) return;
    const customerId = customer.id;
    busy.current = true;
    setSpinning(true);
    setError("");
    setResult(null);
    setOutcome(null);
    let attempt = pendingKey.current;
    try {
      // A retry after an uncertain response must recover the same spin.
      if (
        !pendingKey.current ||
        pendingKey.current.customerId !== customerId ||
        pendingKey.current.campaignId !== campaignId
      ) {
        pendingKey.current = {
          customerId,
          campaignId,
          key: crypto.randomUUID(),
        };
      }
      attempt = pendingKey.current;
      const response = await rouletteApi.spin(
        customerId,
        attempt.key,
        campaignId,
      );
      if (
        !mounted.current ||
        pendingKey.current !== attempt ||
        currentCustomer.current !== customerId
      )
        return;
      const index = segments.findIndex(
        (segment) =>
          segment.id === response.segment_id &&
          segment.position === response.segment_position &&
          segment.segment_type === response.outcome_type,
      );
      if (index < 0)
        throw new Error(
          "A configuração da roleta mudou. Atualize a página para consultar o resultado.",
        );
      if (response.outcome_type === "prize" && !response.benefit?.id)
        throw new Error(
          "O benefício deste giro não foi confirmado. Tente consultar o resultado novamente.",
        );
      pendingKey.current = null;
      pendingResult.current = { customerId, response };
      // Published positions identify segments; their sorted visual index determines the angle.
      const target = (360 - (index * 360) / segments.length) % 360;
      setRotation(
        (previous) =>
          previous + 2160 + ((target - (previous % 360) + 360) % 360),
      );
      if (window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches) {
        finishSpin();
      } else {
        // Also settle in background tabs where transitionend may not fire.
        animationTimer.current = setTimeout(finishSpin, 5800);
      }
    } catch (e) {
      if (
        !mounted.current ||
        currentCustomer.current !== customerId ||
        pendingKey.current !== attempt
      )
        return;
      setError(
        e instanceof Error ? e.message : "Não foi possível girar a roleta.",
      );
      busy.current = false;
      setSpinning(false);
    }
  };
  return (
    <div className="min-h-screen bg-gradient-to-br from-[#07111f] to-[#101b2a] pb-28 text-cream">
      <header className="sticky top-0 z-30 flex items-center justify-center border-b border-white/10 bg-[#07111f]/95 px-4 py-4 backdrop-blur">
        <button onClick={() => navigate("/")}>
          <MoschettieriLogo className="text-cream text-base" />
        </button>
      </header>
      <main className="mx-auto max-w-xl px-4 py-8 text-center">
        <div className="mb-6 flex items-center justify-center gap-3 text-gold">
          <Gift size={28} />
          <h1 className="text-3xl font-black">Roleta da Sorte</h1>
        </div>
        <p className="mb-8 text-stone">Gire e ganhe benefícios exclusivos!</p>
        <div
          className="roulette-shell"
          style={
            {
              "--segment-count": Math.max(segments.length, 1),
            } as React.CSSProperties
          }
        >
          <div aria-hidden="true" className="roulette-pointer" />
          <div
            className="roulette-wheel mx-auto"
            style={wheelStyle}
            aria-label="Roleta de prêmios"
            aria-busy={spinning}
            onTransitionEnd={(event) => {
              if (
                event.target === event.currentTarget &&
                event.propertyName === "transform"
              )
                finishSpin();
            }}
          >
            <svg
              className="roulette-dividers"
              viewBox="0 0 100 100"
              aria-hidden="true"
            >
              {segments.length > 1 &&
                segments.map((segment, index) => {
                  const angle = ((index - 0.5) * 2 * Math.PI) / segments.length;
                  return (
                    <line
                      key={segment.id}
                      x1="50"
                      y1="50"
                      x2={50 + 50 * Math.sin(angle)}
                      y2={50 - 50 * Math.cos(angle)}
                      stroke="#ffe2a2"
                      strokeWidth="1.5"
                      vectorEffect="non-scaling-stroke"
                    />
                  );
                })}
            </svg>
            {segments.map((segment, index) => (
              <div
                key={segment.id}
                className="roulette-segment"
                data-segment-position={segment.position}
                style={{ "--segment-index": index } as React.CSSProperties}
              >
                <span className="roulette-segment-label">
                  {typeof segment.display_config?.icon === "string" && (
                    <span className="roulette-segment-icon" aria-hidden="true">
                      {segment.display_config.icon}
                    </span>
                  )}
                  {typeof segment.display_config?.label === "string" &&
                  segment.display_config.label.trim()
                    ? segment.display_config.label
                    : segment.segment_type === "try_again"
                      ? "Tente novamente"
                      : segment.segment_type === "no_prize"
                        ? "Não ganhou"
                        : (prizes.find((prize) => prize.id === segment.prize_id)
                            ?.name ?? "Prêmio")}
                </span>
              </div>
            ))}
          </div>
          <div className="roulette-center">
            <MoschettieriLogo className="roulette-brand" />
          </div>
        </div>
        {loading ? (
          <p className="mt-4 text-sm text-stone" role="status">
            Carregando roleta...
          </p>
        ) : segments.length === 0 && !error ? (
          <p className="mt-4 text-sm text-stone" role="status">
            Nenhum segmento publicado disponível.
          </p>
        ) : null}
        <button
          onClick={spin}
          disabled={loading || spinning || segments.length === 0}
          className="mt-8 flex w-full items-center justify-center gap-3 rounded-full bg-gradient-to-r from-orange-500 to-amber-400 px-6 py-4 text-xl font-black text-white shadow-lg disabled:cursor-not-allowed disabled:opacity-50"
        >
          <RotateCw className={spinning ? "animate-spin" : ""} />
          {spinning
            ? "GIRANDO..."
            : customer
              ? "GIRAR ROLETA"
              : "ENTRAR PARA GIRAR"}
        </button>
        {error && (
          <p className="mt-4 rounded-xl border border-red-400/30 bg-red-400/10 p-3 text-sm text-red-200">
            {error}
          </p>
        )}
        {result && (
          <div className="mt-6 rounded-2xl border border-gold/40 bg-gold/10 p-5">
            <p className="text-sm text-gold">Você ganhou</p>
            <p className="mt-1 text-2xl font-black">{result.prize_name}</p>
            <p className="mt-2 text-sm text-stone">
              O benefício será aplicado no checkout ao usar este resultado.
            </p>
            <button
              onClick={() =>
                navigate(
                  `/checkout?roulette_benefit_id=${encodeURIComponent(result.id)}`,
                )
              }
              className="mt-4 rounded-full bg-gold px-5 py-2 text-sm font-black text-black"
            >
              Usar no pedido
            </button>
          </div>
        )}
        {outcome && (
          <div className="mt-6 rounded-2xl border border-white/15 bg-white/5 p-5">
            <p className="text-2xl font-black">
              {outcome === "try_again"
                ? "Tente novamente!"
                : "Não foi dessa vez"}
            </p>
            <p className="mt-2 text-sm text-stone">
              Nenhum benefício foi gerado neste giro.
            </p>
          </div>
        )}
        {customer ? (
          <section className="mt-8 text-left">
            <h2 className="mb-3 flex items-center gap-2 font-bold">
              <Ticket size={18} className="text-gold" />
              Meus benefícios
            </h2>
            {benefits.length === 0 ? (
              <p className="text-sm text-stone">
                Você ainda não possui benefícios.
              </p>
            ) : (
              <div className="space-y-2">
                {benefits.map((benefit) => (
                  <div
                    key={benefit.id}
                    className="rounded-xl border border-white/10 bg-white/5 p-3"
                  >
                    <div className="flex items-center justify-between">
                      <span className="font-semibold">
                        {benefit.prize_name}
                      </span>
                      <span className="text-xs uppercase text-gold">
                        {benefit.status}
                      </span>
                    </div>
                    <p className="mt-1 text-xs text-stone">
                      {benefit.prize_type === "discount"
                        ? `${benefit.discount_value}${benefit.discount_type === "percentage" ? "%" : " de desconto"}`
                        : "Brinde no pedido"}
                    </p>
                  </div>
                ))}
              </div>
            )}
          </section>
        ) : (
          <div className="mt-6 flex items-center justify-center gap-2 text-sm text-stone">
            <LockKeyhole size={15} />
            Cadastre-se ou entre para participar.
          </div>
        )}
      </main>
      <BottomNav />
    </div>
  );
}
