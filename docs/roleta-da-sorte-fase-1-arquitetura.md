# Roleta da Sorte — Fase 1: Arquitetura e contratos

**Status:** concluída como definição arquitetural
**Dependência:** [Fase 0 — Regras de negócio](roleta-da-sorte-fase-0-regras.md)
**Escopo:** contratos, responsabilidades, estados e gates para implementação. Nenhuma tabela, migration, endpoint ou tela foi criada nesta fase.

## 1. Decisão arquitetural

A Roleta da Sorte será uma capacidade do módulo **Marketing**, mas não será um novo motor de pedidos, estoque, produção, CMV ou financeiro.

Marketing será o dono de:

- campanha da roleta;
- prêmios;
- probabilidades;
- regras de exposição;
- tentativas/giradas;
- benefícios atribuídos;
- resgates e métricas de campanha.

Os módulos canônicos continuarão sendo os donos de:

- **Pedidos/Checkout:** pedido e composição comercial;
- **Catálogo/Receitas:** produto, variante, borda, receita e composição;
- **KDS/Produção:** unidades e etapas operacionais;
- **Estoque:** reserva/consumo físico e movimentos;
- **CMV:** custo congelado e histórico técnico;
- **Financeiro:** pagamento, receita, desconto e estorno;
- **RBAC/Tenant:** autorização e isolamento entre empresas.

## 2. Contratos da roleta

Os contratos abaixo são separados para evitar que atribuição, tentativa e utilização sejam confundidas.

### 2.1 RouletteCampaign

Representa uma campanha administrada em Marketing.

Campos conceituais obrigatórios:

- `id`;
- `tenant_id`;
- `name`;
- `status`: `draft`, `active`, `paused`, `ended`;
- `starts_at` e `ends_at`;
- `popup_enabled`;
- `popup_delay_seconds`;
- `popup_frequency_policy`, inicialmente `once_per_session`;
- `created_by` e timestamps.

Regras:

- apenas uma campanha elegível poderá governar a roleta para o mesmo tenant e momento;
- campanha pausada ou encerrada não aceita giro nem resgate novo;
- alterar a campanha não altera o histórico de giros e benefícios já atribuídos.

### 2.2 RoulettePrize

Representa um resultado possível da campanha.

Campos conceituais:

- `id`;
- `campaign_id`;
- `prize_type`: `product_gift` ou `discount`;
- `probability_basis` e valor de probabilidade;
- `quantity`;
- validade própria, quando aplicável;
- limite por cliente;
- configuração de elegibilidade;
- snapshot de configuração publicada.

Para `product_gift`, o prêmio deverá apontar para uma configuração canônica de produto/variante/composição. Para `discount`, deverá apontar para uma regra tipada de desconto.

Não será permitido armazenar somente texto livre para pizza, refrigerante ou borda quando isso impedir validação de catálogo e receita.

### 2.3 RouletteSpin

Representa a tentativa de girar a roleta.

Campos conceituais:

- `id`;
- `tenant_id`;
- `campaign_id`;
- `customer_id` obrigatório para atribuição;
- `session_id`/visit context;
- `prize_id` resultante;
- `status`: `completed` ou `rejected`;
- chave de idempotência e timestamps.

O sorteio será executado no backend. O cliente não poderá informar o prêmio, a probabilidade ou a regra aplicada.

O giro não cria pedido, não cria item, não baixa estoque e não gera receita.

### 2.4 RouletteBenefit

Representa o direito comercial atribuído ao cliente.

Estados:

- `available`;
- `reserved`;
- `redeemed`;
- `expired`;
- `cancelled`.

Campos conceituais:

- `id`;
- `tenant_id`;
- `customer_id`;
- `spin_id`;
- `prize_id`;
- tipo e snapshot imutável do prêmio;
- validade;
- status;
- `order_id` e `order_item_id` quando resgatado;
- timestamps e motivo de cancelamento/expiração.

O snapshot é obrigatório para que alterações futuras no produto, desconto ou campanha não reescrevam o benefício histórico.

### 2.5 RouletteRedemption

