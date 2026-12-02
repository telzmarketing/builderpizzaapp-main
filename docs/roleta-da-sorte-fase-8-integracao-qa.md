# Roleta da Sorte — Fase 8: integração operacional e QA

## Entrega

Esta fase fecha os contratos que impedem a roleta de criar um caminho paralelo:

- prêmio de produto entra como item real do pedido, com preço cobrado zero;
- o item preserva composição, ficha técnica e snapshot de CMV;
- a baixa física é feita pelo fluxo canônico do pedido, estoque e KDS;
- desconto permanece no cálculo oficial do checkout;
- resgate pendente é reservado e pode ser liberado uma única vez quando o pedido não é pago;
- limites por cliente, tenant e idempotência permanecem protegidos.

## Testes adicionados

`tests/test_roulette_phase8_contract.py` verifica os contratos de integração entre roleta, pedido, CMV, estoque, pagamento e métricas.

## Critérios de aceite

1. Um brinde pago aparece no pedido com cobrança zero e baixa física conforme a ficha técnica.
2. Um pedido não pago libera o benefício e não duplica o resgate.
3. Um desconto não pode ser combinado indevidamente com cupom incompatível.
4. Duas empresas não compartilham campanha, benefício, estoque ou indicador.
5. Reprocessamentos não duplicam baixa, resgate ou consumo.

## Gate pendente

A validação final exige banco PostgreSQL de homologação, dois tenants, estoque/ficha técnica reais, pagamento aprovado e pagamento cancelado. Esta fase não executa migração nem deploy automaticamente.
