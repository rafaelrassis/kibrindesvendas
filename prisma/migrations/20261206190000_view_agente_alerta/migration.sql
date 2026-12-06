-- Alertas que são regra, não opinião.
--
-- Tudo aqui sai de um WHERE. Antes, cada ordem gastava um agente (e token)
-- pra redescobrir "esse produto está sem estoque" lendo o snapshot inteiro.
-- Agora é uma linha de SELECT, e o agente só entra onde há decisão a tomar.
--
-- `severidade`: 1 = dinheiro saindo ou venda parada agora, 2 = atenção.

CREATE OR REPLACE VIEW agente_alerta AS
WITH janela AS (
  SELECT (now() AT TIME ZONE 'America/Sao_Paulo')::date - 30 AS inicio
),
custo AS (
  -- Só material comum (variacaoValor nulo): material de variação depende da
  -- combinação escolhida e não dá um custo único por produto.
  SELECT m."produtoId", SUM(m.quantidade * m."custoUnitario") AS custo_base
  FROM "MaterialProduto" m
  WHERE m."variacaoValor" IS NULL
  GROUP BY m."produtoId"
),
vendas AS (
  SELECT i."produtoId", SUM(i.quantidade)::int AS unidades
  FROM "ItemPedido" i
  JOIN "Pedido" p ON p.id = i."pedidoId"
  WHERE p.status IN ('PAGO','EM_PRODUCAO','ENVIADO','ENTREGUE','DEVOLUCAO_SOLICITADA','DEVOLVIDO')
    AND p."createdAt" >= (SELECT inicio FROM janela)
  GROUP BY i."produtoId"
),
visitas AS (
  SELECT f."produtoId", COUNT(DISTINCT f.sessao)::int AS sessoes
  FROM "EventoFunil" f
  WHERE f.tipo = 'produto_visto'
    AND f.dia >= to_char((SELECT inicio FROM janela), 'YYYY-MM-DD')
    AND f."produtoId" <> ''
  GROUP BY f."produtoId"
),
estoque AS (
  SELECT
    p.id,
    COALESCE(
      (SELECT SUM(ev.estoque)::int FROM "EstoqueVariacao" ev WHERE ev."produtoId" = p.id),
      p.estoque
    ) AS disponivel
  FROM "Produto" p
)
-- Margem apertada: preço mal calculado some no meio do catálogo.
SELECT p.id AS produto_id, p.nome, 1 AS severidade, 'margem_baixa' AS tipo,
       'margem ' || ROUND(((p.preco - c.custo_base) / NULLIF(p.preco,0)) * 100, 1) || '% (custo R$ ' || ROUND(c.custo_base, 2) || ')' AS detalhe
FROM "Produto" p
JOIN custo c ON c."produtoId" = p.id
WHERE p.ativo AND p.preco > 0 AND ((p.preco - c.custo_base) / p.preco) < 0.15

UNION ALL
-- No ar e sem o que entregar: cada visita aqui é venda perdida.
SELECT p.id, p.nome, 1, 'estoque_zerado', 'produto ativo com estoque 0'
FROM "Produto" p
JOIN estoque e ON e.id = p.id
WHERE p.ativo AND e.disponivel = 0

UNION ALL
-- Sync quebrada: preço e estoque do fornecedor param de chegar em silêncio.
SELECT p.id, p.nome, 1, 'fornecedor_erro', p."fornecedorErro"
FROM "Produto" p
WHERE p."fornecedorErro" IS NOT NULL

UNION ALL
-- Preço do fornecedor mudou e ninguém deu ciente: a margem já mudou junto.
SELECT p.id, p.nome, 2, 'fornecedor_preco_mudou',
       'de R$ ' || p."fornecedorPrecoAnterior" || ' para R$ ' || p."fornecedorPreco"
FROM "Produto" p
WHERE p."fornecedorPrecoAnterior" IS NOT NULL

UNION ALL
-- Tem tráfego e não converte: é problema de página, não de tráfego. Este é o
-- único alerta que a regra dura 3 deixa virar ação de conversão, porque aqui
-- o tráfego existe e está medido.
SELECT p.id, p.nome, 2, 'visita_sem_venda',
       v.sessoes || ' sessões em 30d, 0 venda'
FROM "Produto" p
JOIN visitas v ON v."produtoId" = p.id
LEFT JOIN vendas s ON s."produtoId" = p.id
WHERE p.ativo AND v.sessoes >= 30 AND COALESCE(s.unidades, 0) = 0

UNION ALL
-- Catálogo: produto sem foto compete em desvantagem com o resto da vitrine.
SELECT p.id, p.nome, 2, 'sem_imagem', 'nenhuma foto cadastrada'
FROM "Produto" p
WHERE p.ativo AND COALESCE(array_length(p.imagens, 1), 0) = 0

UNION ALL
-- Sem custo cadastrado não existe margem: toda proposta de preço ou kit
-- nesse produto trava por falta de dado.
SELECT p.id, p.nome, 2, 'sem_custo', 'nenhum material cadastrado'
FROM "Produto" p
LEFT JOIN custo c ON c."produtoId" = p.id
WHERE p.ativo AND c."produtoId" IS NULL;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'agentes_ro') THEN
    GRANT SELECT ON agente_alerta TO agentes_ro;
  END IF;
END
$$;
