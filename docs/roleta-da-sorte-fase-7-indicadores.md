# Roleta da Sorte — Fase 7: indicadores e validação

## Entrega

- Indicadores administrativos por campanha, sempre filtrados pelo `tenant_id`.
- Contagem separada de giros concluídos e rejeitados.
- Ciclo de vida dos benefícios: disponíveis, reservados, resgatados, expirados e cancelados.
- Ciclo de vida dos resgates: confirmados e liberados.
- Quantidade de pedidos vinculados, valor de descontos confirmado e unidades de brindes entregues.
- Distribuição por prêmio para apoiar a conferência da campanha.
- Endpoint protegido por `marketing.view`: `GET /roulette/admin/campaigns/{campaign_id}/metrics`.

## Critérios de segurança

- A campanha, os prêmios, os benefícios e os resgates são consultados dentro do tenant do administrador.
- O relatório não calcula faturamento nem inventa custo; apresenta apenas efeitos registrados no snapshot do resgate.
- Somente resgates `committed` entram nos totais de desconto e brindes entregues.
- A fase não executa migração, deploy ou alteração de estoque por conta própria.

## Validação

- Compilação Python dos arquivos alterados.
- Typecheck e build do cliente devem ser executados no ambiente de integração.
- Homologação ainda deve validar o endpoint com dados reais de dois tenants e o fluxo pago/cancelado.
