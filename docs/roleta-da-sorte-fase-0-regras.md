# Roleta da Sorte — Fase 0: Regras de negócio

**Status:** concluída para aprovação técnica da próxima fase
**Escopo:** definição de regras, limites e critérios de aceite. Nenhum código funcional do ERP é alterado nesta fase.

## 1. Objetivo

Disponibilizar a Roleta da Sorte dentro do módulo **Marketing**, permitindo que a empresa configure campanhas e que o cliente acesse a roleta pela loja, sem criar um fluxo paralelo de checkout, estoque, produção, CMV ou financeiro.

## 2. Localização canônica

### Administração

A administração ficará em:

`Marketing → Roleta da Sorte`

O painel administrativo deverá permitir, dentro do escopo do tenant:

- criar, editar, ativar, pausar e encerrar campanhas;
- definir período de validade;
- configurar prêmios, probabilidades e limites;
- vincular pizza, refrigerante, borda ou desconto a cada prêmio;
- definir regras de elegibilidade;
- configurar o pop-up da loja;
- consultar giros, benefícios atribuídos, resgates, expirações e resultados.

### Loja do cliente

A roleta ficará no menu lateral da loja, imediatamente abaixo de **Promoções**. O item abrirá a página da roleta e permanecerá disponível independentemente de o cliente fechar o pop-up.

## 3. Regra do pop-up

O painel terá uma configuração de **atraso inicial**, em segundos, contado a partir da primeira entrada do cliente na loja. Exemplos: 5 ou 10 segundos.

Regra da Fase 0:

1. a loja identifica a entrada do cliente;
2. verifica se há campanha ativa e elegível;
3. aguarda o atraso configurado;
4. exibe o pop-up;
5. registra a apresentação;
6. não reabre continuamente na mesma visita/sessão.

O fechamento do pop-up não impede o acesso manual pelo menu.

O parâmetro de atraso não significa repetir a abertura a cada 5 ou 10 segundos. Uma política futura de reapresentação deverá ser um parâmetro separado e não fará parte do comportamento padrão desta fase.

Para evitar repetição entre navegações da mesma visita, o controle será associado ao tenant e à sessão/visita da loja. A regra de persistência de longo prazo para cliente identificado será definida na fase de arquitetura, sem bloquear o comportamento de uma exibição por sessão.

## 4. Prêmios permitidos

### Produto gratuito

Aplicável a pizza, refrigerante ou borda.

No resgate:

- será criado um item real no pedido oficial;
- o valor cobrado do cliente será zero;
- o preço original será preservado para referência;
- o item será identificado como benefício da roleta;
- o item usará o cadastro e a receita canônicos;
- o item seguirá produção, KDS, CMV e consumo físico normais.

A atribuição ou o giro, sem resgate, não baixa estoque e não gera receita.

### Desconto

O desconto não criará um produto gratuito artificial. O produto permanecerá no pedido e serão registrados:

- preço bruto;
- desconto;
- preço líquido;
- origem do desconto;
- CMV integral do produto.

## 5. Composição e elegibilidade

Todo prêmio de produto deverá definir o que está permitido:

- produto ou variante;
- tamanho;
- massa e borda, quando aplicável;
- sabores e adicionais;
- quantidade;
- validade;
- eventuais limites por cliente.

O frontend não poderá escolher livremente o produto, preço ou regra do prêmio. O backend deverá resolver e validar o benefício.

## 6. Ciclo de vida do benefício

O benefício deverá possuir estados distintos:

- `available`: atribuído e disponível;
- `reserved`: reservado durante o resgate/checkout;
- `redeemed`: utilizado em pedido válido;
- `expired`: expirado sem uso;
- `cancelled`: cancelado conforme regra administrativa.

Cada transição deverá preservar histórico e vínculo com cliente, tenant, campanha, prêmio, pedido e item do pedido.

## 7. Regras de falha e proteção

- falha de estoque, receita ou elegibilidade não consome o benefício;
- duas tentativas simultâneas não podem gerar dois resgates;
- pagamento recusado ou pedido abandonado libera o benefício conforme a reserva;
- cancelamento antes do consumo físico segue política reversível;
- cancelamento após consumo físico preserva o custo e registra perda/estorno conforme a política operacional;
- nenhuma operação pode ultrapassar o tenant do cliente ou da empresa;
- a roleta não poderá alterar diretamente estoque, CMV ou financeiro.

## 8. Critérios de aceite da Fase 0

A Fase 0 está fechada quando estas decisões são aceitas:

- administração localizada em Marketing;
- roleta no menu da loja abaixo de Promoções;
- pop-up com atraso inicial configurável;
- uma exibição por visita/sessão no comportamento padrão;
- menu disponível mesmo após fechamento do pop-up;
- prêmios de pizza, refrigerante, borda e desconto definidos;
- produto gratuito com preço zero ao cliente e custo físico preservado;
- desconto separado de brinde;
- benefício sem consumo de estoque antes do resgate;
- falhas sem perda indevida do benefício;
- integração obrigatória com os módulos canônicos do ERP;
- nenhum código funcional alterado nesta fase.

## 9. Fora do escopo desta fase

- criação de tabelas ou migrations;
- criação de endpoints;
- implementação da tela administrativa;
- implementação do pop-up;
- alteração do menu da loja;
- criação de sorteio real;
- integração de checkout;
- baixa de estoque;
- deploy ou alteração de produção.

## 10. Próximo gate

A Fase 1 somente poderá começar após aprovação deste documento e da decisão arquitetural sobre os contratos de campanha, prêmio, benefício, resgate e configuração de exibição.

