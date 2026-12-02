import type { ElementType } from "react";
import {
  BarChart3,
  Camera,
  Bell,
  Brain,
  CheckSquare,
  ChefHat,
  Clock,
  CreditCard,
  Copy,
  Eye,
  FileText,
  Gauge,
  Gift,
  KanbanSquare,
  LayoutDashboard,
  LogIn,
  Mail,
  MessageCircle,
  Monitor,
  MousePointerClick,
  Package,
  Palette,
  Plug,
  Printer,
  Route,
  Server,
  Settings,
  Shield,
  ShoppingBag,
  ShoppingCart,
  History,
  Store,
  Sparkles,
  Star,
  Tag,
  TrendingUp,
  Trophy,
  Truck,
  User,
  UserCheck,
  Users,
  ClipboardList,
  Zap,
} from "lucide-react";

export type AdminNavigationItem = {
  label: string;
  path: string;
  icon: ElementType;
  aliases?: string[];
  permissions?: string[];
  permissionAction?: "view" | "create";
  exact?: boolean;
  masterOnly?: boolean;
};

export type AdminNavigationGroup = {
  label: string;
  children: AdminNavigationItem[];
  items: AdminNavigationItem[];
};

const groups: Array<{ label: string; children: AdminNavigationItem[] }> = [
  {
    label: "Dashboard",
    children: [
      { path: "/painel", icon: BarChart3, label: "Dashboard", exact: true, permissions: ["dashboard"] },
    ],
  },
  {
    label: "BI",
    children: [
      { path: "/painel/bi", icon: TrendingUp, label: "Inteligencia BI", exact: true, permissions: ["relatorios"] },
      { path: "/painel/bi-mobile", icon: BarChart3, label: "BI Mobile", exact: true, permissions: ["relatorios"] },
    ],
  },
  {
    label: "Catalogo",
    children: [
      { path: "/painel/products", icon: Package, label: "Produtos", permissions: ["cardapio", "categorias"] },
      { path: "/painel/home-config", icon: LayoutDashboard, label: "Catalogo da Home", permissions: ["loja_online"] },
      { path: "/painel/promocoes", icon: Tag, label: "Promoções", permissions: ["promocoes", "campanhas"] },
      { path: "/painel/campanhas", icon: Sparkles, label: "Banner Delivery", permissions: ["promocoes", "campanhas"] },
    ],
  },
  {
    label: "Operacoes",
    children: [
      { path: "/painel/orders", aliases: ["/operacoes/novo-pedido"], icon: ShoppingBag, label: "Pedidos", permissions: ["pedidos"] },
      { path: "/painel/orders/historico", icon: History, label: "Histórico de Pedidos", permissions: ["pedidos"] },
      { path: "/operacoes/print-pedido", icon: Printer, label: "Print Pedido", permissions: ["pedidos"] },
      { path: "/painel/salao", icon: ClipboardList, label: "Salao & Reservas", permissions: ["pedidos"] },
      { path: "/painel/logistica", icon: Route, label: "Logistica", permissions: ["entregas", "motoboys"] },
      { path: "/painel/operacoes/apps-finance", icon: CreditCard, label: "Financeiro Apps Delivery", permissions: ["finance"] },
    ],
  },
  {
    label: "KDS",
    children: [
      { path: "/painel/kds", aliases: ["/app/kds/principal"], icon: Gauge, label: "KDS Principal", exact: true, permissions: ["pedidos"] },
      { path: "/painel/kds/pdv", aliases: ["/app/kds/pdv"], icon: Store, label: "KDS PDV", exact: true, permissions: ["pedidos"], permissionAction: "create" },
      { path: "/painel/kds/analitico", aliases: ["/app/kds/analitico"], icon: BarChart3, label: "Analítico KDS", exact: true, permissions: ["pedidos"] },
      { path: "/painel/cozinha", aliases: ["/app/kds/pizzaiolo"], icon: ChefHat, label: "KDS Pizzaiolo", permissions: ["cozinha"] },
      { path: "/painel/esfiha", aliases: ["/app/kds/esfiha"], icon: ChefHat, label: "KDS Esfiha", permissions: ["cozinha"] },
      { path: "/painel/preparo", aliases: ["/app/kds/preparo"], icon: ChefHat, label: "KDS Cozinha Preparo", permissions: ["inventory"] },
      { path: "/painel/expedicao", aliases: ["/app/kds/expedicao"], icon: Truck, label: "KDS Expedição", permissions: ["expedicao"] },
      { path: "/painel/kds/auditoria", aliases: ["/app/kds/auditoria"], icon: ClipboardList, label: "KDS Auditoria", permissions: ["kds_auditoria"] },
      { path: "/painel/kds/visao-producao", icon: Camera, label: "Registro de Produção", permissions: ["cozinha"] },
      { path: "/painel/kds/configuracoes", icon: Settings, label: "Configurações", permissions: ["cozinha"] },
      { path: "/painel/kds/sala-motoboy", aliases: ["/app/kds/motoboys"], icon: Monitor, label: "KDS Motoboys", permissions: ["pedidos"] },
    ],
  },
  {
    label: "Gestão",
    children: [
      { path: "/painel/gestor", icon: Sparkles, label: "Gestor IA", exact: true, permissions: ["whatsapp", "relatorios"] },
      { path: "/painel/gestao/compras", icon: ShoppingCart, label: "Compras", permissions: ["inventory"] },
      { path: "/painel/gestao/estoque", icon: Package, label: "Estoque", permissions: ["inventory"] },
      { path: "/painel/gestao/cmv", icon: BarChart3, label: "CMV", permissions: ["cmv"] },
      { path: "/painel/gestao/financeiro", icon: CreditCard, label: "Financeiro", permissions: ["finance"] },
      { path: "/painel/gestao/fiscal", icon: FileText, label: "Fiscal SEFAZ", permissions: ["fiscal"] },
    ],
  },
  {
    label: "CRM",
    children: [
      { path: "/painel/crm", icon: BarChart3, label: "Dashboard CRM", exact: true, permissions: ["clientes"] },
      { path: "/painel/clientes", icon: User, label: "Clientes", permissions: ["clientes"] },
      { path: "/painel/crm/inteligencia", icon: Brain, label: "Inteligencia de Clientes", permissions: ["clientes"] },
      { path: "/painel/crm/pipeline", icon: KanbanSquare, label: "Pipeline", permissions: ["clientes"] },
      { path: "/painel/crm/grupos", icon: UserCheck, label: "Grupos & Segmentacoes", permissions: ["clientes"] },
      { path: "/painel/crm/tarefas", icon: ClipboardList, label: "Tarefas", permissions: ["clientes"] },
      { path: "/painel/crm/agente-whatsapp", icon: MessageCircle, label: "Agente WhatsApp", permissions: ["clientes", "whatsapp"] },
    ],
  },
  {
    label: "Marketing",
    children: [
      { path: "/painel/marketing", icon: TrendingUp, label: "Dashboard Marketing", exact: true, permissions: ["marketing"] },
      { path: "/painel/marketing/roleta", icon: Gift, label: "Roleta da Sorte", permissions: ["marketing"] },
      { path: "/painel/marketing/campanhas-estrategicas", icon: Sparkles, label: "Campanhas Estratégicas", permissions: ["marketing"] },
      { path: "/painel/marketing-intelligence", icon: Brain, label: "Marketing Intelligence", exact: true, permissions: ["marketing", "relatorios"] },
      { path: "/painel/marketing/visitantes", icon: Eye, label: "Analise de Visitantes", permissions: ["marketing", "relatorios"] },
      { path: "/painel/marketing/links", icon: MousePointerClick, label: "Links Rastreaveis", permissions: ["marketing"] },
      { path: "/painel/marketing/whatsapp", icon: MessageCircle, label: "Disparador WhatsApp", permissions: ["whatsapp"] },
      { path: "/painel/marketing/email", icon: Mail, label: "Disparador de Email", permissions: ["marketing"] },
      { path: "/painel/trafego-pago", icon: MousePointerClick, label: "Trafego Pago", aliases: ["/painel/marketing/ads"], permissions: ["marketing", "relatorios"] },
      { path: "/painel/marketing/automacoes", icon: Zap, label: "Automacao de Marketing", permissions: ["marketing"] },
      { path: "/painel/marketing/workflow", icon: CheckSquare, label: "Workflow de Aprovacao", permissions: ["marketing"] },
      { path: "/painel/marketing/cupons", icon: Tag, label: "Cupons de Desconto", aliases: ["/painel/cupons"], permissions: ["cupons"] },
      { path: "/painel/marketing/notificacoes", icon: Bell, label: "Notificacoes de Compradores", permissions: ["marketing"] },
      { path: "/painel/marketing/upsell", icon: ShoppingCart, label: "Gestão de Upsell", permissions: ["marketing"] },
      { path: "/painel/marketing/avaliacoes", icon: Star, label: "Avaliações de Clientes", permissions: ["marketing"] },
      { path: "/painel/chatbot", icon: MessageCircle, label: "Chatbot", permissions: ["whatsapp", "marketing"] },
      { path: "/painel/fidelidade", icon: Trophy, label: "Fidelidade", permissions: ["clientes", "promocoes"] },
      { path: "/painel/popup-saida", icon: LogIn, label: "Popup por Tempo", permissions: ["loja_online", "marketing"] },
    ],
  },
  {
    label: "Configuracoes",
    children: [
      { path: "/painel/conteudo", icon: FileText, label: "Pagina Delivery", permissions: ["loja_online"] },
      { path: "/painel/salao/pagina", icon: FileText, label: "Pagina Salao", permissions: ["loja_online"] },
      { path: "/painel/pagamentos", icon: CreditCard, label: "Pagamentos", permissions: ["formas_pagamento"] },
      { path: "/painel/frete", icon: Truck, label: "Entregas e Fretes", permissions: ["frete"] },
      { path: "/painel/funcionamento", icon: Clock, label: "Funcionamento da Loja", permissions: ["funcionamento"] },
      { path: "/painel/aparencia", icon: Palette, label: "Aparencia", permissions: ["loja_online", "configuracoes"] },
      { path: "/painel/marketing/integracoes", icon: Plug, label: "Integracoes", permissions: ["integracoes"] },
      { path: "/painel/whatsapp-gateway", icon: Server, label: "WhatsApp Gateway", permissions: ["whatsapp_gateway"] },
      { path: "/painel/usuarios", icon: Users, label: "Usuarios do Sistema", permissions: ["usuarios"] },
      { path: "/painel/lgpd", icon: Shield, label: "LGPD & Privacidade", permissions: ["configuracoes"] },
      { path: "/painel/configuracoes/ia-central", icon: Brain, label: "IA central", permissions: ["configuracoes"] },
      { path: "/painel/configuracoes/print-server", icon: Printer, label: "Central de impressao", permissions: ["configuracoes"] },
      { path: "/painel/apps", icon: Copy, label: "Apps", permissions: ["configuracoes"] },
      { path: "/painel/comprovantes-pedidos", icon: Printer, label: "Comprovantes de pedidos", permissions: ["configuracoes"] },
      { path: "/painel/etiquetas-expedicao", icon: Tag, label: "Etiquetas de expedição", permissions: ["configuracoes"] },
      { path: "/painel/etiquetas-insumos", icon: Package, label: "Etiquetas de insumos", permissions: ["configuracoes"] },
      { path: "/painel/dominio", icon: Server, label: "Domínio", permissions: ["configuracoes"] },
      { path: "/painel/painel-tv-config", icon: Monitor, label: "Painel de TV", permissions: ["configuracoes"] },
      { path: "/painel/som", icon: Bell, label: "Som", permissions: ["configuracoes"] },
      { path: "/painel/identificacao-parceiros", icon: UserCheck, label: "Identificação de parceiros", permissions: ["configuracoes"] },
    ],
  },
];

export const adminNavigationGroups: AdminNavigationGroup[] = groups.map((group) => ({
  ...group,
  items: group.children,
}));

export const adminNavigation = adminNavigationGroups.flatMap((group) =>
  group.children.map((item) => ({ ...item, group: group.label })),
);
