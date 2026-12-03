import { useEffect, useMemo, useRef, useState } from "react";
import {
  Check,
  ChevronDown,
  ChevronUp,
  Eye,
  Gift,
  GripVertical,
  Loader2,
  Play,
  Plus,
  Power,
  RefreshCw,
  Save,
  Settings2,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import AdminSidebar from "@/components/AdminSidebar";
import AdminTopActions from "@/components/admin/AdminTopActions";
import MoschettieriLogo from "@/components/MoschettieriLogo";
import ImageUpload from "@/components/admin/ImageUpload";
import { roulettePromotionConfig, roulettePromotionImageValid, roulettePromotionUpdate } from "@/lib/roulettePromotion";
import {
  rouletteApi,
  type ApiCoupon,
  type ApiRouletteGiftSource,
  type ApiRouletteCampaign,
  type ApiRouletteMetrics,
  type ApiRoulettePrize,
  type ApiRouletteSegment,
} from "@/lib/api";

type SegmentType = "prize" | "try_again" | "no_prize";
type Tab = "campaign" | "editor" | "appearance" | "preview" | "storefront";
type Segment = {
  id: string;
  position: number;
  type: SegmentType;
  label: string;
  prizeId?: string;
  weight: number;
  active: boolean;
  color: string;
  icon: string;
};
type PrizeForm = {
  name: string;
  prize_type: "product_gift" | "discount" | "coupon";
  product_id: string;
  coupon_id: string;
  quantity: number;
  probability_weight: number;
  max_uses: string;
  max_uses_per_customer: string;
  expires_in_days: string;
  discount_type: "percentage" | "fixed";
  discount_value: string;
  active: boolean;
};
const colors = [
  "#f28c00",
  "#111c2a",
  "#ffad18",
  "#182536",
  "#e67b00",
  "#0d1724",
  "#ffc34a",
  "#162131",
];
const field =
  "mt-1 w-full rounded-xl border border-surface-03 bg-surface-01 px-3 py-2 text-sm text-cream outline-none focus:border-gold";
const label = "text-xs text-stone";
const emptyPrize = (): PrizeForm => ({
  name: "",
  prize_type: "product_gift",
  product_id: "",
  coupon_id: "",
  quantity: 1,
  probability_weight: 1,
  max_uses: "",
  max_uses_per_customer: "",
  expires_in_days: "",
  discount_type: "percentage",
  discount_value: "",
  active: true,
});
const segmentName: Record<SegmentType, string> = {
  prize: "Prêmio",
  try_again: "Tente novamente",
  no_prize: "Não ganhou",
};
function makeSegments(prizes: ApiRoulettePrize[]): Segment[] {
  return prizes.length
    ? prizes.map((p, i) => ({
        id: `local-prize-${p.id}`,
        position: i,
        type: "prize",
        label: p.name,
        prizeId: p.id,
        weight: Number(p.probability_weight || 1),
        active: p.active,
        color: colors[i % colors.length],
        icon: p.prize_type === "product_gift" ? "🎁" : "%",
      }))
    : [
        {
          id: "local-empty-0",
          position: 0,
          type: "no_prize",
          label: "Não ganhou",
          weight: 1,
          active: true,
          color: colors[1],
          icon: "•",
        },
      ];
}
function couponUnavailableReason(coupon: ApiCoupon): string | null {
  if (!coupon.active) return "inativo";
  if (coupon.free_shipping || coupon.gift_enabled)
    return "frete ou brinde: use no módulo Cupons";
  if (
    !(Number(coupon.discount_value) > 0) ||
    (coupon.coupon_type === "percentage" && Number(coupon.discount_value) > 100)
  )
    return "desconto inválido";
  if (
    coupon.max_uses !== null &&
    coupon.max_uses !== undefined &&
    coupon.used_count >= coupon.max_uses
  )
    return "limite atingido";
  const now = Date.now();
  if (coupon.starts_at && new Date(coupon.starts_at).getTime() > now)
    return "ainda não iniciou";
  if (
    (coupon.ends_at && new Date(coupon.ends_at).getTime() <= now) ||
    (coupon.expiry_date &&
      coupon.expiry_date < new Date().toISOString().slice(0, 10))
  )
    return "expirado";
  return null;
}

function payload(form: PrizeForm, initial?: ApiRoulettePrize) {
  const configuration = { ...initial?.configuration_snapshot };
  delete configuration.coupon_id;
  delete configuration.coupon_code;
  delete configuration.coupon_snapshot;
  return {
    name: form.name.trim(),
    prize_type: form.prize_type,
    quantity: form.prize_type === "product_gift" ? Number(form.quantity) : 1,
    probability_weight: Number(form.probability_weight),
    active: form.active,
    max_uses: form.max_uses ? Number(form.max_uses) : null,
    max_uses_per_customer: form.max_uses_per_customer
      ? Number(form.max_uses_per_customer)
      : null,
    expires_in_days: form.expires_in_days ? Number(form.expires_in_days) : null,
    product_id:
      form.prize_type === "product_gift" ? form.product_id.trim() : null,
    coupon_id: form.prize_type === "coupon" ? form.coupon_id : null,
    discount_type: form.prize_type === "discount" ? form.discount_type : null,
    discount_value:
      form.prize_type === "discount" ? Number(form.discount_value) : null,
    eligibility_snapshot: initial?.eligibility_snapshot ?? {},
    configuration_snapshot: {
      ...configuration,
      source_type:
        form.prize_type === "product_gift" ? "gift" : form.prize_type,
    },
  };
}

function PrizeEditor({
  campaignId,
  products,
  coupons,
  sourcesLoading,
  sourceError,
  initial,
  onSaved,
  onCancel,
}: {
  campaignId: string;
  products: ApiRouletteGiftSource[];
  coupons: ApiCoupon[];
  sourcesLoading: boolean;
  sourceError: string;
  initial?: ApiRoulettePrize;
  onSaved: () => void;
  onCancel: () => void;
}) {
  const [form, setForm] = useState<PrizeForm>(() =>
    initial
      ? {
          name: initial.name,
          prize_type: initial.prize_type,
          product_id: initial.product_id || "",
          coupon_id:
            initial.coupon_id ||
            (initial.prize_type === "coupon" &&
            typeof initial.configuration_snapshot?.coupon_id === "string"
              ? initial.configuration_snapshot.coupon_id
              : ""),
          quantity: initial.quantity,
          probability_weight: Number(initial.probability_weight || 1),
          max_uses: initial.max_uses?.toString() || "",
          max_uses_per_customer:
            initial.max_uses_per_customer?.toString() || "",
          expires_in_days: initial.expires_in_days?.toString() || "",
          discount_type: initial.discount_type || "percentage",
          discount_value: initial.discount_value?.toString() || "",
          active: initial.active,
        }
      : emptyPrize(),
  );
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const selectedCoupon = coupons.find((coupon) => coupon.id === form.coupon_id);
  const set = <K extends keyof PrizeForm>(key: K, value: PrizeForm[K]) =>
    setForm((current) => ({ ...current, [key]: value }));
  const save = async () => {
    setError("");
    if (!form.name.trim() || form.quantity < 1 || form.probability_weight <= 0)
      return setError("Informe nome, quantidade e peso válidos.");
    if (form.prize_type === "product_gift" && !form.product_id)
      return setError("Selecione o produto do brinde.");
    if (
      form.prize_type === "coupon" &&
      (!selectedCoupon || couponUnavailableReason(selectedCoupon))
    )
      return setError("Selecione um cupom de desconto disponível.");
    if (
      form.prize_type === "discount" &&
      (!Number.isFinite(Number(form.discount_value)) ||
        !(Number(form.discount_value) > 0) ||
        (form.discount_type === "percentage" &&
          Number(form.discount_value) > 100))
    )
      return setError("Informe um desconto válido.");
    setSaving(true);
    try {
      if (initial)
        await rouletteApi.adminUpdatePrize(initial.id, payload(form, initial));
      else await rouletteApi.adminCreatePrize(campaignId, payload(form));
      onSaved();
    } catch (e) {
      setError(
        e instanceof Error ? e.message : "Não foi possível salvar o prêmio.",
      );
    } finally {
      setSaving(false);
    }
  };
  return (
    <div className="mt-4 rounded-2xl border border-gold/30 bg-surface-01 p-4">
      <div className="mb-3 flex justify-between">
        <h3 className="font-bold text-cream">
          {initial ? "Editar prêmio" : "Adicionar prêmio"}
        </h3>
        <button onClick={onCancel}>
          <X size={17} />
        </button>
      </div>
      <div className="grid gap-3 md:grid-cols-2 lg:grid-cols-4">
        <label className={`${label} lg:col-span-2`}>
          Nome
          <input
            className={field}
            value={form.name}
            onChange={(e) => set("name", e.target.value)}
          />
        </label>
        <label className={label}>
          Origem do prêmio
          <select
            className={field}
            value={form.prize_type}
            onChange={(e) =>
              setForm((current) => ({
                ...current,
                prize_type: e.target.value as PrizeForm["prize_type"],
                coupon_id: "",
                product_id: "",
                quantity: 1,
                discount_type: "percentage",
                discount_value: "",
              }))
            }
          >
            <option value="product_gift">Brinde</option>
            <option value="coupon">Cupom cadastrado</option>
            <option value="discount">Desconto manual</option>
          </select>
        </label>
        {form.prize_type === "product_gift" && (
          <label className={label}>
            Quantidade
            <input
              className={field}
              type="number"
              min={1}
              value={form.quantity}
              onChange={(e) => set("quantity", Number(e.target.value))}
            />
          </label>
        )}
        {form.prize_type === "product_gift" ? (
          <label className={`${label} lg:col-span-2`}>
            Produto
            <select
              className={field}
              value={form.product_id}
              disabled={sourcesLoading}
              onChange={(e) => {
                const product = products.find(
                  (item) => item.id === e.target.value,
                );
                setForm((current) => ({
                  ...current,
                  product_id: e.target.value,
                  name: current.name || product?.name || "",
                }));
              }}
            >
              <option value="">Selecione um brinde</option>
              {form.product_id &&
                !products.some((product) => product.id === form.product_id) && (
                  <option value={form.product_id}>
                    Brinde atual ({form.product_id})
                  </option>
                )}
              {products.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
            {!sourcesLoading && products.length === 0 && (
              <span className="mt-2 block">
                Nenhum brinde disponível no catálogo.
              </span>
            )}
          </label>
        ) : form.prize_type === "coupon" ? (
          <>
            <label className={`${label} lg:col-span-2`}>
              Cupom de origem
              <select
                className={field}
                value={form.coupon_id}
                disabled={sourcesLoading}
                onChange={(event) => {
                  const coupon = coupons.find(
                    (item) => item.id === event.target.value,
                  );
                  setForm((current) => ({
                    ...current,
                    coupon_id: event.target.value,
                    name:
                      current.name || coupon?.description || coupon?.code || "",
                  }));
                }}
              >
                <option value="">Selecione um cupom</option>
                {form.coupon_id &&
                  !coupons.some((coupon) => coupon.id === form.coupon_id) && (
                    <option value={form.coupon_id}>
                      Cupom de origem indisponível
                    </option>
                  )}
                {coupons.map((coupon) => (
                  <option
                    key={coupon.id}
                    value={coupon.id}
                    disabled={Boolean(couponUnavailableReason(coupon))}
                  >
                    {coupon.code} —{" "}
                    {coupon.coupon_type === "percentage"
                      ? `${coupon.discount_value}%`
                      : `R$ ${Number(coupon.discount_value).toFixed(2)}`}
                    {couponUnavailableReason(coupon)
                      ? ` (${couponUnavailableReason(coupon)})`
                      : ""}
                  </option>
                ))}
              </select>
              <span className="mt-2 block">
                Vincula o cupom cadastrado. Pedido mínimo, validade e limites de
                uso são verificados pelo servidor no resgate. Frete grátis e
                brindes de cupom não estão disponíveis nesta integração.
              </span>
              {selectedCoupon && (
                <span className="mt-2 block rounded-xl border border-surface-03 p-3 text-cream">
                  {selectedCoupon.coupon_type === "percentage"
                    ? `${selectedCoupon.discount_value}% de desconto`
                    : `R$ ${Number(selectedCoupon.discount_value).toFixed(2)} de desconto`}{" "}
                  · Pedido mínimo: R${" "}
                  {Number(selectedCoupon.min_order_value || 0).toFixed(2)}
                </span>
              )}
            </label>
          </>
        ) : (
          <>
            <label className={label}>
              Tipo de desconto
              <select
                className={field}
                value={form.discount_type}
                onChange={(e) =>
                  set(
                    "discount_type",
                    e.target.value as PrizeForm["discount_type"],
                  )
                }
              >
                <option value="percentage">Percentual (%)</option>
                <option value="fixed">Valor fixo (R$)</option>
              </select>
            </label>
            <label className={label}>
              Valor
              <input
                className={field}
                type="number"
                min={0.01}
                step="0.01"
                value={form.discount_value}
                onChange={(e) => set("discount_value", e.target.value)}
              />
            </label>
          </>
        )}
        <label className={label}>
          Peso
          <input
            className={field}
            type="number"
            min={0.000001}
            step="0.1"
            value={form.probability_weight}
            onChange={(e) => set("probability_weight", Number(e.target.value))}
          />
        </label>
        <label className={label}>
          Limite total
          <input
            className={field}
            type="number"
            min={1}
            value={form.max_uses}
            onChange={(e) => set("max_uses", e.target.value)}
            placeholder="Sem limite"
          />
        </label>
        <label className={label}>
          Limite/cliente
          <input
            className={field}
            type="number"
            min={1}
            value={form.max_uses_per_customer}
            onChange={(e) => set("max_uses_per_customer", e.target.value)}
            placeholder="Sem limite"
          />
        </label>
        <label className={label}>
          Validade (dias)
          <input
            className={field}
            type="number"
            min={1}
            value={form.expires_in_days}
            onChange={(e) => set("expires_in_days", e.target.value)}
            placeholder="Sem validade"
          />
        </label>
        <label className="flex items-center gap-2 self-end pb-2 text-sm text-stone">
          <input
            type="checkbox"
            checked={form.active}
            onChange={(e) => set("active", e.target.checked)}
          />{" "}
          Ativo
        </label>
      </div>
      {sourcesLoading && (
        <p className="mt-3 text-sm text-stone" role="status">
          Carregando brindes e cupons...
        </p>
      )}
      {sourceError && (
        <p className="mt-3 text-sm text-red-200" role="alert">
          {sourceError}
        </p>
      )}
      {error && (
        <p className="mt-3 rounded-xl bg-red-500/10 p-3 text-sm text-red-200">
          {error}
        </p>
      )}
      <div className="mt-4 flex justify-end gap-2">
        <button
          onClick={onCancel}
          className="rounded-xl border border-surface-03 px-4 py-2 text-sm text-stone"
        >
          Cancelar
        </button>
        <button
          disabled={saving || sourcesLoading}
          onClick={() => void save()}
          className="rounded-xl bg-gold px-4 py-2 text-sm font-bold text-black"
        >
          {saving ? "Salvando..." : "Salvar prêmio"}
        </button>
      </div>
    </div>
  );
}

function Wheel({
  segments,
  rotation,
  spinning,
}: {
  segments: Segment[];
  rotation: number;
  spinning: boolean;
}) {
  const slice = 360 / Math.max(1, segments.length);
  const gradient = segments
    .map((s, i) => `${s.color} ${i * slice}deg ${(i + 1) * slice}deg`)
    .join(", ");
  return (
    <div
      className="roulette-shell roulette-shell--admin"
      style={
        {
          "--segment-count": Math.max(segments.length, 1),
        } as React.CSSProperties
      }
    >
      <div className="roulette-pointer" aria-hidden="true" />
      <div
        className="roulette-wheel"
        style={{
          transform: `rotate(${rotation}deg)`,
          background: `conic-gradient(from -${slice / 2}deg, ${gradient})`,
          transition: spinning
            ? "transform var(--roulette-spin-duration) var(--roulette-spin-easing)"
            : "none",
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
        {segments.map((s, i) => {
          return (
            <div
              key={s.id}
              className="roulette-segment"
              style={{ "--segment-index": i } as React.CSSProperties}
            >
              <span className="roulette-segment-label">
                <span className="roulette-segment-icon" aria-hidden="true">
                  {s.icon}
                </span>
                {s.label}
              </span>
            </div>
          );
        })}
      </div>
      <div className="roulette-center">
        <MoschettieriLogo className="roulette-brand" />
      </div>
    </div>
  );
}

function StorefrontPromotionEditor({ campaign, onSaved }: { campaign: ApiRouletteCampaign; onSaved: (campaign: ApiRouletteCampaign) => void }) {
  const [form, setForm] = useState(() => roulettePromotionConfig(campaign));
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");
  const change = (patch: Partial<typeof form>) => setForm((current) => ({ ...current, ...patch }));
  const save = async () => {
    setMessage("");
    if (!form.title.trim() || !form.text.trim() || !form.cta_label.trim()) { setMessage("Informe título, texto e botão."); return; }
    if (!roulettePromotionImageValid(form.image_url.trim())) { setMessage("Use uma URL HTTP(S) ou o caminho da imagem enviada, como /uploads/imagem.webp."); return; }
    if (!Number.isInteger(form.popup_delay_seconds) || form.popup_delay_seconds < 0 || form.popup_delay_seconds > 86400) { setMessage("O atraso deve estar entre 0 e 86400 segundos."); return; }
    setSaving(true);
    try {
      const updated = await rouletteApi.adminUpdate(campaign.id, roulettePromotionUpdate(campaign, { ...form, image_url: form.image_url.trim() }));
      onSaved(updated); setMessage("Divulgação salva. Ative a campanha para disponibilizá-la na loja.");
    } catch (error) { setMessage(error instanceof Error ? error.message : "Não foi possível salvar a divulgação."); }
    finally { setSaving(false); }
  };
  return <section className="space-y-4 rounded-2xl border border-surface-03 bg-surface-02 p-5">
    <h2 className="font-bold text-cream">Banner e popup da loja</h2>
    <div className="flex flex-wrap gap-5 text-sm text-cream">
      <label><input type="checkbox" checked={form.enabled} onChange={(event) => change({ enabled: event.target.checked })} /> Divulgação habilitada</label>
      <label><input type="checkbox" checked={form.banner_enabled} onChange={(event) => change({ banner_enabled: event.target.checked })} /> Exibir banner na home</label>
      <label><input type="checkbox" checked={form.popup_enabled} onChange={(event) => change({ popup_enabled: event.target.checked })} /> Exibir popup automático</label>
    </div>
    <div className="grid gap-4 md:grid-cols-2">
      <label className={label}>Título<input className={field} maxLength={200} value={form.title} onChange={(event) => change({ title: event.target.value })} /></label>
      <label className={label}>Texto do botão (destino: /roleta)<input className={field} maxLength={80} value={form.cta_label} onChange={(event) => change({ cta_label: event.target.value })} /></label>
      <label className={`${label} md:col-span-2`}>Texto<textarea className={field} maxLength={1000} value={form.text} onChange={(event) => change({ text: event.target.value })} /></label>
      <label className={label}>Atraso do popup (segundos)<input type="number" min={0} max={86400} step={1} className={field} value={Number.isFinite(form.popup_delay_seconds) ? form.popup_delay_seconds : ""} onChange={(event) => change({ popup_delay_seconds: event.target.value === "" ? NaN : Number(event.target.value) })} /></label>
      <label className={label}>Frequência do popup<select className={field} value={form.popup_frequency_policy} onChange={(event) => change({ popup_frequency_policy: event.target.value as typeof form.popup_frequency_policy })}><option value="once_per_session">Uma vez por sessão</option><option value="once_per_day">Uma vez por dia neste navegador</option><option value="every_visit">A cada entrada na home</option></select></label>
      <div className="space-y-3 md:col-span-2"><ImageUpload value={form.image_url} onChange={(image_url) => change({ image_url })} label="Imagem do banner/popup" hint="A mesma imagem será usada nos dois formatos." /><label className={`${label} block`}>URL ou caminho da imagem<input className={field} placeholder="https://... ou /uploads/..." value={form.image_url} onChange={(event) => change({ image_url: event.target.value })} /></label></div>
    </div>
    {campaign.status === "active" && <p className="text-sm text-amber-200">Desative a campanha pelo botão acima para editar a divulgação. Depois de salvar, ative novamente.</p>}
    <button className="rounded-xl bg-gold px-4 py-2 text-sm font-bold text-black disabled:opacity-50" disabled={saving || campaign.status === "active"} onClick={() => void save()}>{saving ? "Salvando..." : "Salvar divulgação"}</button>
    {message && <p role="status" className="text-sm text-cream">{message}</p>}
  </section>;
}

export default function MarketingRoulette() {
  const [campaigns, setCampaigns] = useState<ApiRouletteCampaign[]>([]);
  const [products, setProducts] = useState<ApiRouletteGiftSource[]>([]);
  const [coupons, setCoupons] = useState<ApiCoupon[]>([]);
  const [sourcesLoading, setSourcesLoading] = useState(true);
  const [sourceError, setSourceError] = useState("");
  const sourceRequest = useRef(0);
  const simulationTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [metrics, setMetrics] = useState<Record<string, ApiRouletteMetrics>>(
    {},
  );
  const [segments, setSegments] = useState<Record<string, Segment[]>>({});
  const [campaignId, setCampaignId] = useState("");
  const [tab, setTab] = useState<Tab>("campaign");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [name, setName] = useState("Roleta da Sorte");
  const [delay, setDelay] = useState(5);
  const [maxSpins, setMaxSpins] = useState(2);
  const [addPrize, setAddPrize] = useState(false);
  const [editPrize, setEditPrize] = useState<string | null>(null);
  const [rotation, setRotation] = useState(0);
  const [spinning, setSpinning] = useState(false);
  const [appearance, setAppearance] = useState({
    title: "Gire e ganhe benefícios exclusivos!",
    button: "GIRAR ROLETA",
    accent: "#f28c00",
  });
  const campaign =
    campaigns.find((item) => item.id === campaignId) || campaigns[0];
  const current = campaign
    ? segments[campaign.id] || makeSegments(campaign.prizes)
    : [];
  useEffect(() => {
    const saved = campaign?.visual_config || {};
    setAppearance({
      title: saved.title || "Gire e ganhe benefícios exclusivos!",
      button: saved.button || "GIRAR ROLETA",
      accent: saved.accent || "#f28c00",
    });
  }, [campaign?.id]);
  const weight = useMemo(
    () =>
      current
        .filter((s) => s.active && s.weight > 0)
        .reduce((sum, s) => sum + s.weight, 0),
    [current],
  );
  const fromApiSegments = (
    items: ApiRouletteSegment[],
    prizes: ApiRoulettePrize[],
  ): Segment[] =>
    [...items]
      .sort((a, b) => a.position - b.position)
      .map((item, index) => {
        const prize = prizes.find(
          (candidate) => candidate.id === item.prize_id,
        );
        return {
          id: item.id,
          position: index,
          type: item.segment_type,
          label: String(
            item.display_config?.label ||
              prize?.name ||
              (item.segment_type === "try_again"
                ? "Tente novamente"
                : "Não ganhou"),
          ),
          prizeId: prize?.id,
          weight: Number(
            item.probability_weight ??
              item.display_config?.weight ??
              prize?.probability_weight ??
              1,
          ),
          active: item.active,
          color: String(
            item.display_config?.color || colors[index % colors.length],
          ),
          icon: String(
            item.display_config?.icon ||
              (item.segment_type === "prize"
                ? "🎁"
                : item.segment_type === "try_again"
                  ? "↻"
                  : "•"),
          ),
        };
      });
  const loadCampaignLayout = async (item: ApiRouletteCampaign) => {
    const apiSegments = await rouletteApi.adminListSegments(item.id);
    setSegments((old) => ({
      ...old,
      [item.id]: apiSegments.length
        ? fromApiSegments(apiSegments, item.prizes)
        : makeSegments(item.prizes),
    }));
  };
  const loadSources = async () => {
    const request = ++sourceRequest.current;
    setSourcesLoading(true);
    setSourceError("");
    try {
      const data = await rouletteApi.adminPrizeSources();
      if (request !== sourceRequest.current) return;
      setProducts(data.gifts);
      setCoupons(data.coupons);
    } catch (error) {
      if (request === sourceRequest.current) setSourceError(`Não foi possível carregar brindes e cupons: ${error instanceof Error ? error.message : "falha na API"}`);
    } finally {
      if (request === sourceRequest.current) setSourcesLoading(false);
    }
  };
  const load = () => {
    void loadSources();
    setLoading(true);
    setError("");
    rouletteApi
      .adminList()
      .then(async (items) => {
        setCampaigns(items);
        const selected =
          items.find((item) => item.id === campaignId) || items[0];
        if (selected) {
          setCampaignId(selected.id);
          await loadCampaignLayout(selected);
        }
      })
      .catch((e) =>
        setError(
          e instanceof Error
            ? e.message
            : "Não foi possível carregar campanhas e configuração da roleta.",
        ),
      )
      .finally(() => setLoading(false));
  };
  useEffect(() => {
    load();
    return () => {
      sourceRequest.current++;
      if (simulationTimer.current !== null)
        clearTimeout(simulationTimer.current);
    };
  }, []);
  useEffect(() => {
    if (campaign && campaign.id !== campaignId) return;
    if (campaign)
      void loadCampaignLayout(campaign).catch((e) =>
        setError(
          e instanceof Error
            ? e.message
            : "Não foi possível carregar a configuração da roleta.",
        ),
      );
  }, [campaignId]);
  const update = (next: Segment[]) => {
    if (campaign)
      setSegments((old) => ({
        ...old,
        [campaign.id]: next.map((s, i) => ({ ...s, position: i })),
      }));
  };
  const saveDraft = async () => {
    if (!campaign) return;
    setSaving(true);
    setError("");
    try {
      const existing = await rouletteApi.adminListSegments(campaign.id);
      const currentIds = new Set(
        current
          .filter((segment) => !segment.id.startsWith("local-"))
          .map((segment) => segment.id),
      );
      await Promise.all(
        existing
          .filter((segment) => !currentIds.has(segment.id))
          .map((segment) => rouletteApi.adminDeleteSegment(segment.id)),
      );
      for (const [position, segment] of current.entries()) {
        const data: Omit<ApiRouletteSegment, "id" | "campaign_id"> = {
          segment_type: segment.type,
          position,
          prize_id: segment.type === "prize" ? segment.prizeId || null : null,
          probability_weight: Number(segment.weight),
          active: segment.active,
          display_config: {
            label: segment.label,
            weight: Number(segment.weight),
            color: segment.color,
            icon: segment.icon,
          },
        };
        if (segment.id.startsWith("local-"))
          await rouletteApi.adminCreateSegment(campaign.id, data);
        else await rouletteApi.adminUpdateSegment(segment.id, data);
      }
      await loadCampaignLayout(campaign);
      setNotice("Segmentos da roleta salvos com sucesso.");
    } catch (e) {
      setError(
        e instanceof Error
          ? e.message
          : "Não foi possível salvar os segmentos da roleta.",
      );
    } finally {
      setSaving(false);
    }
  };
  const create = async () => {
    setSaving(true);
    try {
      const item = await rouletteApi.adminCreate({
        name,
        popup_enabled: true,
        popup_delay_seconds: delay,
        max_spins_per_customer: maxSpins || null,
      });
      setCampaignId(item.id);
      setName("Roleta da Sorte");
      load();
    } catch (e) {
      setError(
        e instanceof Error ? e.message : "Não foi possível criar a campanha.",
      );
    } finally {
      setSaving(false);
    }
  };
  const activate = async (active: boolean) => {
    if (!campaign) return;
    setSaving(true);
    try {
      await (active
        ? rouletteApi.adminActivate(campaign.id)
        : rouletteApi.adminDeactivate(campaign.id));
      load();
    } catch (e) {
      setError(
        e instanceof Error ? e.message : "Não foi possível alterar o status.",
      );
    } finally {
      setSaving(false);
    }
  };
  const add = (type: SegmentType) =>
    update([
      ...current,
      {
        id: `local-${Date.now()}`,
        position: current.length,
        type,
        label: segmentName[type],
        weight: type === "prize" ? 1 : 0.5,
        active: true,
        color: colors[current.length % colors.length],
        icon: type === "prize" ? "🎁" : type === "try_again" ? "↻" : "•",
      },
    ]);
  const simulate = () => {
    if (spinning || !current.length) return;
    const eligible = current.filter((s) => s.active && s.weight > 0);
    if (!eligible.length) {
      setNotice("Ative ao menos um segmento com peso positivo para simular.");
      return;
    }
    let ticket =
      Math.random() *
      eligible.reduce((total, segment) => total + segment.weight, 0);
    const winner =
      eligible.find((segment) => {
        ticket -= segment.weight;
        return ticket < 0;
      }) ?? eligible[eligible.length - 1];
    const target =
      (360 -
        (current.findIndex((segment) => segment.id === winner.id) * 360) /
          current.length) %
      360;
    setSpinning(true);
    setNotice("");
    setRotation(
      (previous) => previous + 2160 + ((target - (previous % 360) + 360) % 360),
    );
    const finish = () => {
      setSpinning(false);
      setNotice(
        `Simulação: ${winner?.label || "sem resultado"}. Nenhum benefício, pedido ou estoque foi alterado.`,
      );
    };
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches)
      finish();
    else simulationTimer.current = setTimeout(finish, 5800);
  };
  const tabs: Array<[Tab, string, typeof Settings2]> = [
    ["campaign", "Campanha", Settings2],
    ["editor", "Editor de segmentos", GripVertical],
    ["appearance", "Aparência", Sparkles],
    ["preview", "Preview e simulação", Eye],
    ["storefront", "Banner e popup", Gift],
  ];
  return (
    <div className="flex min-h-screen flex-col bg-surface-00 md:flex-row">
      <AdminSidebar />
      <main className="flex-1 space-y-5 overflow-y-auto p-6">
        <header className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <p className="text-xs font-semibold uppercase tracking-widest text-gold">
              Marketing / Roleta da Sorte
            </p>
            <h1 className="text-2xl font-bold text-cream">
              Gestão profissional da roleta
            </h1>
            <p className="mt-1 text-sm text-stone">
              Campanha, segmentos, pesos, aparência e simulação.
            </p>
          </div>
          <div className="flex gap-2">
            <button
              onClick={load}
              className="rounded-xl border border-surface-03 p-2 text-stone"
            >
              <RefreshCw size={16} />
            </button>
            <AdminTopActions />
          </div>
        </header>
        <nav className="flex flex-wrap gap-2 rounded-2xl border border-surface-03 bg-surface-02 p-4">
          {tabs.map(([value, text, Icon]) => (
            <button
              key={value}
              onClick={() => setTab(value)}
              className={`flex items-center gap-2 rounded-xl px-4 py-2 text-sm font-bold ${tab === value ? "bg-gold text-black" : "border border-surface-03 text-stone"}`}
            >
              <Icon size={16} />
              {text}
            </button>
          ))}
        </nav>
        {error && (
          <p className="rounded-xl bg-red-500/10 p-3 text-sm text-red-200">
            {error}
          </p>
        )}
        {notice && (
          <p className="rounded-xl bg-emerald-500/10 p-3 text-sm text-emerald-200">
            <Check size={16} /> {notice}
          </p>
        )}
        {sourceError && <div role="alert" className="rounded-xl bg-red-500/10 p-3 text-sm text-red-200">{sourceError}<button disabled={sourcesLoading} onClick={() => void loadSources()} className="ml-3 underline">Tentar carregar fontes novamente</button></div>}
        {loading ? (
          <Loader2 className="mx-auto animate-spin text-gold" />
        ) : (
          <>
            <section className="rounded-2xl border border-surface-03 bg-surface-02 p-5">
              <div className="flex flex-wrap items-end gap-3">
                <label className={`${label} min-w-[260px] flex-1`}>
                  Campanha
                  <select
                    className={field}
                    value={campaign?.id || ""}
                    onChange={(e) => setCampaignId(e.target.value)}
                  >
                    <option value="">Selecione</option>
                    {campaigns.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name} — {c.status}
                      </option>
                    ))}
                  </select>
                </label>
                {campaign ? (
                  <div className="flex gap-2">
                    <span className="rounded-xl bg-surface-03 px-3 py-2 text-xs uppercase text-stone">
                      {campaign.status}
                    </span>
                    <button
                      disabled={saving}
                      onClick={() =>
                        void activate(campaign.status !== "active")
                      }
                      className="rounded-xl border border-gold/50 px-3 py-2 text-sm text-gold"
                    >
                      <Power size={15} />{" "}
                      {campaign.status === "active" ? "Desativar" : "Ativar"}
                    </button>
                  </div>
                ) : (
                  <div className="grid flex-1 gap-3 md:grid-cols-[1fr_130px_130px_auto]">
                    <input
                      className={field}
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      placeholder="Nome"
                    />
                    <input
                      className={field}
                      type="number"
                      value={delay}
                      onChange={(e) => setDelay(Number(e.target.value))}
                    />
                    <input
                      className={field}
                      type="number"
                      value={maxSpins}
                      onChange={(e) => setMaxSpins(Number(e.target.value))}
                    />
                    <button
                      disabled={saving}
                      onClick={() => void create()}
                      className="rounded-xl bg-gold px-4 py-2 font-bold text-black"
                    >
                      <Plus size={16} /> Criar
                    </button>
                  </div>
                )}
              </div>
            </section>
            {campaign && tab === "campaign" && (
              <section className="rounded-2xl border border-surface-03 bg-surface-02 p-5">
                <h2 className="font-bold text-cream">
                  <Gift className="mr-2 inline text-gold" size={18} />
                  Prêmios e configuração
                </h2>
                <div className="mt-4 grid gap-3 sm:grid-cols-3">
                  <div className="rounded-xl bg-surface-01 p-3 text-sm text-stone">
                    Popup
                    <strong className="block text-lg text-cream">
                      {campaign.popup_delay_seconds}s
                    </strong>
                  </div>
                  <div className="rounded-xl bg-surface-01 p-3 text-sm text-stone">
                    Jogadas
                    <strong className="block text-lg text-cream">
                      {campaign.max_spins_per_customer ?? "∞"}
                    </strong>
                  </div>
                  <div className="rounded-xl bg-surface-01 p-3 text-sm text-stone">
                    Segmentos
                    <strong className="block text-lg text-cream">
                      {current.length}
                    </strong>
                  </div>
                </div>
                <div className="mt-4 flex gap-2">
                  <button
                    onClick={() => {
                      setAddPrize(true);
                      setEditPrize(null);
                    }}
                    className="rounded-xl bg-gold px-4 py-2 text-sm font-bold text-black"
                  >
                    Adicionar prêmio
                  </button>
                  <button
                    onClick={() => setTab("editor")}
                    className="rounded-xl bg-gold px-4 py-2 text-sm font-bold text-black"
                  >
                    Abrir editor
                  </button>
                  <button
                    onClick={() => setTab("preview")}
                    className="rounded-xl border border-surface-03 px-4 py-2 text-sm text-stone"
                  >
                    Ver preview
                  </button>
                </div>
                <div className="mt-4 space-y-2">
                  {campaign.prizes.length === 0 && (
                    <p className="text-sm text-stone">
                      Cadastre um brinde ou cupom e vincule-o a uma fatia no
                      editor de segmentos.
                    </p>
                  )}
                  {campaign.prizes.map((prize) => (
                    <div
                      key={prize.id}
                      className="flex items-center justify-between gap-3 rounded-xl border border-surface-03 bg-surface-01 p-3"
                    >
                      <div>
                        <p className="font-semibold text-cream">{prize.name}</p>
                        <p className="text-xs text-stone">
                          {prize.prize_type === "product_gift"
                            ? "Brinde"
                            : prize.prize_type === "coupon"
                              ? `Cupom ${coupons.find((coupon) => coupon.id === prize.coupon_id)?.code || prize.coupon_snapshot?.code || "cadastrado"}`
                              : "Desconto manual"}{" "}
                          · {prize.active ? "Ativo" : "Inativo"}
                        </p>
                      </div>
                      <button
                        className="rounded-xl border border-surface-03 px-3 py-2 text-sm text-gold"
                        onClick={() => {
                          setEditPrize(prize.id);
                          setAddPrize(false);
                        }}
                      >
                        Editar
                      </button>
                    </div>
                  ))}
                </div>
                {(addPrize || editPrize) && (
                  <PrizeEditor
                    key={`${campaign.id}:${editPrize || "new"}`}
                    campaignId={campaign.id}
                    products={products}
                    coupons={coupons}
                    sourcesLoading={sourcesLoading}
                    sourceError={sourceError}
                    initial={campaign.prizes.find(
                      (prize) => prize.id === editPrize,
                    )}
                    onCancel={() => {
                      setAddPrize(false);
                      setEditPrize(null);
                    }}
                    onSaved={() => {
                      setAddPrize(false);
                      setEditPrize(null);
                      load();
                    }}
                  />
                )}
              </section>
            )}
            {campaign && tab === "editor" && (
              <section className="space-y-5 rounded-2xl border border-surface-03 bg-surface-02 p-5">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h2 className="font-bold text-cream">
                      Editor de segmentos
                    </h2>
                    <p className="text-sm text-stone">
                      Posição começa em 0; o peso controla a chance
                      independentemente da posição.
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <button
                      onClick={() => add("prize")}
                      className="rounded-xl bg-gold px-3 py-2 text-sm font-bold text-black"
                    >
                      + Prêmio
                    </button>
                    <button
                      onClick={() => add("try_again")}
                      className="rounded-xl border border-surface-03 px-3 py-2 text-sm text-stone"
                    >
                      + Tente novamente
                    </button>
                    <button
                      onClick={() => add("no_prize")}
                      className="rounded-xl border border-surface-03 px-3 py-2 text-sm text-stone"
                    >
                      + Não ganhou
                    </button>
                  </div>
                </div>
                <div className="grid gap-5 xl:grid-cols-[minmax(300px,420px)_1fr]">
                  <div className="rounded-2xl bg-[#0b1725] p-5">
                    <Wheel
                      segments={current}
                      rotation={rotation}
                      spinning={spinning}
                    />
                  </div>
                  <div className="space-y-2">
                    {current.map((s) => (
                      <div
                        key={s.id}
                        className="grid items-center gap-2 rounded-xl border border-surface-03 bg-surface-01 p-3 md:grid-cols-[auto_52px_1fr_150px_90px_auto]"
                      >
                        <GripVertical size={17} className="text-stone" />
                        <b className="text-gold">{s.position}</b>
                        <div>
                          <input
                            className={field}
                            value={s.label}
                            onChange={(e) =>
                              update(
                                current.map((x) =>
                                  x.id === s.id
                                    ? { ...x, label: e.target.value }
                                    : x,
                                ),
                              )
                            }
                          />
                          {s.type === "prize" && (
                            <select
                              aria-label={`Prêmio da posição ${s.position}`}
                              className={field}
                              value={s.prizeId || ""}
                              onChange={(event) => {
                                const prize = campaign.prizes.find(
                                  (item) => item.id === event.target.value,
                                );
                                update(
                                  current.map((segment) =>
                                    segment.id === s.id
                                      ? {
                                          ...segment,
                                          prizeId: prize?.id,
                                          label: prize?.name || segment.label,
                                          icon:
                                            prize?.prize_type === "product_gift"
                                              ? "🎁"
                                              : "%",
                                        }
                                      : segment,
                                  ),
                                );
                              }}
                            >
                              <option value="">
                                Vincule um brinde ou cupom
                              </option>
                              {campaign.prizes.map((prize) => (
                                <option
                                  key={prize.id}
                                  value={prize.id}
                                  disabled={!prize.active}
                                >
                                  {prize.name}
                                </option>
                              ))}
                            </select>
                          )}
                        </div>
                        <select
                          className={field}
                          value={s.type}
                          onChange={(e) =>
                            update(
                              current.map((x) =>
                                x.id === s.id
                                  ? {
                                      ...x,
                                      type: e.target.value as SegmentType,
                                    }
                                  : x,
                              ),
                            )
                          }
                        >
                          <option value="prize">Prêmio</option>
                          <option value="try_again">Tente novamente</option>
                          <option value="no_prize">Não ganhou</option>
                        </select>
                        <input
                          className={field}
                          type="number"
                          min={0}
                          step="0.1"
                          value={s.weight}
                          onChange={(e) =>
                            update(
                              current.map((x) =>
                                x.id === s.id
                                  ? { ...x, weight: Number(e.target.value) }
                                  : x,
                              ),
                            )
                          }
                        />
                        <div className="flex gap-1">
                          <button
                            onClick={() => {
                              const i = current.findIndex((x) => x.id === s.id);
                              if (i > 0) {
                                const n = [...current];
                                [n[i - 1], n[i]] = [n[i], n[i - 1]];
                                update(n);
                              }
                            }}
                          >
                            <ChevronUp size={15} />
                          </button>
                          <button
                            onClick={() => {
                              const i = current.findIndex((x) => x.id === s.id);
                              if (i < current.length - 1) {
                                const n = [...current];
                                [n[i], n[i + 1]] = [n[i + 1], n[i]];
                                update(n);
                              }
                            }}
                          >
                            <ChevronDown size={15} />
                          </button>
                          <button
                            onClick={() =>
                              update(current.filter((x) => x.id !== s.id))
                            }
                          >
                            <Trash2 size={15} />
                          </button>
                        </div>
                      </div>
                    ))}
                    <button
                      disabled={saving}
                      onClick={() => void saveDraft()}
                      className="rounded-xl bg-gold px-4 py-2 text-sm font-bold text-black"
                    >
                      <Save size={15} />{" "}
                      {saving ? "Salvando..." : "Salvar segmentos"}
                    </button>
                  </div>
                </div>
              </section>
            )}
            {campaign && tab === "storefront" && <StorefrontPromotionEditor key={campaign.id} campaign={campaign} onSaved={(updated) => setCampaigns((items) => items.map((item) => item.id === updated.id ? updated : item))} />}
            {campaign && tab === "appearance" && (
              <section className="grid gap-5 rounded-2xl border border-surface-03 bg-surface-02 p-5 lg:grid-cols-2">
                <div>
                  <h2 className="font-bold text-cream">
                    Aparência Gran Torino
                  </h2>
                  <p className="mt-1 text-sm text-stone">
                    Configuração visual usada pelo preview e enviada com a
                    campanha.
                  </p>
                  <div className="mt-4 grid gap-3">
                    <label className={label}>
                      Título
                      <input
                        className={field}
                        value={appearance.title}
                        onChange={(e) =>
                          setAppearance({
                            ...appearance,
                            title: e.target.value,
                          })
                        }
                      />
                    </label>
                    <label className={label}>
                      Botão
                      <input
                        className={field}
                        value={appearance.button}
                        onChange={(e) =>
                          setAppearance({
                            ...appearance,
                            button: e.target.value,
                          })
                        }
                      />
                    </label>
                    <label className={label}>
                      Cor
                      <input
                        className={field}
                        type="color"
                        value={appearance.accent}
                        onChange={(e) =>
                          setAppearance({
                            ...appearance,
                            accent: e.target.value,
                          })
                        }
                      />
                    </label>
                  </div>
                  <button
                    disabled={saving}
                    onClick={async () => {
                      setSaving(true);
                      try {
                        const update = roulettePromotionUpdate(campaign, roulettePromotionConfig(campaign));
                        update.publication_metadata.visual_config = { ...update.publication_metadata.visual_config, ...appearance };
                        const updated = await rouletteApi.adminUpdate(campaign.id, update);
                        setCampaigns((items) => items.map((item) => item.id === updated.id ? updated : item));
                        setNotice("Configuração visual salva com sucesso.");
                      } catch (e) {
                        setError(e instanceof Error ? e.message : "Não foi possível salvar a aparência.");
                      } finally {
                        setSaving(false);
                      }
                    }}
                    className="mt-4 rounded-xl bg-gold px-4 py-2 text-sm font-bold text-black"
                  >
                    <Save size={15} /> Salvar configuração
                  </button>
                </div>
                <div className="rounded-2xl bg-[#0b1725] p-5 text-center">
                  <div className="text-4xl">🎁</div>
                  <h3 className="mt-2 font-black text-cream">
                    {appearance.title}
                  </h3>
                  <div
                    className="mt-4 rounded-full px-5 py-3 font-black text-white"
                    style={{ backgroundColor: appearance.accent }}
                  >
                    {appearance.button}
                  </div>
                </div>
              </section>
            )}
            {campaign && tab === "preview" && (
              <section className="grid gap-5 rounded-2xl border border-surface-03 bg-surface-02 p-5 lg:grid-cols-[minmax(300px,420px)_1fr]">
                <div className="rounded-2xl bg-[#0b1725] p-5 text-center">
                  <h2 className="font-bold text-cream">{appearance.title}</h2>
                  <p className="text-xs text-stone">
                    Simulação sem efeitos reais
                  </p>
                  <Wheel
                    segments={current}
                    rotation={rotation}
                    spinning={spinning}
                  />
                  <button
                    disabled={spinning}
                    onClick={simulate}
                    className="mx-auto mt-4 flex items-center gap-2 rounded-full bg-[#f28c00] px-6 py-3 font-black text-white"
                  >
                    <Play size={17} fill="currentColor" />
                    {spinning ? "GIRANDO..." : appearance.button}
                  </button>
                </div>
                <div>
                  <h2 className="font-bold text-cream">Homologação visual</h2>
                  <p className="mt-2 text-sm text-stone">
                    O teste nunca cria benefício, pedido ou baixa de estoque.
                  </p>
                  <button
                    onClick={simulate}
                    disabled={spinning}
                    className="mt-4 rounded-xl border border-gold/50 px-4 py-2 text-sm text-gold"
                  >
                    <Sparkles size={15} /> Simular giro
                  </button>
                </div>
              </section>
            )}
          </>
        )}
      </main>
    </div>
  );
}