Representa a tentativa operacional de usar o benefício.

Campos conceituais:

- `id`;
- `tenant_id`;
- `benefit_id` com unicidade por benefício;
- `order_id`;
- `order_item_id`, quando o benefício for produto;
- `status`: `reserved`, `committed`, `released`, `cancelled`;
- chave de idempotência;
- snapshot do efeito aplicado;
- timestamps.

Um benefício só poderá possuir um resgate comprometido.

## 3. Contrato de aplicação no pedido

O frontend enviará somente o identificador do benefício e os dados de composição permitidos. O backend deverá:

1. validar tenant, cliente, validade, status e elegibilidade;
2. bloquear o benefício contra concorrência;
3. resolver o produto ou desconto pelo snapshot e catálogo canônico;
4. validar receita, composição e estoque conforme o momento operacional;
5. delegar a criação ao fluxo oficial do `OrderService`;
6. gravar o vínculo do benefício com pedido e item;
7. confirmar o resgate somente após o pedido ser aceito pela transação oficial.

Para produto gratuito, o item do pedido deverá conservar preço original, preço aplicado zero, identificação de brinde e referência ao benefício da roleta. A produção, o CMV e o consumo de estoque não serão implementados dentro do módulo Marketing.

Para desconto, o pedido deverá preservar preço bruto, desconto, preço líquido e origem promocional sem transformar o produto em brinde.

## 4. Contrato de exposição do pop-up

A exposição é uma preocupação de experiência e métrica, não de direito comercial.

- configuração pertence à `RouletteCampaign`;
- a loja consulta a campanha pública ativa do tenant;
- `popup_delay_seconds` controla o atraso inicial;
- `once_per_session` impede repetição contínua;
- a chave de sessão deve ser isolada por tenant e campanha;
- fechar o pop-up não revoga benefício nem impede acesso manual;
- a exposição pode ser registrada junto ao contexto de visitantes/eventos existente;
- exposição não consome giro e não cria benefício.

## 5. Autorização e isolamento

Administração:

- leitura: permissão `marketing.view`;
- criação/edição: `marketing.edit`;
- ativação/publicação: `marketing.publish`, quando aplicável;
- todas as consultas e mutações devem usar o tenant do ator autorizado.

Cliente:

- a campanha pública será resolvida pelo tenant da loja;
- o giro e o benefício serão associados ao cliente autenticado;
- cliente não poderá consultar ou resgatar benefício de outro cliente ou tenant;
- se a loja estiver em fluxo anônimo, a roleta deverá exigir identificação antes do giro.

## 6. Idempotência e transação

Serão reutilizados os padrões existentes de `IdempotencyService` e o header `Idempotency-Key`.

Operações que exigem idempotência:

- girar a roleta;
- reservar benefício;
- resgatar benefício;
- confirmar ou liberar resgate.

A mesma chave com payload diferente será rejeitada. Uma falha antes do commit não poderá deixar benefício consumido nem pedido parcialmente vinculado.

## 7. Decisões que ficam bloqueadas para a implementação

Não será permitido iniciar a Fase 2 sem confirmar:

- nomes finais dos estados;
- modelo de autenticação do cliente no giro;
- regra de reserva para pagamento pendente;
- regra de liberação por abandono;
- contrato de composição da pizza;
- vínculo canônico de borda e bebida;
- permissão de Marketing para cada operação;
- política de publicação de campanha;
- contrato de API e schemas de entrada/saída.

## 8. Fora do escopo desta fase

- migration ou alteração de banco;
- endpoint FastAPI;
- tela administrativa;
- menu ou pop-up da loja;
- alteração no `OrderService`;
- alteração em KDS, estoque, CMV ou financeiro;
- testes automatizados de implementação;
- deploy.

## 9. Gate da Fase 1

A arquitetura está definida para iniciar o detalhamento de banco e API, condicionada à aprovação dos contratos acima. A Fase 2 deverá transformar esses contratos em schema de dados e migrations, mantendo histórico, unicidade por tenant e vínculos com pedidos sem apagar registros anteriores.

